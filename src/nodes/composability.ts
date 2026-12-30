/** 高级组合节点：分支合并、条件选择、逻辑运算、数组构造、字节拼接、按偏移截取、统一类型转换、二进制文件输入 */
import {
  ArrowLeftRight,
  Binary,
  FileUp,
  GitMerge,
  Layers,
  ListPlus,
  Scissors,
  Split,
} from 'lucide-react';
import {
  fieldBool,
  fieldNumber,
  fieldString,
  selectOptions,
  type NodeDefinition,
  type RunContext,
} from './types';
import type { DataType, Params, PortDef, PortValue } from '../types';
import {
  UserError,
  base64ToBytes,
  bytesToHex,
  concatBytes,
  hexToBytes,
  parseBigIntFlexible,
  utf8Decode,
} from '../lib/bytes';
import {
  arrayValue,
  booleanValue,
  bytesValue,
  formatNumber,
  getBytesInput,
  getBytesInputs,
  numberValue,
  packNumberToBytes,
  stringValue,
  tryNumeric,
  unpackBytesToNumber,
  valueTypeName,
} from '../lib/values';

function toTruthy(v: PortValue): boolean {
  switch (v.kind) {
    case 'boolean':
      return v.value;
    case 'number':
      return v.value !== 0 && v.value !== 0n;
    case 'string': {
      const s = v.text.trim().toLowerCase();
      return s !== '' && s !== 'false' && s !== '0';
    }
    case 'bytes':
      return v.bytes.length > 0 && v.bytes.some((b) => b !== 0);
    case 'array':
      return v.items.length > 0;
  }
}

function jsonToPortValue(raw: unknown): PortValue {
  if (raw === null || raw === undefined) return stringValue('');
  if (typeof raw === 'boolean') return booleanValue(raw);
  if (typeof raw === 'number') return numberValue(Number.isInteger(raw) && Number.isSafeInteger(raw) ? BigInt(raw) : raw);
  if (typeof raw === 'string') return stringValue(raw);
  if (Array.isArray(raw)) return arrayValue(raw.map(jsonToPortValue));
  return stringValue(JSON.stringify(raw));
}

function queryJsonPath(root: unknown, path: string): unknown {
  const trimmed = path.trim();
  if (!trimmed || trimmed === '$' || trimmed === '.') return root;
  const normalized = trimmed.replace(/^\$\.?/, '');
  const tokens: Array<string | number> = [];
  const re = /([^.\[\]]+)|\[(\d+)\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(normalized)) !== null) {
    if (m[1] !== undefined) tokens.push(m[1]);
    else if (m[2] !== undefined) tokens.push(Number(m[2]));
  }
  let cur: unknown = root;
  for (const tok of tokens) {
    if (cur === null || cur === undefined) {
      throw new UserError(`JSON 路径 “${path}” 在 “${String(tok)}” 处为空`);
    }
    if (typeof tok === 'number') {
      if (!Array.isArray(cur) || tok < 0 || tok >= cur.length) {
        throw new UserError(`JSON 路径 “${path}” 索引 [${tok}] 越界`);
      }
      cur = cur[tok];
    } else {
      if (typeof cur !== 'object' || Array.isArray(cur) || !(tok in (cur as Record<string, unknown>))) {
        throw new UserError(`JSON 路径 “${path}” 中不存在字段 “${tok}”`);
      }
      cur = (cur as Record<string, unknown>)[tok];
    }
  }
  return cur;
}

function convertOutputType(params: Params): DataType {
  const mode = fieldString(params, 'mode', 'num-to-bytes');
  switch (mode) {
    case 'num-to-bytes':
    case 'bytes-join':
      return 'bytes';
    case 'bytes-to-num':
    case 'str-to-num':
      return 'number';
    case 'to-bool':
      return 'boolean';
    case 'to-string':
    case 'str-join':
      return 'string';
    case 'bytes-split':
    case 'str-split':
      return 'array';
    default:
      return 'any';
  }
}

export const composabilityNodes: NodeDefinition[] = [
  /* ------------------------ 分支合并 ------------------------ */
  {
    type: 'branch-merge',
    title: '分支合并',
    category: 'flow',
    description: '将多条条件分支汇入同一个端口，自动跳过未命中的分支并输出有效数据。',
    tags: ['分支', '合并', 'merge', 'branch', 'coalesce', '扇入', '多输入'],
    icon: GitMerge,
    inputs: [
      {
        id: 'in',
        label: '多路输入',
        type: 'any',
        variadic: true,
        description: '可连接多条分支输出；未命中的分支会自动忽略',
      },
    ],
    outputs: [
      { id: 'out', label: '合并输出', type: 'any' },
      { id: 'count', label: '有效路数', type: 'number' },
    ],
    fields: [
      {
        key: 'mode',
        label: '取值策略',
        kind: 'select',
        options: selectOptions([
          ['first', '取首个有效输入'],
          ['last', '取最后有效输入'],
          ['all', '全部收集为数组'],
        ]),
      },
    ],
    defaultParams: { mode: 'first' },
    run(ctx: RunContext) {
      const raw = ctx.inputs.in;
      if (!raw) throw new UserError('缺少输入：至少需要一路有效输入');
      const items = raw.kind === 'array' ? raw.items : [raw];
      if (items.length === 0) throw new UserError('没有产生有效数据的上游分支');
      const mode = fieldString(ctx.params, 'mode', 'first');
      const out = mode === 'all' ? arrayValue(items) : mode === 'last' ? items[items.length - 1] : items[0];
      return {
        outputs: { out, count: numberValue(BigInt(items.length)) },
        notes: [`已合并 ${items.length} 路有效输入（策略：${mode}）`],
      };
    },
  },

  /* ------------------------ 条件选择 Select ------------------------ */
  {
    type: 'select-value',
    title: '条件选择 (Select)',
    category: 'flow',
    description: '根据布尔/数值条件从两份数据 A / B 中二选一输出（三元运算 cond ? A : B）。',
    tags: ['选择', 'select', '三元', 'if', '条件', '分支', 'mux'],
    icon: Split,
    inputs: [
      { id: 'cond', label: '条件', type: 'any', description: '布尔值、非零数值或非空值视为真' },
      { id: 'a', label: '为真时输出 (A)', type: 'any', optional: true },
      { id: 'b', label: '为假时输出 (B)', type: 'any', optional: true },
    ],
    outputs: [{ id: 'out', label: '选定值', type: 'any' }],
    fields: [],
    defaultParams: {},
    run(ctx: RunContext) {
      const condVal = ctx.inputs.cond;
      if (!condVal) throw new UserError('缺少条件输入');
      const ok = toTruthy(condVal);
      const chosen = ok ? ctx.inputs.a : ctx.inputs.b;
      if (chosen === undefined) {
        throw new UserError(`条件为${ok ? '真' : '假'}，但对应的「${ok ? 'A' : 'B'}」端口未提供数据`);
      }
      return {
        outputs: { out: chosen },
        notes: [`条件为${ok ? '真 → 选择 A' : '假 → 选择 B'}`],
      };
    },
  },

  /* ------------------------ 逻辑运算 ------------------------ */
  {
    type: 'logic-gate',
    title: '逻辑运算',
    category: 'flow',
    description: '对多个布尔条件执行逻辑与 (AND)、逻辑或 (OR)、逻辑异或 (XOR) 或逻辑非 (NOT)。',
    tags: ['逻辑', 'logic', 'and', 'or', 'not', 'xor', '布尔', 'boolean', '条件'],
    icon: Binary,
    inputs: [
      {
        id: 'in',
        label: '条件输入（可多连）',
        type: 'any',
        variadic: true,
        description: '支持接入多条布尔/数值连线',
      },
    ],
    outputs: [
      { id: 'out', label: '结果（布尔值）', type: 'boolean' },
      { id: 'num', label: '结果（1/0）', type: 'number' },
    ],
    fields: [
      {
        key: 'op',
        label: '逻辑运算',
        kind: 'select',
        options: selectOptions([
          ['and', 'AND（全部为真）'],
          ['or', 'OR（任一为真）'],
          ['xor', 'XOR（奇数个为真）'],
          ['not', 'NOT（对首项取反）'],
        ]),
      },
    ],
    defaultParams: { op: 'and' },
    run(ctx: RunContext) {
      const raw = ctx.inputs.in;
      if (!raw) throw new UserError('缺少逻辑输入');
      const items = raw.kind === 'array' ? raw.items : [raw];
      if (items.length === 0) throw new UserError('逻辑输入为空');
      const bools = items.map(toTruthy);
      const op = fieldString(ctx.params, 'op', 'and');
      let res: boolean;
      if (op === 'and') res = bools.every(Boolean);
      else if (op === 'or') res = bools.some(Boolean);
      else if (op === 'xor') res = bools.reduce((acc, b) => acc !== b, false);
      else if (op === 'not') res = !bools[0];
      else throw new UserError(`未知逻辑运算：${op}`);
      return {
        outputs: { out: booleanValue(res), num: numberValue(res ? 1n : 0n) },
        notes: [`${op.toUpperCase()}(${bools.map((b) => (b ? 'T' : 'F')).join(', ')}) = ${res}`],
      };
    },
  },

  /* ------------------------ 数组构造 ------------------------ */
  {
    type: 'array-build',
    title: '数组构造',
    category: 'flow',
    description: '将多条连线的数据按顺序组装为一个数组，可直接送入循环批次或候选评分。',
    tags: ['数组', '构造', 'array', 'build', 'list', '收集', '扇入'],
    icon: ListPlus,
    inputs: [
      {
        id: 'items',
        label: '元素输入（可多连）',
        type: 'any',
        variadic: true,
        description: '可连接多个上游端口，按连线顺序收集为数组',
      },
    ],
    outputs: [
      { id: 'out', label: '数组', type: 'array' },
      { id: 'length', label: '元素个数', type: 'number' },
    ],
    fields: [
      {
        key: 'flatten',
        label: '展开子数组',
        kind: 'toggle',
        hint: '开启后，若某路输入本身是数组，则将其元素平铺进结果数组',
      },
    ],
    defaultParams: { flatten: false },
    run(ctx: RunContext) {
      const raw = ctx.inputs.items;
      if (!raw) throw new UserError('缺少元素输入');
      const base = raw.kind === 'array' ? raw.items : [raw];
      const flatten = fieldBool(ctx.params, 'flatten', false);
      const out: PortValue[] = [];
      for (const item of base) {
        if (flatten && item.kind === 'array') out.push(...item.items);
        else out.push(item);
      }
      return {
        outputs: { out: arrayValue(out), length: numberValue(BigInt(out.length)) },
        notes: [`已构造数组，共 ${out.length} 项`],
      };
    },
  },

  /* ------------------------ 字节拼接 ------------------------ */
  {
    type: 'byte-concat',
    title: '字节拼接',
    category: 'bit',
    description: '将任意数量的字节流（或单字节数值）按顺序拼接为一个字节数组，可选插入分隔字节。',
    tags: ['字节', '拼接', 'concat', '合并', 'bytes', 'append', '扇入'],
    icon: Layers,
    inputs: [
      {
        id: 'parts',
        label: '字节片段（可多连）',
        type: 'bytes',
        variadic: true,
        description: '可连接多条字节流（支持数值自动转字节），按顺序拼接',
      },
    ],
    outputs: [
      { id: 'out', label: '拼接结果', type: 'bytes' },
      { id: 'length', label: '总字节数', type: 'number' },
    ],
    fields: [
      {
        key: 'separator',
        label: '分隔字节 (Hex，可选)',
        kind: 'text',
        placeholder: '留空则直接拼接，例如 00 或 0D0A',
        mono: true,
        connectable: true,
      },
    ],
    defaultParams: { separator: '' },
    run(ctx: RunContext) {
      const parts = getBytesInputs(ctx.inputs, 'parts', '字节片段');
      const sepText = fieldString(ctx.params, 'separator', '').trim();
      const sep = sepText ? hexToBytes(sepText, { padOdd: true }) : null;
      const chunks: Uint8Array[] = [];
      for (let i = 0; i < parts.length; i++) {
        if (i > 0 && sep && sep.length > 0) chunks.push(sep);
        chunks.push(parts[i]);
      }
      const out = concatBytes(...chunks);
      return {
        outputs: { out: bytesValue(out), length: numberValue(BigInt(out.length)) },
        notes: [`已拼接 ${parts.length} 段，共 ${out.length} 字节`],
      };
    },
  },

  /* ------------------------ 按偏移截取 ------------------------ */
  {
    type: 'slice-range',
    title: '按偏移截取',
    category: 'parse',
    description: '按起始字节偏移和长度截取字节切片，并输出剩余字节；偏移和长度均支持连线动态传入。',
    tags: ['截取', '切片', 'slice', 'subarray', 'offset', 'range', '范围'],
    icon: Scissors,
    inputs: [{ id: 'data', label: '字节输入', type: 'bytes' }],
    outputs: [
      { id: 'out', label: '截取结果', type: 'bytes' },
      { id: 'remainder', label: '剩余字节', type: 'bytes' },
      { id: 'length', label: '实际长度', type: 'number' },
    ],
    fields: [
      {
        key: 'offset',
        label: '起始偏移 (字节)',
        kind: 'number',
        min: 0,
        step: 1,
        connectable: true,
      },
      {
        key: 'length',
        label: '截取长度 (0=到末尾)',
        kind: 'number',
        min: 0,
        step: 1,
        connectable: true,
      },
      {
        key: 'strict',
        label: '越界严格报错',
        kind: 'toggle',
        hint: '关闭时超出末尾自动截断；开启时 offset/length 超出总长度直接报错',
      },
    ],
    defaultParams: { offset: 0, length: 0, strict: false },
    run(ctx: RunContext) {
      const data = getBytesInput(ctx.inputs, 'data', '字节输入');
      const offset = Math.trunc(fieldNumber(ctx.params, 'offset', 0));
      const length = Math.trunc(fieldNumber(ctx.params, 'length', 0));
      const strict = fieldBool(ctx.params, 'strict', false);
      if (offset < 0) throw new UserError(`起始偏移不能为负数（当前：${offset}）`);
      if (length < 0) throw new UserError(`截取长度不能为负数（当前：${length}）`);
      if (strict && (offset > data.length || (length > 0 && offset + length > data.length))) {
        throw new UserError(`截取范围 [${offset}, ${length > 0 ? offset + length : data.length}) 超出数据长度 ${data.length}`);
      }
      const start = Math.min(offset, data.length);
      const end = length === 0 ? data.length : Math.min(start + length, data.length);
      const out = data.slice(start, end);
      const remainder = data.slice(end);
      return {
        outputs: {
          out: bytesValue(out),
          remainder: bytesValue(remainder),
          length: numberValue(BigInt(out.length)),
        },
        notes: [`截取 [${start}, ${end}) 共 ${out.length} 字节，剩余 ${remainder.length} 字节`],
      };
    },
  },

  /* ------------------------ 统一类型转换 / Pack-Unpack ------------------------ */
  {
    type: 'type-convert',
    title: '类型转换 (Pack/Unpack)',
    category: 'encoding',
    description:
      '统一数据转换：数值⇄字节打包/解包（宽度 1/2/4/8/自动、大小端、有无符号）、字符串→数值、转布尔、JSON 字段取值、字节/字符串⇄数组拆分与合并。',
    tags: ['转换', 'convert', 'pack', 'unpack', '打包', '解包', 'json', 'split', 'join', '布尔', '数值', '字节'],
    icon: ArrowLeftRight,
    width: 304,
    inputs: [{ id: 'in', label: '输入', type: 'any' }],
    outputs: (params): PortDef[] => [{ id: 'out', label: '转换结果', type: convertOutputType(params) }],
    fields: [
      {
        key: 'mode',
        label: '转换模式',
        kind: 'select',
        options: selectOptions([
          ['num-to-bytes', '数值 → 字节 (Pack)'],
          ['bytes-to-num', '字节 → 数值 (Unpack)'],
          ['str-to-num', '字符串 → 数值'],
          ['to-bool', '任意 → 布尔值'],
          ['to-string', '任意 → 字符串'],
          ['json-get', 'JSON 按字段/路径取值'],
          ['bytes-split', '字节 → 字节块数组'],
          ['bytes-join', '数组 → 字节拼接'],
          ['str-split', '字符串 → 数组（拆分）'],
          ['str-join', '数组 → 字符串（合并）'],
        ]),
      },
      {
        key: 'width',
        label: '字节宽度',
        kind: 'select',
        options: selectOptions([
          ['1', '1 字节 (uint8/int8)'],
          ['2', '2 字节 (uint16/int16)'],
          ['4', '4 字节 (uint32/int32)'],
          ['8', '8 字节 (uint64/int64)'],
          ['auto', '自动最短宽度'],
        ]),
        showIf: (p) => fieldString(p, 'mode', 'num-to-bytes') === 'num-to-bytes',
      },
      {
        key: 'endian',
        label: '字节序',
        kind: 'select',
        options: selectOptions([
          ['big', '大端 (Big-Endian)'],
          ['little', '小端 (Little-Endian)'],
        ]),
        showIf: (p) => ['num-to-bytes', 'bytes-to-num'].includes(fieldString(p, 'mode', 'num-to-bytes')),
      },
      {
        key: 'signed',
        label: '有符号整数',
        kind: 'toggle',
        showIf: (p) => ['num-to-bytes', 'bytes-to-num'].includes(fieldString(p, 'mode', 'num-to-bytes')),
      },
      {
        key: 'bytesEncoding',
        label: '字节转文本方式',
        kind: 'select',
        options: selectOptions([
          ['utf8', 'UTF-8 解码'],
          ['hex', 'Hex 十六进制'],
        ]),
        showIf: (p) => fieldString(p, 'mode', 'num-to-bytes') === 'to-string',
      },
      {
        key: 'path',
        label: 'JSON 字段/路径',
        kind: 'text',
        placeholder: '例如 magic 或 header.length 或 items[0]',
        mono: true,
        connectable: true,
        showIf: (p) => fieldString(p, 'mode', 'num-to-bytes') === 'json-get',
      },
      {
        key: 'chunkSize',
        label: '每块字节数',
        kind: 'number',
        min: 1,
        step: 1,
        connectable: true,
        showIf: (p) => fieldString(p, 'mode', 'num-to-bytes') === 'bytes-split',
      },
      {
        key: 'separator',
        label: '分隔符（留空按字符）',
        kind: 'text',
        placeholder: '例如 , 或 \n 或留空',
        mono: true,
        connectable: true,
        showIf: (p) => ['str-split', 'str-join'].includes(fieldString(p, 'mode', 'num-to-bytes')),
      },
    ],
    defaultParams: {
      mode: 'num-to-bytes',
      width: '1',
      endian: 'big',
      signed: false,
      bytesEncoding: 'utf8',
      path: '',
      chunkSize: 1,
      separator: '',
    },
    run(ctx: RunContext) {
      const v = ctx.inputs.in;
      if (!v) throw new UserError('缺少输入');
      const mode = fieldString(ctx.params, 'mode', 'num-to-bytes');
      const endian = fieldString(ctx.params, 'endian', 'big') === 'little' ? 'little' : 'big';
      const signed = fieldBool(ctx.params, 'signed', false);

      switch (mode) {
        case 'num-to-bytes': {
          const n = tryNumeric(v);
          if (n === null) throw new UserError(`需要数值输入，实际为${valueTypeName(v)}`);
          const wRaw = fieldString(ctx.params, 'width', '1');
          const width = wRaw === 'auto' ? 'auto' : (Number(wRaw) as 1 | 2 | 4 | 8);
          const bytes = packNumberToBytes(n, { width, endian, signed }, '输入数值');
          return {
            outputs: { out: bytesValue(bytes) },
            notes: [`${formatNumber(n)} → ${bytesToHex(bytes, true, ' ')}（${width === 'auto' ? '自动' : `${width}B`} ${endian === 'big' ? '大端' : '小端'}${signed ? ' 有符号' : ''}）`],
          };
        }
        case 'bytes-to-num': {
          if (v.kind !== 'bytes') throw new UserError(`需要字节数组输入，实际为${valueTypeName(v)}`);
          const n = unpackBytesToNumber(v.bytes, { endian, signed });
          return {
            outputs: { out: numberValue(n) },
            notes: [`${v.bytes.length} 字节 → ${n.toString()}`],
          };
        }
        case 'str-to-num': {
          const text = v.kind === 'string' ? v.text.trim() : v.kind === 'number' ? formatNumber(v.value) : null;
          if (text === null) throw new UserError(`需要字符串输入，实际为${valueTypeName(v)}`);
          try {
            const bi = parseBigIntFlexible(text);
            return { outputs: { out: numberValue(bi) }, notes: [`解析整数：${bi.toString()}`] };
          } catch {
            const num = Number(text);
            if (text !== '' && Number.isFinite(num)) {
              return { outputs: { out: numberValue(num) }, notes: [`解析浮点数：${num}`] };
            }
            throw new UserError(`无法将 “${text}” 解析为数值`);
          }
        }
        case 'to-bool': {
          const b = toTruthy(v);
          return { outputs: { out: booleanValue(b) }, notes: [`转为布尔值：${b}`] };
        }
        case 'to-string': {
          let text: string;
          if (v.kind === 'string') text = v.text;
          else if (v.kind === 'number') text = formatNumber(v.value);
          else if (v.kind === 'boolean') text = v.value ? 'true' : 'false';
          else if (v.kind === 'bytes') {
            text = fieldString(ctx.params, 'bytesEncoding', 'utf8') === 'hex'
              ? bytesToHex(v.bytes, true, '')
              : utf8Decode(v.bytes);
          } else {
            text = JSON.stringify(v.items.map((x) => (x.kind === 'number' ? Number(x.value) : x.kind === 'string' ? x.text : x.kind === 'boolean' ? x.value : x.kind === 'bytes' ? bytesToHex(x.bytes, true, '') : '...')));
          }
          return { outputs: { out: stringValue(text) } };
        }
        case 'json-get': {
          if (v.kind !== 'string') throw new UserError(`JSON 取值需要字符串输入，实际为${valueTypeName(v)}`);
          let parsed: unknown;
          try {
            parsed = JSON.parse(v.text);
          } catch (e) {
            throw new UserError(`JSON 解析失败：${e instanceof Error ? e.message : String(e)}`);
          }
          const path = fieldString(ctx.params, 'path', '');
          const picked = queryJsonPath(parsed, path);
          return {
            outputs: { out: jsonToPortValue(picked) },
            notes: [`JSON 取值 ${path || '$'} 完成`],
          };
        }
        case 'bytes-split': {
          if (v.kind !== 'bytes') throw new UserError(`需要字节数组输入，实际为${valueTypeName(v)}`);
          const chunk = Math.trunc(fieldNumber(ctx.params, 'chunkSize', 1));
          if (chunk < 1) throw new UserError('每块字节数必须 >= 1');
          const items: PortValue[] = [];
          for (let i = 0; i < v.bytes.length; i += chunk) {
            items.push(bytesValue(v.bytes.slice(i, i + chunk)));
          }
          return { outputs: { out: arrayValue(items) }, notes: [`已拆分为 ${items.length} 块（每块 ${chunk} 字节）`] };
        }
        case 'bytes-join': {
          if (v.kind !== 'array') throw new UserError(`需要数组输入，实际为${valueTypeName(v)}`);
          const chunks = v.items.map((item, idx) => {
            if (item.kind === 'bytes') return item.bytes;
            if (item.kind === 'number') return packNumberToBytes(item.value, { width: 1, endian: 'big', signed: false }, `数组第 ${idx} 项`);
            throw new UserError(`数组第 ${idx} 项为${valueTypeName(item)}，无法拼接为字节`);
          });
          const out = concatBytes(...chunks);
          return { outputs: { out: bytesValue(out) }, notes: [`已拼接 ${chunks.length} 项，共 ${out.length} 字节`] };
        }
        case 'str-split': {
          if (v.kind !== 'string') throw new UserError(`需要字符串输入，实际为${valueTypeName(v)}`);
          const sep = fieldString(ctx.params, 'separator', '').replace(/\\n/g, '\n').replace(/\\t/g, '\t');
          const parts = sep === '' ? Array.from(v.text) : v.text.split(sep);
          return { outputs: { out: arrayValue(parts.map((s) => stringValue(s))) }, notes: [`已拆分为 ${parts.length} 项`] };
        }
        case 'str-join': {
          if (v.kind !== 'array') throw new UserError(`需要数组输入，实际为${valueTypeName(v)}`);
          const sep = fieldString(ctx.params, 'separator', '').replace(/\\n/g, '\n').replace(/\\t/g, '\t');
          const parts = v.items.map((item) => {
            if (item.kind === 'string') return item.text;
            if (item.kind === 'number') return formatNumber(item.value);
            if (item.kind === 'boolean') return item.value ? 'true' : 'false';
            if (item.kind === 'bytes') return bytesToHex(item.bytes, true, '');
            throw new UserError('不支持合并嵌套数组');
          });
          return { outputs: { out: stringValue(parts.join(sep)) }, notes: [`已合并 ${parts.length} 项`] };
        }
        default:
          throw new UserError(`未知转换模式：${mode}`);
      }
    },
  },

  /* ------------------------ 二进制文件输入 ------------------------ */
  {
    type: 'file-input',
    title: '二进制文件输入',
    category: 'io',
    description: '从本地选择任意二进制文件并输出原始字节数组（内容以 Base64 存储在节点参数中）。',
    tags: ['文件', '二进制', 'file', 'binary', '上传', '导入', 'bytes'],
    icon: FileUp,
    width: 300,
    inputs: [],
    outputs: [
      { id: 'out', label: '文件字节', type: 'bytes' },
      { id: 'name', label: '文件名', type: 'string' },
      { id: 'size', label: '字节数', type: 'number' },
    ],
    fields: [
      {
        key: 'fileName',
        label: '文件名',
        kind: 'text',
        placeholder: '未选择文件（请在右侧点击“选择文件”）',
      },
      {
        key: 'dataBase64',
        label: '文件内容 (Base64)',
        kind: 'textarea',
        rows: 3,
        mono: true,
        placeholder: '可直接粘贴 Base64，或使用上方文件选择器加载',
      },
    ],
    defaultParams: { fileName: '', dataBase64: '' },
    run(ctx: RunContext) {
      const b64 = fieldString(ctx.params, 'dataBase64', '').trim();
      const name = fieldString(ctx.params, 'fileName', '').trim() || 'unnamed.bin';
      if (!b64) {
        return {
          outputs: { out: bytesValue(new Uint8Array(0)), name: stringValue(name), size: numberValue(0n) },
          notes: ['未加载文件，输出 0 字节'],
        };
      }
      const bytes = base64ToBytes(b64);
      return {
        outputs: {
          out: bytesValue(bytes),
          name: stringValue(name),
          size: numberValue(BigInt(bytes.length)),
        },
        notes: [`已加载文件「${name}」，共 ${bytes.length} 字节`],
      };
    },
  },
];

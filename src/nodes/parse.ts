import { AlignJustify, Braces, FileCode2, ListFilter, MapPin, Split } from 'lucide-react';
import type { NodeDefinition, RunContext } from './types';
import { fieldNumber, fieldString, requireInt, selectOptions } from './types';
import type { Params, PortDef } from '../types';
import type { Endian } from '../lib/bytes';
import {
  UserError,
  bigIntToBytes,
  bytesToBigInt,
  bytesToHex,
  bytesToSignedBigInt,
  concatBytes,
  parseBigIntFlexible,
  utf8Decode,
} from '../lib/bytes';
import { arrayValue, booleanValue, bytesValue, formatValueShort, getBytesInput, numberValue, stringValue, valueToBigInt } from '../lib/values';

function sliceOutputs(params: Params): PortDef[] {
  const raw = Number(fieldString(params, 'count', '4'));
  const count = Math.min(64, Math.max(1, Number.isFinite(raw) ? Math.trunc(raw) : 4));
  const ports: PortDef[] = Array.from({ length: count }, (_, i) => ({
    id: `part${i + 1}`,
    label: `段 ${i + 1}`,
    type: 'bytes' as const,
  }));
  ports.push({ id: 'all', label: '全部段（数组）', type: 'array' });
  ports.push({ id: 'remainder', label: '剩余字节', type: 'bytes' });
  return ports;
}

interface StructField {
  name: string;
  offset: number;
  length: number;
  type: 'uint' | 'int' | 'bool' | 'hex' | 'bytes' | 'ascii' | 'utf8';
  endian: Endian;
}

const STRUCT_TYPES = ['uint', 'int', 'bool', 'hex', 'bytes', 'ascii', 'utf8'] as const;

function parseStructDefs(json: string): StructField[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (e) {
    throw new UserError(`结构体定义不是合法的 JSON：${e instanceof Error ? e.message : String(e)}`);
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw new UserError('结构体定义必须是非空 JSON 数组，例如 [{"name":"magic","offset":0,"length":4,"type":"hex"}]');
  }
  const seenNames = new Set<string>();
  return parsed.map((item, i) => {
    if (typeof item !== 'object' || item === null) throw new UserError(`第 ${i + 1} 个字段定义必须是对象`);
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === 'string' && obj.name.trim() !== '' ? obj.name.trim() : `field_${i + 1}`;
    if (seenNames.has(name)) {
      throw new UserError(`结构体定义中存在重复字段名：“${name}”`);
    }
    seenNames.add(name);
    if (typeof obj.offset !== 'number' || !Number.isInteger(obj.offset) || obj.offset < 0) {
      throw new UserError(`字段 “${name}” 的 offset 必须是非负整数`);
    }
    if (typeof obj.length !== 'number' || !Number.isInteger(obj.length) || obj.length < 1) {
      throw new UserError(`字段 “${name}” 的 length 必须是正整数`);
    }
    const offset = obj.offset;
    const length = obj.length;
    const type = String(obj.type ?? 'hex').toLowerCase();
    if (!(STRUCT_TYPES as readonly string[]).includes(type)) {
      throw new UserError(`字段 “${name}” 的 type 不受支持：“${type}”（可选：uint / int / bool / hex / bytes / ascii / utf8）`);
    }
    const endianRaw = String(obj.endian ?? 'big').toLowerCase();
    if (endianRaw !== 'big' && endianRaw !== 'little') throw new UserError(`字段 “${name}” 的 endian 只能是 "big" 或 "little"`);
    return { name, offset, length, type: type as StructField['type'], endian: endianRaw };
  });
}

function parseStructFields(bytes: Uint8Array, fields: StructField[]): { text: string; json: string } {
  const lines: string[] = [];
  const record: Record<string, string | number | boolean> = {};
  const nameWidth = Math.min(24, Math.max(...fields.map((f) => f.name.length), 4));
  for (const f of fields) {
    if (f.offset + f.length > bytes.length) {
      throw new UserError(
        `字段 “${f.name}” 越界：需要字节 [${f.offset}, ${f.offset + f.length})，但输入数据只有 ${bytes.length} 字节`,
      );
    }
    const slice = bytes.subarray(f.offset, f.offset + f.length);
    let value: string | number | boolean;
    let display: string;
    switch (f.type) {
      case 'uint': {
        const v = bytesToBigInt(slice, f.endian);
        value = v.toString();
        display = `${v.toString()} (0x${v.toString(16).toUpperCase()})`;
        break;
      }
      case 'int': {
        const v = bytesToSignedBigInt(slice, f.endian);
        value = v.toString();
        display = `${v.toString()}`;
        break;
      }
      case 'bool': {
        const v = slice.some((b) => b !== 0);
        value = v;
        display = v ? 'true (非零)' : 'false (全零)';
        break;
      }
      case 'hex':
      case 'bytes': {
        const s = bytesToHex(slice, true, ' ');
        value = s;
        display = s || '(空)';
        break;
      }
      case 'ascii': {
        let end = slice.length;
        while (end > 0 && slice[end - 1] === 0) end--;
        let s = '';
        for (let i = 0; i < end; i++) {
          const b = slice[i];
          s += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.';
        }
        value = s;
        display = `"${s}"`;
        break;
      }
      case 'utf8': {
        let end = slice.length;
        while (end > 0 && slice[end - 1] === 0) end--;
        const s = utf8Decode(slice.subarray(0, end));
        value = s;
        display = `"${s}"`;
        break;
      }
    }
    record[f.name] = value;
    const range = `@0x${f.offset.toString(16).toUpperCase().padStart(4, '0')}..+${f.length}`;
    lines.push(`${f.name.padEnd(nameWidth)}  ${f.type.padEnd(5)} ${range.padEnd(14)} = ${display}`);
  }
  return { text: lines.join('\n'), json: JSON.stringify(record, null, 2) };
}

export const parseNodes: NodeDefinition[] = [
  {
    type: 'fixed-slice',
    title: '固定长度切片',
    category: 'parse',
    description: '按字节（1）、字（2）或双字（4）为单位，把输入顺序切分为固定数量的片段，可指定每段字节序。',
    tags: ['切片', 'slice', '分割', '字节', '字', '双字', 'word', 'dword'],
    icon: Split,
    inputs: [{ id: 'data', label: '数据', type: 'bytes' }],
    outputs: sliceOutputs,
    fields: [
      { key: 'unit', label: '切分单位', kind: 'select', connectable: true, options: selectOptions([['1', '字节（1 字节）'], ['2', '字 Word（2 字节）'], ['4', '双字 DWord（4 字节）']]) },
      { key: 'count', label: '切分段数（1–64）', kind: 'number', min: 1, max: 64, step: 1, connectable: true },
      {
        key: 'endian',
        label: '每段字节序',
        kind: 'select',
        connectable: true,
        options: selectOptions([['big', '大端（保持原字节顺序）'], ['little', '小端（每段字节逆序）']]),
        hint: '仅对 2 / 4 字节单位生效：小端模式下每个片段内部的字节会被逆序。',
      },
    ],
    defaultParams: { unit: '2', count: 4, endian: 'big' },
    run(ctx: RunContext) {
      const data = getBytesInput(ctx.inputs, 'data');
      const unit = Number(fieldString(ctx.params, 'unit', '2'));
      const rawCount = fieldNumber(ctx.params, 'count', 4);
      if (!Number.isInteger(rawCount) || rawCount < 1 || rawCount > 64) {
        throw new UserError(`切分段数必须为 1–64 之间的整数（当前：${rawCount}）`);
      }
      const count = Math.trunc(rawCount);
      const endian = fieldString(ctx.params, 'endian', 'big') === 'little' ? 'little' : 'big';
      const need = unit * count;
      if (data.length < need) {
        throw new UserError(`数据只有 ${data.length} 字节，不足以切分 ${count} 段 × ${unit} 字节（需要 ${need} 字节）`);
      }
      const outputs: Record<string, import('../types').PortValue | undefined> = {};
      const parts: string[] = [];
      const arrItems: ReturnType<typeof bytesValue>[] = [];
      for (let i = 0; i < count; i++) {
        let part = data.slice(i * unit, (i + 1) * unit);
        if (unit > 1 && endian === 'little') part = part.reverse();
        const bv = bytesValue(part);
        outputs[`part${i + 1}`] = bv;
        arrItems.push(bv);
        parts.push(`段${i + 1}=${bytesToHex(part, true, ' ')}`);
      }
      const rem = data.slice(need);
      outputs.all = arrayValue(arrItems);
      outputs.remainder = bytesValue(rem);
      const rest = rem.length;
      const note = `按 ${unit} 字节切分 ${count} 段（${endian === 'little' ? '小端' : '大端'}）${rest > 0 ? `，剩余 ${rest} 字节` : ''}`;
      ctx.log(`${note}：${parts.join(' | ')}`);
      return { outputs, notes: [note] };
    },
  },
  {
    type: 'var-parse',
    title: '变长字段解析',
    category: 'parse',
    description: '解析长度前缀字段（1/2/4 字节长度）或简单 TLV（类型 + 长度 + 值），同时输出负载、类型/前缀、长度与剩余数据。',
    tags: ['解析', 'tlv', '长度前缀', 'length-prefix', '变长', '协议'],
    icon: ListFilter,
    inputs: [{ id: 'data', label: '数据', type: 'bytes' }],
    outputs: [
      { id: 'value', label: '值 / 负载', type: 'bytes' },
      { id: 'type', label: '类型 / 前缀', type: 'bytes' },
      { id: 'length', label: '长度', type: 'number' },
      { id: 'rest', label: '剩余数据', type: 'bytes' },
    ],
    fields: [
      { key: 'format', label: '解析格式', kind: 'select', options: selectOptions([['length-prefix', '长度前缀（Length + Value）'], ['tlv', '简单 TLV（Type + Length + Value）']]) },
      { key: 'offset', label: '头部跳过字节数', kind: 'number', min: 0, connectable: true, hint: '解析前先跳过指定字节（例如文件头）。' },
      { key: 'lengthSize', label: '长度字段大小', kind: 'select', connectable: true, options: selectOptions([['1', '1 字节'], ['2', '2 字节'], ['4', '4 字节']]) },
      { key: 'endian', label: '长度字段字节序', kind: 'select', connectable: true, options: selectOptions([['big', '大端 Big-endian'], ['little', '小端 Little-endian']]) },
    ],
    defaultParams: { format: 'length-prefix', offset: 0, lengthSize: 1, endian: 'big' },
    run(ctx: RunContext) {
      const data = getBytesInput(ctx.inputs, 'data');
      const format = fieldString(ctx.params, 'format', 'length-prefix');
      const offset = requireInt(ctx.params, 'offset', '头部跳过字节数');
      if (offset < 0) throw new UserError(`头部跳过字节数不能为负数（当前：${offset}）`);
      const lengthSize = Number(fieldString(ctx.params, 'lengthSize', '1'));
      const endian = fieldString(ctx.params, 'endian', 'big') === 'little' ? 'little' : 'big';
      if (![1, 2, 4].includes(lengthSize)) throw new UserError('长度字段大小只能为 1 / 2 / 4 字节');
      const headerSize = (format === 'tlv' ? 1 : 0) + lengthSize;
      if (offset + headerSize > data.length) {
        throw new UserError(`数据不足：偏移 ${offset} 后需要 ${headerSize} 字节头部，但仅剩 ${Math.max(0, data.length - offset)} 字节`);
      }
      const typeBytes = format === 'tlv' ? data.slice(offset, offset + 1) : data.slice(offset, offset + lengthSize);
      const lenStart = offset + (format === 'tlv' ? 1 : 0);
      const lenBytes = data.subarray(lenStart, lenStart + lengthSize);
      const lengthBig = bytesToBigInt(lenBytes, endian);
      if (lengthBig > BigInt(Number.MAX_SAFE_INTEGER)) throw new UserError('长度字段数值过大，无法解析');
      const length = Number(lengthBig);
      const valueStart = offset + headerSize;
      const valueEnd = valueStart + length;
      if (valueEnd > data.length) {
        throw new UserError(`负载越界：声明长度 ${length} 字节，但头部之后仅有 ${data.length - valueStart} 字节`);
      }
      const value = data.slice(valueStart, valueEnd);
      const rest = data.slice(valueEnd);
      const note =
        format === 'tlv'
          ? `TLV：类型=0x${bytesToHex(typeBytes)}，长度=${length}（${lengthSize} 字节 ${endian === 'big' ? '大端' : '小端'}），负载=${length} 字节，剩余=${rest.length} 字节`
          : `长度前缀：前缀=0x${bytesToHex(typeBytes)} → 长度=${length}，负载=${length} 字节，剩余=${rest.length} 字节`;
      ctx.log(note);
      return {
        outputs: {
          value: bytesValue(value),
          type: bytesValue(typeBytes),
          length: numberValue(length),
          rest: bytesValue(rest),
        },
        notes: [note],
      };
    },
  },
  {
    type: 'struct-map',
    title: '结构体映射',
    category: 'parse',
    description: '使用 JSON 描述字段布局（偏移 + 长度 + 类型），把字节流解析成可读的字段文本与 JSON。支持 uint / int / bool / hex / bytes / ascii / utf8。',
    tags: ['结构体', 'struct', '映射', 'json', '字段', '解析', 'ctf'],
    icon: Braces,
    width: 320,
    inputs: [{ id: 'data', label: '数据', type: 'bytes' }],
    outputs: [
      { id: 'text', label: '字段文本', type: 'string' },
      { id: 'json', label: 'JSON', type: 'string' },
    ],
    fields: [
      {
        key: 'schema',
        label: '字段布局（JSON 数组）',
        kind: 'textarea',
        rows: 12,
        mono: true,
        hint: '每个字段：name、offset（字节偏移）、length（字节数）、type（uint/int/bool/hex/bytes/ascii/utf8），uint/int 可加 endian:"big"|"little"。',
      },
    ],
    defaultParams: {
      schema: JSON.stringify(
        [
          { name: 'magic', offset: 0, length: 4, type: 'hex' },
          { name: 'version', offset: 4, length: 2, type: 'uint', endian: 'big' },
          { name: 'length', offset: 6, length: 4, type: 'uint', endian: 'little' },
          { name: 'enabled', offset: 10, length: 1, type: 'bool' },
          { name: 'tag', offset: 11, length: 5, type: 'ascii' },
        ],
        null,
        2,
      ),
    },
    run(ctx: RunContext) {
      const data = getBytesInput(ctx.inputs, 'data');
      const fields = parseStructDefs(fieldString(ctx.params, 'schema', '[]'));
      const { text, json } = parseStructFields(data, fields);
      ctx.log(`解析到 ${fields.length} 个字段：${fields.map((f) => f.name).join('、')}`);
      for (const line of text.split('\n')) ctx.log(line);
      return { outputs: { text: stringValue(text), json: stringValue(json) }, notes: [text] };
    },
  },
  {
    type: 'pointer-calc',
    title: '指针 / 偏移计算',
    category: 'parse',
    description: '计算 基址 + 偏移（支持 4 / 8 字节地址与负偏移、溢出回绕）。基址与偏移可通过端口传入，也可直接填写参数。',
    tags: ['指针', '偏移', 'pointer', 'offset', '地址', 'base', '漏洞利用'],
    icon: MapPin,
    inputs: [
      { id: 'base', label: '基址（可选，优先）', type: 'any', optional: true },
      { id: 'offset', label: '偏移（可选，优先）', type: 'any', optional: true },
    ],
    outputs: [
      { id: 'addr', label: '地址（大端字节）', type: 'bytes' },
      { id: 'hex', label: '地址 Hex', type: 'string' },
    ],
    fields: [
      { key: 'width', label: '地址宽度', kind: 'select', options: selectOptions([['4', '4 字节（32 位）'], ['8', '8 字节（64 位）']]) },
      { key: 'base', label: '基址（默认值）', kind: 'text', mono: true, placeholder: '0x7FFD0000', hint: '仅在未连接“基址”输入时使用，支持十进制或 0x 十六进制。' },
      { key: 'offset', label: '偏移（默认值，可为负）', kind: 'text', mono: true, placeholder: '0x100 或 -0x20', hint: '仅在未连接“偏移”输入时使用。' },
    ],
    defaultParams: { width: '8', base: '0x7FFD0000', offset: '0x100' },
    run(ctx: RunContext) {
      const width = Number(fieldString(ctx.params, 'width', '8')) === 4 ? 4 : 8;
      let base: bigint;
      let offset: bigint;
      try {
        base = ctx.inputs.base ? valueToBigInt(ctx.inputs.base, '基址输入') : parseBigIntFlexible(fieldString(ctx.params, 'base', '0'));
        offset = ctx.inputs.offset ? valueToBigInt(ctx.inputs.offset, '偏移输入') : parseBigIntFlexible(fieldString(ctx.params, 'offset', '0'));
      } catch (e) {
        throw new UserError(e instanceof Error ? e.message : String(e));
      }
      const totalBits = width * 8;
      const raw = base + offset;
      const wrapped = raw < 0n || raw > (1n << BigInt(totalBits)) - 1n;
      const addr = BigInt.asUintN(totalBits, raw);
      const addrBytes = bigIntToBytes(addr, width);
      const hex = '0x' + addr.toString(16).toUpperCase().padStart(width * 2, '0');
      const note = `0x${base.toString(16).toUpperCase()} + (${offset.toString()}) = ${hex}（${width} 字节地址${wrapped ? '，已按地址宽度回绕' : ''}）`;
      ctx.log(note);
      return { outputs: { addr: bytesValue(addrBytes), hex: stringValue(hex) }, notes: [note] };
    },
  },
  {
    type: 'align-pad',
    title: '对齐填充',
    category: 'parse',
    description: '在数据末尾补 0x00，使总长度对齐到 4 / 8 / 16 字节的整数倍，并输出实际填充的字节数。',
    tags: ['对齐', '填充', 'padding', 'align', 'pad'],
    icon: AlignJustify,
    inputs: [{ id: 'data', label: '数据', type: 'bytes' }],
    outputs: [
      { id: 'out', label: '对齐后数据', type: 'bytes' },
      { id: 'padding', label: '填充字节数', type: 'number' },
    ],
    fields: [
      { key: 'align', label: '对齐边界', kind: 'select', options: selectOptions([['4', '4 字节'], ['8', '8 字节'], ['16', '16 字节']]) },
      { key: 'padByte', label: '填充字节（Hex）', kind: 'text', mono: true, placeholder: '00', hint: '单字节，默认 00。' },
    ],
    defaultParams: { align: '4', padByte: '00' },
    run(ctx: RunContext) {
      const data = getBytesInput(ctx.inputs, 'data');
      const align = [4, 8, 16].includes(Number(fieldString(ctx.params, 'align', '4'))) ? Number(fieldString(ctx.params, 'align', '4')) : 4;
      const padRaw = fieldString(ctx.params, 'padByte', '00').trim() || '00';
      if (!/^[0-9a-fA-F]{1,2}$/.test(padRaw)) throw new UserError('填充字节必须是 1–2 位十六进制，例如 00 或 FF');
      const padByte = parseInt(padRaw, 16);
      const padding = (align - (data.length % align)) % align;
      const out = concatBytes(data, new Uint8Array(padding).fill(padByte));
      const note = `按 ${align} 字节对齐：原长 ${data.length} 字节，填充 ${padding} 个 0x${padByte.toString(16).padStart(2, '0').toUpperCase()}，结果 ${out.length} 字节`;
      ctx.log(note);
      return { outputs: { out: bytesValue(out), padding: numberValue(padding) }, notes: [note] };
    },
  },
];

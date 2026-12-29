import { ListTree, SquarePen } from 'lucide-react';
import type { NodeDefinition, RunContext } from './types';
import { fieldString, selectOptions } from './types';
import type { PortValue } from '../types';
import {
  UserError,
  bytesToBigInt,
  concatBytes,
  parseBigIntFlexible,
} from '../lib/bytes';
import {
  arrayValue,
  bytesValue,
  formatNumber,
  formatValueShort,
  numberValue,
  valueToBigInt,
  valueTypeName,
} from '../lib/values';
import { parseTypedValue } from '../lib/variables';

function getRawIndex(ctx: RunContext): bigint {
  if (ctx.inputs.index !== undefined) {
    return valueToBigInt(ctx.inputs.index, '索引输入');
  }
  const raw = fieldString(ctx.params, 'indexDefault', '0').trim();
  if (raw === '') throw new UserError('索引默认值不能为空');
  try {
    return parseBigIntFlexible(raw);
  } catch (e) {
    throw new UserError(`索引默认值 “${raw}” 无法解析为整数：${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * 规范化索引：0 起；负索引从末尾计数（-1 为最后一个元素）。
 * allowAppend 为 true 时允许 index === len，表示追加到末尾。
 */
function normalizeIndex(raw: bigint, length: number, allowAppend: boolean): number {
  const limit = BigInt(Number.MAX_SAFE_INTEGER);
  if (raw > limit || raw < -limit) throw new UserError(`索引 ${raw.toString()} 超出可处理范围`);
  let idx = Number(raw);
  const original = idx;
  if (idx < 0) idx = length + idx;
  const max = allowAppend ? length : length - 1;
  if (idx < 0 || idx > max) {
    const valid =
      length === 0
        ? allowAppend
          ? '空数组仅允许索引 0（追加到末尾）或负索引会越界'
          : '当前为空数组，没有可取出的元素'
        : allowAppend
          ? `0..${length}（${length} 表示追加到末尾），或负索引 -${length}..-1`
          : `0..${length - 1}，或负索引 -${length}..-1`;
    const normalized = original < 0 ? `（规范化后为 ${idx}）` : '';
    throw new UserError(`索引越界：索引 ${raw.toString()}${normalized}，当前数组长度 ${length}，有效范围：${valid}`);
  }
  return idx;
}

function numericElementValue(v: PortValue): PortValue | undefined {
  if (v.kind === 'number') return v;
  if (v.kind === 'boolean') return numberValue(v.value ? 1n : 0n);
  if (v.kind === 'bytes') return numberValue(bytesToBigInt(v.bytes));
  if (v.kind === 'string') {
    const s = v.text.trim();
    if (s === '') return undefined;
    try {
      return numberValue(parseBigIntFlexible(s));
    } catch {
      const n = Number(s);
      return s !== '' && Number.isFinite(n) ? numberValue(n) : undefined;
    }
  }
  return undefined;
}

/** 把写入值转换为单字节 0–255（用于字节数组写入） */
function toSingleByte(v: PortValue): number {
  if (v.kind === 'bytes') {
    if (v.bytes.length !== 1) {
      throw new UserError(`写入字节值时，字节数组长度必须为 1（当前 ${v.bytes.length} 字节）`);
    }
    return v.bytes[0];
  }
  if (v.kind === 'boolean') return v.value ? 1 : 0;
  if (v.kind === 'number') {
    if (typeof v.value === 'bigint') {
      if (v.value < 0n || v.value > 255n) throw new UserError(`写入值 ${v.value.toString()} 超出单字节范围（0–255）`);
      return Number(v.value);
    }
    if (!Number.isInteger(v.value)) throw new UserError(`写入值必须是 0–255 的整数（当前 ${formatNumber(v.value)}）`);
    if (v.value < 0 || v.value > 255) throw new UserError(`写入值 ${v.value} 超出单字节范围（0–255）`);
    return v.value;
  }
  if (v.kind === 'string') {
    const raw = v.text.trim();
    let n: bigint;
    try {
      n = parseBigIntFlexible(raw);
    } catch {
      throw new UserError(`写入值 “${v.text}” 无法转换为单字节：需要 0–255 的整数（或 0x 十六进制）、布尔值或 1 字节数组`);
    }
    if (n < 0n || n > 255n) throw new UserError(`写入值 ${n.toString()} 超出单字节范围（0–255）`);
    return Number(n);
  }
  throw new UserError('写入值不能是数组类型；字节数组的单个元素必须是 0–255 的单字节值');
}

export const arrayGetNode: NodeDefinition = {
  type: 'array-get',
  title: '数组取值',
  category: 'flow',
  description: '按索引读取字节数组或数组类型中的一个元素（0 起；负索引从末尾计）。索引可由端口传入（例如循环中的变量 i），配合“数组写入”与循环节点可逐元素处理任意长度数据。',
  tags: ['数组', '取值', '索引', '元素', 'get', 'index', 'array', '按索引', '循环'],
  icon: ListTree,
  width: 310,
  inputs: [
    { id: 'array', label: '数组（字节数组 / 数组）', type: 'any', description: '要读取的字节数组或数组类型值；字符串请先用 UTF-8 编码等节点转为字节数组' },
    { id: 'index', label: '索引（可选，0 起，负值从末尾）', type: 'number', optional: true, description: '优先级高于参数“索引默认值”；可连接循环索引变量 i / index' },
  ],
  outputs: [
    { id: 'element', label: '元素', type: 'any', description: '字节数组取值为 1 字节字节数组；数组取值为对应元素的原值' },
    { id: 'value', label: '元素数值（字节值 / 数字）', type: 'number', description: '字节数组返回 0–255；数组元素可解析为数值时返回数值，否则无输出' },
  ],
  fields: [
    {
      key: 'indexDefault',
      label: '索引默认值（未连接索引端口时）',
      kind: 'number',
      hint: '索引从 0 开始；负索引从末尾计数（-1 表示最后一个元素）。超出范围会给出明确的中文越界错误。',
    },
  ],
  defaultParams: { indexDefault: 0 },
  run(ctx: RunContext) {
    const input = ctx.inputs.array;
    if (input === undefined) throw new UserError('缺少输入：数组');
    if (input.kind === 'bytes') {
      const len = input.bytes.length;
      const raw = getRawIndex(ctx);
      const idx = normalizeIndex(raw, len, false);
      const byte = input.bytes[idx];
      const element = bytesValue(new Uint8Array([byte]), { note: `数组取值：第 ${idx} 个字节（0 起，共 ${len} 字节）` });
      const value = numberValue(BigInt(byte));
      const msg = `数组取值：字节数组长度 ${len}，索引 ${raw.toString()}${raw < 0n || raw > BigInt(len - 1) ? `（规范化后 ${idx}）` : ''} → 0x${byte.toString(16).padStart(2, '0').toUpperCase()}（${byte}）`;
      ctx.log(msg);
      return { outputs: { element, value }, notes: [msg] };
    }
    if (input.kind === 'array') {
      const items = input.items;
      const raw = getRawIndex(ctx);
      const idx = normalizeIndex(raw, items.length, false);
      const element = items[idx];
      const value = numericElementValue(element);
      const msg = `数组取值：数组长度 ${items.length}，索引 ${raw.toString()}${raw < 0n ? `（规范化后 ${idx}）` : ''} → ${formatValueShort(element, 12)}（${valueTypeName(element)}）${value && value.kind === 'number' ? `，数值 ${formatNumber(value.value)}` : '，该元素无法解析为数值（数值端口无输出）'}`;
      ctx.log(msg);
      return { outputs: { element, value }, notes: [msg] };
    }
    throw new UserError(`输入“数组”需要字节数组或数组类型，实际为${valueTypeName(input)}（字符串请先用编码类节点转换为字节数组）`);
  },
};

export const arraySetNode: NodeDefinition = {
  type: 'array-set',
  title: '数组写入',
  category: 'flow',
  description: '按索引写入字节数组或数组类型中的一个元素并输出新数组（不修改原值）：字节数组写入 0–255 的单字节，数组类型写入任意值。索引 0 起、负索引从末尾计，index 等于长度时追加到末尾；索引可由端口传入（如循环变量 i），适合配合循环逐元素处理。',
  tags: ['数组', '写入', '修改', '索引', 'set', 'write', 'array', '按索引', '替换', '追加', '循环'],
  icon: SquarePen,
  width: 310,
  inputs: [
    { id: 'array', label: '原数组（字节数组 / 数组）', type: 'any', description: '要写入的字节数组或数组类型值' },
    { id: 'index', label: '索引（可选，0 起，负值从末尾）', type: 'number', optional: true, description: '优先级高于参数“索引默认值”；等于长度时追加到末尾；可连接循环索引变量 i / index' },
    { id: 'value', label: '写入值（可选，优先）', type: 'any', optional: true, description: '字节数组：0–255 整数 / 布尔 / 1 字节数组 / 数字字符串；数组类型：任意值；未连接时使用参数默认值' },
  ],
  outputs: [
    { id: 'out', label: '写入后的数组', type: 'any', description: '新数组（字节数组仍为字节数组，数组仍为数组），可直接反馈给下一轮循环' },
    { id: 'previous', label: '被替换的原值（追加时无）', type: 'any' },
  ],
  fields: [
    {
      key: 'indexDefault',
      label: '索引默认值（未连接索引端口时）',
      kind: 'number',
      hint: '0 起；负索引从末尾计数；写入索引等于数组长度时追加到末尾。越界时报明确中文错误。',
    },
    {
      key: 'valueType',
      label: '写入值类型（未连接写入值端口时）',
      kind: 'select',
      options: selectOptions([
        ['number', '数字（字节数组需 0–255 整数，支持 0x）'],
        ['bytes', '字节数组（字节数组写入需 1 字节）'],
        ['string', '字符串（数组类型写入文本；用于字节数组时按整数解析）'],
        ['boolean', '布尔值（true=1，false=0）'],
      ]),
    },
    {
      key: 'writeValue',
      label: '写入值默认值（未连接写入值端口时）',
      kind: 'text',
      mono: true,
      placeholder: '例如：0x42、255、DE、hello',
    },
  ],
  defaultParams: { indexDefault: 0, valueType: 'number', writeValue: '0' },
  run(ctx: RunContext) {
    const input = ctx.inputs.array;
    if (input === undefined) throw new UserError('缺少输入：原数组');
    let writeValue: PortValue;
    if (ctx.inputs.value !== undefined) {
      writeValue = ctx.inputs.value;
    } else {
      const typeRaw = fieldString(ctx.params, 'valueType', 'number');
      const type = typeRaw === 'bytes' || typeRaw === 'string' || typeRaw === 'boolean' || typeRaw === 'number' ? typeRaw : 'number';
      writeValue = parseTypedValue(type, fieldString(ctx.params, 'writeValue', ''), '写入值默认值');
    }
    const raw = getRawIndex(ctx);

    if (input.kind === 'bytes') {
      const len = input.bytes.length;
      const idx = normalizeIndex(raw, len, true);
      const byte = toSingleByte(writeValue);
      const original = input.bytes.slice();
      const appended = idx === len;
      const previous = appended ? undefined : bytesValue(new Uint8Array([original[idx]]), { note: `数组写入：第 ${idx} 字节被替换前的原值` });
      const outBytes = appended ? concatBytes(original, new Uint8Array([byte])) : original;
      if (!appended) outBytes[idx] = byte;
      const msg = `数组写入：字节数组长度 ${len}，索引 ${raw.toString()}${raw < 0n ? `（规范化后 ${idx}）` : ''}${appended ? '（追加到末尾）' : ''}，写入 0x${byte.toString(16).padStart(2, '0').toUpperCase()}（${byte}）→ 新长度 ${outBytes.length}`;
      ctx.log(msg);
      return { outputs: { out: bytesValue(outBytes), previous }, notes: [msg] };
    }
    if (input.kind === 'array') {
      const items = input.items;
      const len = items.length;
      const idx = normalizeIndex(raw, len, true);
      const appended = idx === len;
      const newItems = items.slice();
      let previous: PortValue | undefined;
      if (appended) newItems.push(writeValue);
      else {
        previous = items[idx];
        newItems[idx] = writeValue;
      }
      const msg = `数组写入：数组长度 ${len}，索引 ${raw.toString()}${raw < 0n ? `（规范化后 ${idx}）` : ''}${appended ? '（追加到末尾）' : ''}，写入 ${formatValueShort(writeValue, 12)}（${valueTypeName(writeValue)}）→ 新长度 ${newItems.length}`;
      ctx.log(msg);
      return { outputs: { out: arrayValue(newItems), previous }, notes: [msg] };
    }
    throw new UserError(`输入“原数组”需要字节数组或数组类型，实际为${valueTypeName(input)}（字符串不支持按元素写入）`);
  },
};

export const arrayOpsNodes: NodeDefinition[] = [arrayGetNode, arraySetNode];

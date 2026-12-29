/** 端口运行值的构造、转换、比较与格式化 */
import type {
  ArrayValue,
  BitMeta,
  BooleanValue,
  BytesValue,
  NumberValue,
  PortValue,
  StringValue,
} from '../types';
import {
  UserError,
  bigIntToBytes,
  bytesEqual,
  bytesToBigInt,
  bytesToHex,
  parseBigIntFlexible,
  utf8Encode,
} from './bytes';
import { diffBytes } from './bits';

export function bytesValue(bytes: Uint8Array, meta?: BitMeta): BytesValue {
  return meta ? { kind: 'bytes', bytes, meta } : { kind: 'bytes', bytes };
}

export function stringValue(text: string, meta?: BitMeta): StringValue {
  return meta ? { kind: 'string', text, meta } : { kind: 'string', text };
}

export function numberValue(value: number | bigint): NumberValue {
  return { kind: 'number', value };
}

export function booleanValue(value: boolean): BooleanValue {
  return { kind: 'boolean', value };
}

export function arrayValue(items: PortValue[]): ArrayValue {
  return { kind: 'array', items };
}

export function formatNumber(n: number | bigint): string {
  if (typeof n === 'bigint') return n.toString();
  if (Number.isNaN(n)) return 'NaN';
  if (!Number.isFinite(n)) return n > 0 ? '∞' : '-∞';
  if (Number.isInteger(n)) return n.toString();
  const s = n.toFixed(6).replace(/\.?0+$/, '');
  return s === '' || s === '-0' ? '0' : s;
}

/** 任意值 → 字节表示（宽松，用于展示、差分与简单混淆） */
export function valueToBytes(value: PortValue): Uint8Array {
  if (value.kind === 'bytes') return value.bytes;
  if (value.kind === 'string') return utf8Encode(value.text);
  if (value.kind === 'boolean') return new Uint8Array([value.value ? 1 : 0]);
  if (value.kind === 'array') return utf8Encode(`[${value.items.map((v) => formatValueShort(v, 8)).join(', ')}]`);
  if (typeof value.value === 'bigint') {
    if (value.value < 0n) return utf8Encode(value.value.toString());
    return bigIntToBytes(value.value);
  }
  if (Number.isInteger(value.value) && value.value >= 0) return bigIntToBytes(BigInt(value.value));
  return utf8Encode(formatNumber(value.value));
}

/** 任意值 → 整数 BigInt（字节按无符号大端解释；字符串按 0x/0b/0o/十进制解析；布尔 true=1/false=0） */
export function valueToBigInt(value: PortValue, label = '输入'): bigint {
  if (value.kind === 'bytes') return bytesToBigInt(value.bytes);
  if (value.kind === 'boolean') return value.value ? 1n : 0n;
  if (value.kind === 'array') throw new UserError(`${label} 是数组，无法作为整数参与运算`);
  if (value.kind === 'string') {
    try {
      return parseBigIntFlexible(value.text);
    } catch {
      throw new UserError(`${label} 无法解析为整数：“${truncateText(value.text, 40)}”`);
    }
  }
  if (typeof value.value === 'bigint') return value.value;
  if (!Number.isFinite(value.value) || !Number.isInteger(value.value)) {
    throw new UserError(`${label} 不是整数：${formatNumber(value.value)}`);
  }
  return BigInt(value.value);
}

/** 任意值 → 数值（number 或 bigint），无法解析为数值时返回 null */
export function tryNumeric(value: PortValue): number | bigint | null {
  if (value.kind === 'number') return value.value;
  if (value.kind === 'boolean') return value.value ? 1n : 0n;
  if (value.kind === 'array') return null;
  if (value.kind === 'bytes') return bytesToBigInt(value.bytes);
  const s = value.text.trim();
  if (s === '') return null;
  try {
    return parseBigIntFlexible(s);
  } catch {
    const n = Number(s);
    if (s !== '' && Number.isFinite(n)) return n;
    return null;
  }
}

export function numericToNumber(n: number | bigint): number {
  return typeof n === 'bigint' ? Number(n) : n;
}

export function compareNumbers(a: number | bigint, b: number | bigint): -1 | 0 | 1 {
  if (typeof a === 'bigint' && typeof b === 'bigint') return a < b ? -1 : a > b ? 1 : 0;
  const x = numericToNumber(a);
  const y = numericToNumber(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

export function valueTypeName(value: PortValue): string {
  switch (value.kind) {
    case 'bytes':
      return '字节数组';
    case 'string':
      return '字符串';
    case 'number':
      return '数值';
    case 'boolean':
      return '布尔值';
    case 'array':
      return '数组';
  }
}

/** 长度：字节数组取字节数；字符串取 Unicode 字符数；数组取元素个数；数值 / 布尔返回 -1 */
export function valueLength(value: PortValue): number {
  if (value.kind === 'bytes') return value.bytes.length;
  if (value.kind === 'string') return Array.from(value.text).length;
  if (value.kind === 'array') return value.items.length;
  return -1;
}

export function truncateText(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + '…' : text;
}

/** 单行简短预览，用于节点卡片与日志列表 */
export function formatValueShort(value: PortValue | undefined, maxBytes = 16): string {
  if (!value) return '—';
  if (value.kind === 'bytes') {
    if (value.bytes.length === 0) return '(空字节)';
    const shown = bytesToHex(value.bytes.subarray(0, maxBytes), true, ' ');
    return value.bytes.length > maxBytes
      ? `${shown} … (${value.bytes.length} 字节)`
      : `${shown} (${value.bytes.length} 字节)`;
  }
  if (value.kind === 'string') {
    const chars = Array.from(value.text);
    const shown = chars.slice(0, 48).join('');
    return `"${shown}${chars.length > 48 ? '…' : ''}"`;
  }
  if (value.kind === 'boolean') return value.value ? 'true（真）' : 'false（假）';
  if (value.kind === 'array') {
    if (value.items.length === 0) return '[空数组]';
    const shown = value.items.slice(0, 4).map((v) => formatValueShort(v, Math.min(maxBytes, 8)));
    return `[${shown.join(', ')}${value.items.length > 4 ? ', …' : ''}] (${value.items.length} 项)`;
  }
  return truncateText(formatNumber(value.value), 64);
}

/** 多行详细文本，用于日志与配置面板 */
export function formatValueDetailed(value: PortValue | undefined, maxChars = 4096): string {
  if (!value) return '—';
  if (value.kind === 'bytes') {
    const n = value.bytes.length;
    if (n === 0) return '(空字节，0 字节)';
    const maxBytes = Math.max(1, Math.floor((Math.max(maxChars, 8) + 1) / 3));
    if (n > maxBytes) {
      const head = bytesToHex(value.bytes.subarray(0, maxBytes), true, ' ');
      return `${head} …（已截断显示，共 ${n} 字节）\n长度：${n} 字节 / ${n * 8} 位`;
    }
    return `${bytesToHex(value.bytes, true, ' ')}\n长度：${n} 字节 / ${n * 8} 位`;
  }
  if (value.kind === 'string') return truncateText(value.text, maxChars);
  if (value.kind === 'boolean') return value.value ? 'true（真）' : 'false（假）';
  if (value.kind === 'array') {
    if (value.items.length === 0) return '(空数组，0 项)';
    const maxItems = Math.min(value.items.length, 20);
    const lines: string[] = [];
    for (let i = 0; i < maxItems; i++) {
      lines.push(`[${i}] ${formatValueShort(value.items[i], 24)}`);
    }
    if (value.items.length > maxItems) lines.push(`… 其余 ${value.items.length - maxItems} 项已省略（共 ${value.items.length} 项）`);
    return lines.join('\n');
  }
  return formatNumber(value.value);
}

export interface CompareResult {
  equal: boolean;
  detail: string;
  mask: Uint8Array;
  diffBytes: number;
  diffBits: number;
  lengthDelta: number;
}

function deepEqualValues(a: PortValue, b: PortValue): boolean {
  if (a.kind === 'array' && b.kind === 'array') {
    return a.items.length === b.items.length && a.items.every((v, i) => deepEqualValues(v, b.items[i]));
  }
  if (a.kind !== b.kind) return false;
  return compareValues(a, b).equal;
}

/**
 * 比较两个端口值：
 *  - 同为字节：逐字节比较；同为字符串：逐字符比较；同为数值 / 布尔 / 数组：按对应语义比较。
 *  - 数值与字节/字符串混合：优先按数值语义比较；否则按字节/UTF-8 语义比较。
 *  - 字节与字符串混合：按字节语义（字符串取 UTF-8）。
 */
export function compareValues(a: PortValue, b: PortValue): CompareResult {
  const emptyMask = () => ({
    equal: true,
    mask: new Uint8Array(0),
    diffBytes: 0,
    diffBits: 0,
    lengthDelta: 0,
  });

  if (a.kind === 'boolean' && b.kind === 'boolean') {
    const eq = a.value === b.value;
    return {
      ...emptyMask(),
      equal: eq,
      detail: eq ? `布尔值相等：${a.value ? 'true' : 'false'}` : `布尔值不等：${a.value ? 'true' : 'false'} ≠ ${b.value ? 'true' : 'false'}`,
    };
  }

  if (a.kind === 'array' || b.kind === 'array') {
    if (a.kind === 'array' && b.kind === 'array') {
      if (a.items.length !== b.items.length) {
        return {
          ...emptyMask(),
          equal: false,
          detail: `数组不等：长度不同（A ${a.items.length} 项，B ${b.items.length} 项）`,
          lengthDelta: a.items.length - b.items.length,
        };
      }
      for (let i = 0; i < a.items.length; i++) {
        if (!deepEqualValues(a.items[i], b.items[i])) {
          const cr = compareValues(a.items[i], b.items[i]);
          return { ...emptyMask(), equal: false, detail: `数组不等：首个差异在第 ${i} 项（${formatValueShort(a.items[i], 8)} vs ${formatValueShort(b.items[i], 8)}；${cr.detail}）` };
        }
      }
      return { ...emptyMask(), equal: true, detail: `数组完全相等（${a.items.length} 项）` };
    }
    const eq = formatValueShort(a, 16) === formatValueShort(b, 16);
    return { ...emptyMask(), equal: eq, detail: eq ? '文本表示相等' : `不相等：${formatValueShort(a, 12)} ≠ ${formatValueShort(b, 12)}` };
  }

  // 数值比较（含布尔混合的布尔值 → 1/0）
  if (a.kind === 'number' || b.kind === 'number') {
    const eqDirect = a.kind === 'number' && b.kind === 'number';
    if (eqDirect) {
      const av = a as NumberValue;
      const bv = b as NumberValue;
      const eq = compareNumbers(av.value, bv.value) === 0;
      return {
        ...emptyMask(),
        equal: eq,
        detail: eq
          ? `数值相等：${formatNumber(av.value)}`
          : `数值不等：${formatNumber(av.value)} ≠ ${formatNumber(bv.value)}`,
      };
    }
    const na = tryNumeric(a);
    const nb = tryNumeric(b);
    if (na !== null && nb !== null) {
      const eq = compareNumbers(na, nb) === 0;
      if (eq) return { ...emptyMask(), equal: true, detail: `数值相等：${formatNumber(na)}` };
    }
  }

  // 字节 / 字符串 / 布尔与其它类型混合
  let ab: Uint8Array;
  let bb: Uint8Array;
  if (a.kind === 'string' && b.kind === 'string') {
    ab = utf8Encode(a.text);
    bb = utf8Encode(b.text);
    if (a.text === b.text) {
      return {
        equal: true,
        detail: `字符串完全相等（${Array.from(a.text).length} 个字符，UTF-8 共 ${ab.length} 字节）`,
        mask: new Uint8Array(ab.length),
        diffBytes: 0,
        diffBits: 0,
        lengthDelta: 0,
      };
    }
  } else {
    ab = valueToBytes(a);
    bb = valueToBytes(b);
    if (a.kind === b.kind && bytesEqual(ab, bb)) {
      return {
        equal: true,
        detail: `完全相等（${ab.length} 字节 / ${ab.length * 8} 位）`,
        mask: new Uint8Array(ab.length),
        diffBytes: 0,
        diffBits: 0,
        lengthDelta: 0,
      };
    }
  }

  if (ab.length === bb.length && bytesEqual(ab, bb)) {
    return {
      equal: true,
      detail: `按字节语义相等（${ab.length} 字节 / ${ab.length * 8} 位）`,
      mask: new Uint8Array(ab.length),
      diffBytes: 0,
      diffBits: 0,
      lengthDelta: 0,
    };
  }

  const diff = diffBytes(ab, bb);
  const len = Math.max(ab.length, bb.length);
  let first = -1;
  for (let i = 0; i < len; i++) {
    const inA = i < ab.length;
    const inB = i < bb.length;
    if (!inA || !inB || ab[i] !== bb[i]) {
      first = i;
      break;
    }
  }
  const parts: string[] = ['不相等'];
  if (ab.length !== bb.length) parts.push(`长度不同（A ${ab.length} 字节，B ${bb.length} 字节）`);
  parts.push(`${diff.diffBytes} 个字节不同，共 ${diff.diffBits} 位不同`);
  if (first >= 0) {
    const av = first < ab.length ? `0x${ab[first].toString(16).padStart(2, '0').toUpperCase()}` : '无数据';
    const bv = first < bb.length ? `0x${bb[first].toString(16).padStart(2, '0').toUpperCase()}` : '无数据';
    parts.push(`首个差异在偏移 ${first}：A=${av}，B=${bv}`);
  }
  return {
    equal: false,
    detail: parts.join('；'),
    mask: diff.mask,
    diffBytes: diff.diffBytes,
    diffBits: diff.diffBits,
    lengthDelta: diff.lengthDelta,
  };
}

export function getBytesInput(inputs: Record<string, PortValue | undefined>, id: string, label = id): Uint8Array {
  const v = inputs[id];
  if (!v) throw new UserError(`缺少输入：${label}`);
  if (v.kind !== 'bytes') throw new UserError(`输入“${label}”需要字节数组，实际为${valueTypeName(v)}`);
  return v.bytes;
}

export function getStringInput(inputs: Record<string, PortValue | undefined>, id: string, label = id): string {
  const v = inputs[id];
  if (!v) throw new UserError(`缺少输入：${label}`);
  if (v.kind !== 'string') throw new UserError(`输入“${label}”需要字符串，实际为${valueTypeName(v)}`);
  return v.text;
}

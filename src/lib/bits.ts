/**
 * 任意长度字节数组的位运算核心。
 *
 * 约定：
 *  - 字节数组按“无符号大端整数”解释，第 0 个字节是最高有效字节。
 *  - 位偏移一律以最低有效位 (LSB) 为 0；例如 0x12 的 bit 0 = 0、bit 1 = 1、bit 4 = 1、bit 7 = 0。
 *  - 所有位移/循环/位域运算都保持输入字节长度不变；超出容器的高位被丢弃，空出的位按语义补 0 或符号位。
 */
import type { BitMeta, HighlightRange } from '../types';
import { UserError, bigIntToBytes, bytesToBigInt, bytesToSignedBigInt, concatBytes } from './bytes';

export const MAX_BIT_WIDTH = 8 * 1024 * 1024; // 单次操作的位宽安全上限（约 1 MB 数据）

export interface BitResult {
  bytes: Uint8Array;
  meta?: BitMeta;
}

function assertInt(value: number, label: string, min = 0): number {
  if (!Number.isFinite(value) || !Number.isInteger(value)) {
    throw new UserError(`${label} 必须为整数`);
  }
  if (value < min) throw new UserError(`${label} 不能小于 ${min}（当前为 ${value}）`);
  return value;
}

export function maskBigInt(bits: number): bigint {
  if (bits <= 0) return 0n;
  return (1n << BigInt(bits)) - 1n;
}

function allBitsMeta(nBits: number, note: string): BitMeta {
  return { highlightRanges: nBits > 0 ? [{ start: 0, length: nBits }] : [], note };
}

function withAlignedMask(mask: Uint8Array, targetLen: number): Uint8Array {
  const out = new Uint8Array(targetLen);
  out.set(mask, targetLen - mask.length);
  return out;
}

function alignLeft(a: Uint8Array, b: Uint8Array): [Uint8Array, Uint8Array] {
  const len = Math.max(a.length, b.length);
  const pa = new Uint8Array(len);
  const pb = new Uint8Array(len);
  pa.set(a, len - a.length);
  pb.set(b, len - b.length);
  return [pa, pb];
}

/* ----------------------------- 移位 ----------------------------- */

export function bitShiftLeft(data: Uint8Array, amount: number): BitResult {
  const k = assertInt(amount, '左移位数');
  const nBits = data.length * 8;
  if (nBits === 0) return { bytes: new Uint8Array(0), meta: { note: '输入为空' } };
  if (k >= nBits) {
    return {
      bytes: new Uint8Array(data.length),
      meta: { note: `左移 ${k} 位：所有位均被移出，结果全为 0` },
    };
  }
  const v = (bytesToBigInt(data) << BigInt(k)) & maskBigInt(nBits);
  return {
    bytes: bigIntToBytes(v, data.length),
    meta: {
      highlightRanges: [{ start: k, length: nBits - k, label: '移位后由输入移入的位' }],
      note: `逻辑左移 ${k} 位（保留 ${nBits - k} 位，低于第 ${k} 位的空位补 0）`,
    },
  };
}

export function bitShiftLogicalRight(data: Uint8Array, amount: number): BitResult {
  const k = assertInt(amount, '右移位数');
  const nBits = data.length * 8;
  if (nBits === 0) return { bytes: new Uint8Array(0), meta: { note: '输入为空' } };
  if (k >= nBits) {
    return {
      bytes: new Uint8Array(data.length),
      meta: { note: `逻辑右移 ${k} 位：所有位均被移出，结果全为 0` },
    };
  }
  const v = bytesToBigInt(data) >> BigInt(k);
  return {
    bytes: bigIntToBytes(v, data.length),
    meta: {
      highlightRanges: [{ start: 0, length: nBits - k, label: '移位后由输入移入的位' }],
      note: `逻辑右移 ${k} 位（高位补 0，保留 ${nBits - k} 位）`,
    },
  };
}

export function bitShiftArithmeticRight(data: Uint8Array, amount: number): BitResult {
  const k = assertInt(amount, '算术右移位数');
  const nBits = data.length * 8;
  if (nBits === 0) return { bytes: new Uint8Array(0), meta: { note: '输入为空' } };
  const signed = bytesToSignedBigInt(data);
  const negative = signed < 0n;
  if (k >= nBits) {
    return {
      bytes: negative ? new Uint8Array(data.length).fill(0xff) : new Uint8Array(data.length),
      meta: {
        highlightRanges: [{ start: 0, length: nBits, label: '符号位扩展' }],
        note: `算术右移 ${k} 位（≥ 位宽）：全部填充符号位 ${negative ? '1' : '0'}`,
      },
    };
  }
  const shifted = signed >> BigInt(k);
  return {
    bytes: bigIntToBytes(BigInt.asUintN(nBits, shifted), data.length),
    meta: {
      highlightRanges: [{ start: 0, length: nBits - k, label: '由输入移入的位' }],
      note: `算术右移 ${k} 位（符号位为 ${negative ? '1，高位补 1' : '0，高位补 0'}）`,
    },
  };
}

export function rotateLeft(data: Uint8Array, amount: number): BitResult {
  const k = assertInt(amount, '循环左移位数');
  const nBits = data.length * 8;
  if (nBits === 0) return { bytes: new Uint8Array(0), meta: { note: '输入为空' } };
  const s = k % nBits;
  if (s === 0) {
    return { bytes: data.slice(), meta: { ...allBitsMeta(nBits, `循环左移 ${k} 位（等效移动 0 位）`) } };
  }
  const u = bytesToBigInt(data);
  const out = ((u << BigInt(s)) | (u >> BigInt(nBits - s))) & maskBigInt(nBits);
  return {
    bytes: bigIntToBytes(out, data.length),
    meta: { ...allBitsMeta(nBits, `循环左移 ${k} 位（等效 ${s} 位，全部位参与循环）`) },
  };
}

export function rotateRight(data: Uint8Array, amount: number): BitResult {
  const k = assertInt(amount, '循环右移位数');
  const nBits = data.length * 8;
  if (nBits === 0) return { bytes: new Uint8Array(0), meta: { note: '输入为空' } };
  const s = k % nBits;
  if (s === 0) {
    return { bytes: data.slice(), meta: { ...allBitsMeta(nBits, `循环右移 ${k} 位（等效移动 0 位）`) } };
  }
  const u = bytesToBigInt(data);
  const out = ((u >> BigInt(s)) | (u << BigInt(nBits - s))) & maskBigInt(nBits);
  return {
    bytes: bigIntToBytes(out, data.length),
    meta: { ...allBitsMeta(nBits, `循环右移 ${k} 位（等效 ${s} 位，全部位参与循环）`) },
  };
}

/* ----------------------------- 逻辑运算 ----------------------------- */

export type BinaryBitOp = 'and' | 'or' | 'xor';

export function bitwiseBinary(a: Uint8Array, b: Uint8Array, op: BinaryBitOp): BitResult {
  const len = Math.max(a.length, b.length);
  if (len === 0) return { bytes: new Uint8Array(0), meta: { note: '输入为空' } };
  const [pa, pb] = alignLeft(a, b);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = op === 'and' ? pa[i] & pb[i] : op === 'or' ? pa[i] | pb[i] : pa[i] ^ pb[i];
  }
  const word = op === 'and' ? '按位与 AND' : op === 'or' ? '按位或 OR' : '按位异或 XOR';
  return {
    bytes: out,
    meta: {
      highlightMask: withAlignedMask(b, len),
      note: `${word}：结果长度取两输入较大者（${len} 字节），较短输入左侧补 0；高亮为输入 B（掩码）中为 1 的位`,
    },
  };
}

export function bitwiseNot(data: Uint8Array): BitResult {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = ~data[i] & 0xff;
  return {
    bytes: out,
    meta: allBitsMeta(data.length * 8, `按位取反 NOT：全部 ${data.length * 8} 位翻转`),
  };
}

/* ----------------------------- 位提取 / 拼接 ----------------------------- */

export function extractBits(data: Uint8Array, start: number, length: number): BitResult {
  const s = assertInt(start, '起始位');
  const l = assertInt(length, '提取长度', 1);
  if (l > MAX_BIT_WIDTH) throw new UserError(`提取长度过大（上限 ${MAX_BIT_WIDTH} 位）`);
  const nBits = data.length * 8;
  const value = (bytesToBigInt(data) >> BigInt(s)) & maskBigInt(l);
  const outLen = Math.ceil(l / 8);
  const actualBits = Math.max(0, Math.min(l, nBits - s));
  const note =
    s + l > nBits
      ? `位提取 [${s}, ${s + l}) 超出输入位宽 ${nBits}，超出部分补 0`
      : `提取 [${s}, ${s + l}) 共 ${l} 位，右对齐放入 ${outLen} 字节（高位补 0）`;
  return {
    bytes: bigIntToBytes(value, outLen),
    meta: {
      highlightRanges: actualBits > 0 ? [{ start: 0, length: actualBits, label: '提取得到的数据位' }] : [],
      note,
    },
  };
}

export interface BitSegment {
  start: number;
  length: number;
}

export function multiExtractBits(data: Uint8Array, segments: BitSegment[]): BitResult {
  if (segments.length === 0) throw new UserError('至少需要定义一个提取段（格式：起始位:长度, …）');
  let total = 0;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    assertInt(seg.start, `第 ${i + 1} 段起始位`);
    assertInt(seg.length, `第 ${i + 1} 段长度`, 1);
    total += seg.length;
  }
  if (total > MAX_BIT_WIDTH) throw new UserError(`拼接总位宽过大（上限 ${MAX_BIT_WIDTH} 位）`);
  const u = bytesToBigInt(data);
  let acc = 0n;
  for (const seg of segments) {
    acc = (acc << BigInt(seg.length)) | ((u >> BigInt(seg.start)) & maskBigInt(seg.length));
  }
  const outLen = Math.ceil(total / 8);
  const pad = outLen * 8 - total;
  const shifted = pad > 0 ? acc << BigInt(pad) : acc;
  const hMask = pad > 0 ? maskBigInt(total) << BigInt(pad) : maskBigInt(total);
  return {
    bytes: bigIntToBytes(shifted, outLen),
    meta: {
      highlightMask: bigIntToBytes(hMask, outLen),
      note: `按列出顺序提取 ${segments.length} 段并拼接（首段位于最高位，共 ${total} 位，右侧补 ${pad} 个 0 至字节对齐）`,
    },
  };
}

/**
 * 多段位拼接：按顺序拼接（第一段在最高位）。widths[i] <= 0 表示使用该输入自身的完整位宽。
 * 指定宽度小于输入位宽时截取低位；大于输入位宽时左侧补 0。
 */
export function concatBitSegments(parts: Uint8Array[], widths: number[]): BitResult {
  if (parts.length < 2) throw new UserError('位拼接至少需要 2 个输入段');
  if (widths.length > 0 && widths.length !== parts.length) {
    throw new UserError(`宽度列表数量（${widths.length}）与输入段数（${parts.length}）不一致，请用逗号分隔每段宽度，0 表示自动`);
  }
  const resolved: number[] = parts.map((part, i) => {
    const w = widths.length > 0 ? widths[i] : 0;
    assertInt(w, `第 ${i + 1} 段宽度`);
    return w > 0 ? w : part.length * 8;
  });
  const total = resolved.reduce((s, w) => s + w, 0);
  if (total <= 0) throw new UserError('拼接后的总位宽为 0，请检查输入数据或宽度设置');
  if (total > MAX_BIT_WIDTH) throw new UserError(`拼接总位宽过大（上限 ${MAX_BIT_WIDTH} 位）`);
  let acc = 0n;
  for (let i = 0; i < parts.length; i++) {
    const w = resolved[i];
    const v = bytesToBigInt(parts[i]) & maskBigInt(w);
    acc = (acc << BigInt(w)) | v;
  }
  const outLen = Math.ceil(total / 8);
  return {
    bytes: bigIntToBytes(acc, outLen),
    meta: {
      highlightMask: bigIntToBytes(maskBigInt(total), outLen),
      note: `拼接 ${parts.length} 段，共 ${total} 位（${resolved.join(' + ')}），首段位于最高位，高位左侧补 ${outLen * 8 - total} 个 0 至字节对齐`,
    },
  };
}

export function reverseBits(data: Uint8Array): BitResult {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) {
    let b = data[data.length - 1 - i];
    b = ((b & 0xf0) >>> 4) | ((b & 0x0f) << 4);
    b = ((b & 0xcc) >>> 2) | ((b & 0x33) << 2);
    b = ((b & 0xaa) >>> 1) | ((b & 0x55) << 1);
    out[i] = b & 0xff;
  }
  return {
    bytes: out,
    meta: allBitsMeta(data.length * 8, `位反转：整体翻转 ${data.length * 8} 位（bit i ↔ bit ${data.length * 8 - 1} - i）`),
  };
}

export function swapEndian(data: Uint8Array, wordSize = 0): BitResult {
  if (wordSize <= 0) {
    return {
      bytes: data.slice().reverse(),
      meta: allBitsMeta(data.length * 8, `字节序反转：${data.length} 个字节整体逆序排列（大端 ↔ 小端）`),
    };
  }
  if (![2, 4, 8].includes(wordSize)) {
    throw new UserError(`字长只能为 0（整体）/ 2 / 4 / 8 字节（当前：${wordSize}）`);
  }
  if (data.length % wordSize !== 0) {
    throw new UserError(`按 ${wordSize} 字节分组反转要求输入长度（${data.length}）为 ${wordSize} 的整数倍`);
  }
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i += wordSize) {
    for (let j = 0; j < wordSize; j++) {
      out[i + j] = data[i + wordSize - 1 - j];
    }
  }
  return {
    bytes: out,
    meta: allBitsMeta(data.length * 8, `按 ${wordSize} 字节字长逐字反转字节序（共 ${data.length / wordSize} 个字）`),
  };
}

/* ----------------------------- 掩码 / 位域 ----------------------------- */

export type MaskMode = 'and' | 'or' | 'xor' | 'clear';

export function applyBitMask(data: Uint8Array, mask: Uint8Array, mode: MaskMode): BitResult {
  const len = Math.max(data.length, mask.length);
  if (len === 0) return { bytes: new Uint8Array(0), meta: { note: '输入为空' } };
  const [pd, pm] = alignLeft(data, mask);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    switch (mode) {
      case 'and':
        out[i] = pd[i] & pm[i];
        break;
      case 'or':
        out[i] = pd[i] | pm[i];
        break;
      case 'xor':
        out[i] = pd[i] ^ pm[i];
        break;
      case 'clear':
        out[i] = pd[i] & ~pm[i] & 0xff;
        break;
    }
  }
  const modeLabel: Record<MaskMode, string> = {
    and: '保留掩码位 (AND)',
    or: '置位掩码位 (OR)',
    xor: '翻转掩码位 (XOR)',
    clear: '清除掩码位 (AND NOT)',
  };
  return {
    bytes: out,
    meta: {
      highlightMask: withAlignedMask(mask, len),
      note: `掩码应用：${modeLabel[mode]}；掩码右侧对齐（大端），高亮为掩码中为 1 的位`,
    },
  };
}

export function setBitField(data: Uint8Array, start: number, length: number, value: 0 | 1): BitResult {
  const s = assertInt(start, '起始位');
  const l = assertInt(length, '位域长度', 1);
  const nBits = data.length * 8;
  if (s + l > nBits) {
    throw new UserError(`位域 [${s}, ${s + l}) 超出数据位宽 ${nBits}（有效范围 0..${nBits - 1}）`);
  }
  const field = maskBigInt(l) << BigInt(s);
  const u = bytesToBigInt(data);
  const out = value === 1 ? u | field : u & ~field;
  return {
    bytes: bigIntToBytes(out, data.length),
    meta: {
      highlightRanges: [{ start: s, length: l, label: value === 1 ? '强制置 1 的位域' : '强制清 0 的位域' }],
      note: `位域${value === 1 ? '置 1' : '清 0'}：[${s}, ${s + l}) 共 ${l} 位`,
    },
  };
}

/* ----------------------------- 统计 / 查找 ----------------------------- */

export interface BitStats {
  totalBits: number;
  popcount: number;
  zeroCount: number;
  leadingZeros: number;
  trailingZeros: number;
  firstOne: number;
  lastOne: number;
}

export function bitStats(data: Uint8Array): BitStats {
  const nBits = data.length * 8;
  let pop = 0;
  for (let i = 0; i < data.length; i++) {
    let b = data[i];
    while (b) {
      b &= b - 1;
      pop++;
    }
  }
  let leading = 0;
  let seen = false;
  for (let i = 0; i < data.length; i++) {
    for (let bit = 7; bit >= 0; bit--) {
      if ((data[i] >> bit) & 1) {
        seen = true;
        break;
      }
      leading++;
    }
    if (seen) break;
  }
  let trailing = 0;
  seen = false;
  for (let i = data.length - 1; i >= 0; i--) {
    for (let bit = 0; bit < 8; bit++) {
      if ((data[i] >> bit) & 1) {
        seen = true;
        break;
      }
      trailing++;
    }
    if (seen) break;
  }
  if (pop === 0) {
    leading = nBits;
    trailing = nBits;
  }
  const firstOne = trailing === nBits ? -1 : trailing;
  const lastOne = leading === nBits ? -1 : nBits - 1 - leading;
  return {
    totalBits: nBits,
    popcount: pop,
    zeroCount: nBits - pop,
    leadingZeros: leading,
    trailingZeros: trailing,
    firstOne,
    lastOne,
  };
}

export interface FindBitsResult {
  firstOne: number;
  lastOne: number;
  totalBits: number;
}

/** 第一个 1 = 自低位起最低的置位；最后一个 1 = 自低位起最高的置位。无 1 时均为 -1 */
export function findSetBits(data: Uint8Array): FindBitsResult {
  const stats = bitStats(data);
  return { firstOne: stats.firstOne, lastOne: stats.lastOne, totalBits: stats.totalBits };
}

/**
 * 按字节偏移逐位对齐（从索引 0 开始）比较两个数据流的差异掩码与差异统计：
 *  - 共同长度内：mask[i] = a[i] ^ b[i]，数值不同即计为一个差异字节；
 *  - 超出较短数据长度的字节：视为与缺失侧不同（计入差异字节），mask 取该字节本身，
 *    因此长度不同必然视为不相等，便于差分对比与字符串/文件比较。
 */
export function diffBytes(a: Uint8Array, b: Uint8Array): { mask: Uint8Array; diffBytes: number; diffBits: number; lengthDelta: number } {
  const len = Math.max(a.length, b.length);
  const mask = new Uint8Array(len);
  let diffBytes = 0;
  let diffBits = 0;
  for (let i = 0; i < len; i++) {
    const inA = i < a.length;
    const inB = i < b.length;
    const x = (inA ? a[i] : 0) ^ (inB ? b[i] : 0);
    mask[i] = x;
    if (!inA || !inB || x !== 0) diffBytes++;
    let t = x;
    while (t) {
      t &= t - 1;
      diffBits++;
    }
  }
  return { mask, diffBytes, diffBits, lengthDelta: a.length - b.length };
}

export function combineRanges(ranges: HighlightRange[] | undefined): HighlightRange[] {
  if (!ranges) return [];
  return ranges.filter((r) => r.length > 0 && r.start >= 0);
}

export { concatBytes };

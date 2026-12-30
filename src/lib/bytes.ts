/** 底层字节 / 进制 / 文本编码工具（全部在浏览器本地完成） */

export class UserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserError';
  }
}

export type Endian = 'big' | 'little';

export function clampBytes(bytes: Uint8Array): Uint8Array {
  return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export function padLeftZeros(bytes: Uint8Array, length: number): Uint8Array {
  if (bytes.length >= length) return bytes;
  const out = new Uint8Array(length);
  out.set(bytes, length - bytes.length);
  return out;
}

export function formatByteCount(n: number): string {
  if (n < 1024) return `${n} 字节`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

/* ------------------------------------------------------------------ */
/* Hex                                                                 */
/* ------------------------------------------------------------------ */

/** 清理 Hex 文本：逐 token 解析 0x / \x 前缀（如 "0x1 0x2" -> "0102"），移除空白与常见分隔符，不合法时抛出中文错误 */
export function normalizeHex(input: string): string {
  const trimmed = input.trim();
  if (trimmed === '') return '';
  // 若包含分隔符且含有 0x / \x 前缀，逐 token 清理并把单字符 token（如 0x1）左侧补零为 2 位
  if (/(?:0x|\\x)/i.test(trimmed) && /[\s,;:\-]/.test(trimmed)) {
    const tokens = trimmed.split(/[\s,;:\-]+/).filter(Boolean);
    const parts: string[] = [];
    for (const rawTok of tokens) {
      const hasPrefix = /^(?:0x|\\x)/i.test(rawTok);
      const tok = rawTok.replace(/0x/gi, '').replace(/\\x/gi, '').replace(/_/g, '');
      if (tok === '') continue;
      const bad = tok.match(/[^0-9a-fA-F]/);
      if (bad) {
        throw new UserError(`Hex 中包含非法字符 “${bad[0]}”，仅允许 0-9、a-f、A-F 及分隔符`);
      }
      parts.push(hasPrefix && tok.length % 2 === 1 ? '0' + tok : tok);
    }
    return parts.join('');
  }
  let s = trimmed.replace(/0x/gi, '').replace(/\\x/gi, '');
  s = s.replace(/[\s_,:;\-]/g, '');
  const bad = s.match(/[^0-9a-fA-F]/);
  if (bad) {
    throw new UserError(`Hex 中包含非法字符 “${bad[0]}”，仅允许 0-9、a-f、A-F 及分隔符`);
  }
  return s;
}

export function hexToBytes(input: string, opts: { padOdd?: boolean } = {}): Uint8Array {
  let s = normalizeHex(input);
  if (s.length === 0) return new Uint8Array(0);
  if (s.length % 2 === 1) {
    if (opts.padOdd) s = '0' + s;
    else throw new UserError(`Hex 长度必须为偶数（当前 ${s.length} 位十六进制数字）`);
  }
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function tryHexToBytes(input: string, opts: { padOdd?: boolean } = {}): Uint8Array | null {
  try {
    return hexToBytes(input, opts);
  } catch {
    return null;
  }
}

export function bytesToHex(bytes: Uint8Array, upper = true, sep = ''): string {
  if (bytes.length === 0) return '';
  if (sep === '') {
    let out = '';
    for (let i = 0; i < bytes.length; i++) {
      out += bytes[i].toString(16).padStart(2, '0');
    }
    return upper ? out.toUpperCase() : out;
  }
  const parts: string[] = new Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    const h = bytes[i].toString(16).padStart(2, '0');
    parts[i] = upper ? h.toUpperCase() : h;
  }
  return parts.join(sep);
}

export function bytesToBinary(bytes: Uint8Array, sep = ' '): string {
  if (bytes.length === 0) return '';
  const parts: string[] = new Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) parts[i] = bytes[i].toString(2).padStart(8, '0');
  return parts.join(sep);
}

/** 生成带偏移与 ASCII 预览的十六进制转储文本 */
export function hexDump(bytes: Uint8Array, baseOffset = 0, maxBytes = 4096): string {
  const n = Math.min(bytes.length, maxBytes);
  const lines: string[] = [];
  for (let off = 0; off < n; off += 16) {
    const row = bytes.subarray(off, Math.min(off + 16, n));
    const hex = Array.from(row)
      .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
      .join(' ')
      .padEnd(47, ' ');
    const ascii = Array.from(row)
      .map((b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.'))
      .join('');
    lines.push(`${(baseOffset + off).toString(16).padStart(8, '0').toUpperCase()}  ${hex}  |${ascii}|`);
  }
  if (bytes.length > maxBytes) lines.push(`… 其余 ${bytes.length - maxBytes} 字节已省略`);
  return lines.join('\n');
}

/* ------------------------------------------------------------------ */
/* UTF-8 / UTF-16                                                      */
/* ------------------------------------------------------------------ */

export function utf8Encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function utf8Decode(bytes: Uint8Array, fatal = false): string {
  try {
    return new TextDecoder('utf-8', { fatal }).decode(bytes);
  } catch {
    throw new UserError('输入不是合法的 UTF-8 字节序列');
  }
}

export function utf16Encode(text: string, endian: Endian = 'little', bom = false): Uint8Array {
  const len = text.length;
  const out = new Uint8Array(len * 2 + (bom ? 2 : 0));
  let p = 0;
  if (bom) {
    out[p++] = endian === 'little' ? 0xff : 0xfe;
    out[p++] = endian === 'little' ? 0xfe : 0xff;
  }
  for (let i = 0; i < len; i++) {
    const code = text.charCodeAt(i);
    if (endian === 'little') {
      out[p++] = code & 0xff;
      out[p++] = code >>> 8;
    } else {
      out[p++] = code >>> 8;
      out[p++] = code & 0xff;
    }
  }
  return out;
}

export function utf16Decode(bytes: Uint8Array, endian: Endian = 'little', detectBom = true): string {
  if (bytes.length % 2 !== 0) throw new UserError('UTF-16 解码失败：字节长度必须为偶数');
  let start = 0;
  let useEndian = endian;
  if (detectBom && bytes.length >= 2) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) {
      useEndian = 'little';
      start = 2;
    } else if (bytes[0] === 0xfe && bytes[1] === 0xff) {
      useEndian = 'big';
      start = 2;
    }
  }
  const codes: number[] = [];
  for (let i = start; i < bytes.length; i += 2) {
    codes.push(useEndian === 'little' ? bytes[i] | (bytes[i + 1] << 8) : (bytes[i] << 8) | bytes[i + 1]);
  }
  let result = '';
  const CHUNK = 8192;
  for (let i = 0; i < codes.length; i += CHUNK) {
    result += String.fromCharCode(...codes.slice(i, i + CHUNK));
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* Base64                                                              */
/* ------------------------------------------------------------------ */

const B64_STD = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function bytesToBase64(bytes: Uint8Array, urlSafe = false, padding = true): string {
  const table = urlSafe ? B64_URL : B64_STD;
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += table[b0 >>> 2];
    out += table[((b0 & 0x03) << 4) | (b1 >>> 4)];
    out += i + 1 < bytes.length ? table[((b1 & 0x0f) << 2) | (b2 >>> 6)] : padding ? '=' : '';
    out += i + 2 < bytes.length ? table[b2 & 0x3f] : padding ? '=' : '';
  }
  return out;
}

export function base64ToBytes(input: string): Uint8Array {
  let s = input.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (s.length === 0) return new Uint8Array(0);
  const bad = s.match(/[^A-Za-z0-9+/=]/);
  if (bad) throw new UserError(`Base64 中包含非法字符 “${bad[0]}”`);
  // 去掉尾部填充再校验
  s = s.replace(/=+$/, '');
  if (s.length % 4 === 1) throw new UserError('Base64 长度非法（字符数模 4 余 1）');
  if (s.includes('=')) throw new UserError('Base64 填充符 “=” 只能出现在末尾');
  const lookup = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64_STD.length; i++) lookup[B64_STD.charCodeAt(i)] = i;
  const outLen = Math.floor((s.length * 6) / 8);
  const out = new Uint8Array(outLen);
  let buffer = 0;
  let bits = 0;
  let o = 0;
  for (let i = 0; i < s.length; i++) {
    const v = lookup[s.charCodeAt(i)];
    if (v < 0) throw new UserError(`Base64 中包含非法字符 “${s[i]}”`);
    buffer = (buffer << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (buffer >>> bits) & 0xff;
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* BigInt <-> Bytes                                                    */
/* ------------------------------------------------------------------ */

export function bytesToBigInt(bytes: Uint8Array, endian: Endian = 'big'): bigint {
  let v = 0n;
  if (endian === 'big') {
    for (let i = 0; i < bytes.length; i++) v = (v << 8n) | BigInt(bytes[i]);
  } else {
    for (let i = bytes.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(bytes[i]);
  }
  return v;
}

export function bytesToSignedBigInt(bytes: Uint8Array, endian: Endian = 'big'): bigint {
  if (bytes.length === 0) return 0n;
  return BigInt.asIntN(bytes.length * 8, bytesToBigInt(bytes, endian));
}

/**
 * BigInt → 大端/小端字节。给定 length 时按低 length 字节截断（等同模 2^(8*length)）；
 * 未给定 length 时要求非负并输出最短表示（0 → 单字节 0x00）。
 */
export function bigIntToBytes(value: bigint, length?: number, endian: Endian = 'big'): Uint8Array {
  if (length !== undefined) {
    if (length < 0 || !Number.isInteger(length)) throw new UserError('字节长度必须为非负整数');
    if (length === 0) return new Uint8Array(0);
    const v = BigInt.asUintN(length * 8, value);
    const out = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
      const shift = 8n * BigInt(endian === 'big' ? length - 1 - i : i);
      out[i] = Number((v >> shift) & 0xffn);
    }
    return out;
  }
  if (value < 0n) throw new UserError('负数无法直接转换为无符号字节数组');
  let hex = value.toString(16);
  if (hex.length % 2 === 1) hex = '0' + hex;
  const be = hexToBytes(hex);
  if (endian === 'little') be.reverse();
  return be;
}

/** 有符号整数 → 指定长度的二补码字节 */
export function signedBigIntToBytes(value: bigint, length: number, endian: Endian = 'big'): Uint8Array {
  return bigIntToBytes(BigInt.asUintN(length * 8, value), length, endian);
}

/** 解析灵活的整数文本：支持正负号、0x/0b/0o 前缀、下划线与十进制 */
export function parseBigIntFlexible(input: string | number | bigint): bigint {
  if (typeof input === 'bigint') return input;
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || !Number.isInteger(input)) {
      throw new UserError(`不是整数：${input}`);
    }
    return BigInt(input);
  }
  let s = String(input).trim().replace(/_/g, '');
  if (s === '') throw new UserError('整数不能为空');
  let sign = 1n;
  if (s[0] === '+' || s[0] === '-') {
    if (s[0] === '-') sign = -1n;
    s = s.slice(1).trim();
  }
  let base = 10;
  if (/^0[xX]/.test(s)) {
    base = 16;
    s = s.slice(2);
  } else if (/^0[bB]/.test(s)) {
    base = 2;
    s = s.slice(2);
  } else if (/^0[oO]/.test(s)) {
    base = 8;
    s = s.slice(2);
  }
  if (s === '') throw new UserError('整数格式错误：缺少数字');
  const valid: Record<number, RegExp> = {
    2: /^[01]+$/,
    8: /^[0-7]+$/,
    10: /^[0-9]+$/,
    16: /^[0-9a-fA-F]+$/,
  };
  if (!valid[base].test(s)) throw new UserError(`无法解析为 ${base} 进制整数：“${input}”`);
  let v = 0n;
  const bigBase = BigInt(base);
  for (const ch of s) {
    const d = parseInt(ch, base);
    v = v * bigBase + BigInt(d);
  }
  return sign * v;
}

export function parseBigIntOrNull(input: string): bigint | null {
  try {
    return parseBigIntFlexible(input);
  } catch {
    return null;
  }
}

/** 按给定进制解析无符号整数文本 */
export function parseInBase(input: string, base: 2 | 8 | 10 | 16): bigint {
  let s = input.trim().replace(/[\s_]/g, '');
  if (s === '') throw new UserError('数值不能为空');
  let sign = 1n;
  if (s[0] === '-' || s[0] === '+') {
    if (s[0] === '-') sign = -1n;
    s = s.slice(1);
  }
  const prefix: Record<number, RegExp> = { 2: /^0b/i, 8: /^0o/i, 10: /^\$^/, 16: /^0x/i };
  if (prefix[base].test(s)) s = s.slice(2);
  const valid: Record<number, RegExp> = { 2: /^[01]+$/, 8: /^[0-7]+$/, 10: /^[0-9]+$/, 16: /^[0-9a-fA-F]+$/ };
  if (!valid[base].test(s)) throw new UserError(`“${input}” 不是合法的 ${base} 进制数`);
  return sign * parseBigIntFlexible(base === 16 ? '0x' + s : base === 2 ? '0b' + s : base === 8 ? '0o' + s : s);
}

/* ------------------------------------------------------------------ */
/* 杂项                                                                */
/* ------------------------------------------------------------------ */

export function toUint8Array(data: ArrayBuffer | Uint8Array): Uint8Array {
  return data instanceof Uint8Array ? data : new Uint8Array(data);
}

/** 复制一份底层 ArrayBuffer，避免 WebCrypto 的 BufferSource 类型与 SharedArrayBuffer 冲突 */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  return copy.buffer;
}

export function utf8Preview(bytes: Uint8Array, max = 80): string {
  const limit = Math.max(1, Math.floor(max));
  // 只解码可能用到的那部分字节（UTF-8 每个字符最多 4 字节），避免超大输入生成巨型字符串
  const cut = Math.min(bytes.length, limit * 4 + 4);
  const truncatedBytes = cut < bytes.length;
  const s = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, cut), { stream: truncatedBytes });
  let out = '';
  let count = 0;
  let more = truncatedBytes;
  for (const ch of s) {
    if (count >= limit) {
      more = true;
      break;
    }
    const code = ch.codePointAt(0)!;
    if (code < 0x20 || code === 0x7f) out += code === 0x0a ? '↵' : code === 0x0d ? '' : code === 0x09 ? '⇥' : '·';
    else out += ch;
    count++;
  }
  return more ? out + '…' : out;
}

/** 自定义密码组件核心：S 盒工具与 TEA / XTEA / XXTEA 纯 JS 实现（无任何外部依赖） */
import { UserError, bytesToHex, hexToBytes, parseBigIntFlexible, type Endian } from './bytes';
import { pkcs7Pad, pkcs7Unpad } from './crypto';

/* ------------------------------------------------------------------ */
/* S 盒                                                                */
/* ------------------------------------------------------------------ */

const AES_SBOX_HEX =
  '637c777bf26b6fc53001672bfed7ab76' +
  'ca82c97dfa5947f0add4a2af9ca472c0' +
  'b7fd9326363ff7cc34a5e5f171d83115' +
  '04c723c31896059a071280e2eb27b275' +
  '09832c1a1b6e5aa0523bd6b329e32f84' +
  '53d100ed20fcb15b6acbbe394a4c58cf' +
  'd0efaafb434d338545f9027f503c9fa8' +
  '51a3408f929d38f5bcb6da2110fff3d2' +
  'cd0c13ec5f974417c4a77e3d645d1973' +
  '60814fdc222a908846eeb814de5e0bdb' +
  'e0323a0a4906245cc2d3ac629195e479' +
  'e7c8376d8dd54ea96c56f4ea657aae08' +
  'ba78252e1ca6b4c6e8dd741f4bbd8b8a' +
  '703eb5664803f60e613557b986c11d9e' +
  'e1f8981169d98e949b1e87e9ce5528df' +
  '8ca1890dbfe6426841992d0fb054bb16';

export const AES_SBOX: Uint8Array = hexToBytes(AES_SBOX_HEX);
export const AES_SBOX_HEX_STRING = AES_SBOX_HEX.toUpperCase();

function fmtByteList(list: number[]): string {
  return list.slice(0, 4).map((v) => `0x${v.toString(16).padStart(2, '0').toUpperCase()}`).join('、') + (list.length > 4 ? ' 等' : '');
}

/** 校验 S 盒：必须恰好 256 字节且为 0..255 的排列（双射） */
export function validateSbox(sbox: Uint8Array, label = 'S 盒'): void {
  if (sbox.length !== 256) {
    throw new UserError(`${label}长度必须为 256 字节，当前为 ${sbox.length} 字节`);
  }
  const seen = new Uint8Array(256);
  const dups: number[] = [];
  for (let i = 0; i < 256; i++) {
    const v = sbox[i];
    if (seen[v]) {
      if (!dups.includes(v)) dups.push(v);
    }
    seen[v] = 1;
  }
  const missing: number[] = [];
  for (let i = 0; i < 256; i++) if (!seen[i]) missing.push(i);
  if (dups.length > 0 || missing.length > 0) {
    throw new UserError(
      `${label}必须是 0–255 的双射（每个值恰好出现一次）：发现重复值 ${fmtByteList(dups)}，缺失值 ${fmtByteList(missing)}`,
    );
  }
}

export function invertSbox(sbox: Uint8Array, label = 'S 盒'): Uint8Array {
  validateSbox(sbox, label);
  const inv = new Uint8Array(256);
  for (let i = 0; i < 256; i++) inv[sbox[i]] = i;
  return inv;
}

export function applySbox(data: Uint8Array, sbox: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = sbox[data[i]];
  return out;
}

/**
 * 解析 S 盒输入，支持：
 *  - 连续 Hex 字符串（512 位十六进制数字，可带 0x 前缀、空格、逗号、换行等分隔符）；
 *  - 数组形式：JSON 数组、Python 风格数组或逗号 / 空格分隔的整数列表，元素支持十进制与 0x / 0b / 0o 前缀。
 */
export function parseSboxSpec(input: string, label = 'S 盒'): Uint8Array {
  const text = input.trim();
  if (text === '') throw new UserError(`${label}不能为空：需要 256 字节（512 位 Hex 字符串或 256 个整数组成的数组）`);

  const parseValue = (token: string, index: number): number => {
    let t = token.trim().replace(/^['"]|['"]$/g, '');
    if (t === '') throw new UserError(`${label}第 ${index + 1} 个元素为空`);
    let v: number;
    if (/^0x[0-9a-f]+$/i.test(t)) v = parseInt(t.slice(2), 16);
    else if (/^0b[01]+$/i.test(t)) v = parseInt(t.slice(2), 2);
    else if (/^0o[0-7]+$/i.test(t)) v = parseInt(t.slice(2), 8);
    else if (/^[-+]?\d+$/.test(t)) v = Number(t);
    else if (/^[0-9a-f]{1,2}$/i.test(t)) v = parseInt(t, 16); // 容忍形如 7c 的十六进制写法
    else throw new UserError(`${label}第 ${index + 1} 个元素 “${token}” 不是合法整数（应为 0–255）`);
    if (!Number.isInteger(v) || v < 0 || v > 255) {
      throw new UserError(`${label}第 ${index + 1} 个元素 ${token} 超出范围（必须为 0–255 的整数）`);
    }
    return v;
  };

  const fromValues = (values: number[]): Uint8Array => {
    if (values.length !== 256) {
      throw new UserError(`${label}长度必须为 256 字节，当前为 ${values.length} 字节（元素）`);
    }
    return Uint8Array.from(values);
  };

  // 1) 方括号包裹的数组形式
  if (text.startsWith('[')) {
    if (!text.endsWith(']')) throw new UserError(`${label}数组格式错误：缺少右方括号 ]`);
    const body = text.slice(1, -1).trim();
    if (body === '') throw new UserError(`${label}长度必须为 256 字节，当前为 0 字节（空数组）`);
    const tokens = body.split(/[\s,;]+/).filter(Boolean);
    return fromValues(tokens.map(parseValue));
  }

  // 2) 含分隔符：若每段都是长度 >= 4 的纯十六进制块（例如按行/按 32 位分组的 512 位 Hex），按连续 Hex 字符串解析
  if (/[\s,;:]/.test(text)) {
    const tokens = text.split(/[\s,;:]+/).filter(Boolean);
    if (tokens.length > 0 && tokens.every((t) => t.length >= 4 && /^[0-9a-fA-F]+$/.test(t))) {
      const joined = tokens.join('');
      if (joined.length % 2 !== 0) {
        throw new UserError(`${label} Hex 字符串长度必须为偶数（每字节 2 位十六进制），当前为 ${joined.length} 位`);
      }
      const bytes = hexToBytes(joined);
      if (bytes.length !== 256) {
        throw new UserError(`${label}长度必须为 256 字节，当前 Hex 字符串解析为 ${bytes.length} 字节`);
      }
      return bytes;
    }
    return fromValues(tokens.map(parseValue));
  }

  // 3) 连续字符串：按 Hex 处理
  let hex = text.replace(/^0x/i, '').replace(/\\x/gi, '');
  if (/^[0-9a-fA-F]+$/.test(hex)) {
    if (hex.length % 2 !== 0) {
      throw new UserError(`${label} Hex 字符串长度必须为偶数（每字节 2 位十六进制），当前为 ${hex.length} 位`);
    }
    const bytes = hexToBytes(hex);
    if (bytes.length !== 256) {
      throw new UserError(`${label}长度必须为 256 字节，当前 Hex 字符串解析为 ${bytes.length} 字节`);
    }
    return bytes;
  }
  throw new UserError(`${label}格式错误：请提供 512 位 Hex 字符串或 256 个 0–255 整数组成的数组`);
}

/* ------------------------------------------------------------------ */
/* TEA / XTEA / XXTEA                                                  */
/* ------------------------------------------------------------------ */

export type TeaMode = 'TEA' | 'XTEA' | 'XXTEA';

export interface TeaTransformOptions {
  mode: TeaMode;
  encrypt: boolean;
  key: Uint8Array;
  rounds: number;
  delta: number;
  padding: boolean;
  /** 32 位字字节序，默认 'big'（大端）；处理 x86/ARM 内存小端数据时可设为 'little' */
  endian?: Endian;
  /** 每轮结束回调：round 从 1 开始；blockIndex 从 0 开始；state 为该块（XXTEA 为整段）当前字节 */
  onRound?: (round: number, blockIndex: number, blocks: number, state: Uint8Array) => void;
}

export function validateTeaParams(key: Uint8Array, rounds: number, delta: number): void {
  if (key.length !== 16) {
    throw new UserError(`TEA 家族密钥必须为 128 位（16 字节），当前为 ${key.length} 字节`);
  }
  if (!Number.isInteger(rounds) || rounds < 1) throw new UserError('TEA 家族轮数必须为正整数');
  if (rounds > 100000) throw new UserError('TEA 家族轮数过大（上限 100000），以免长时间阻塞页面');
  if (!Number.isInteger(delta) || delta < 0 || delta > 0xffffffff) throw new UserError('Delta 必须是 32 位无符号整数（0x00000000–0xFFFFFFFF）');
}

function readU32(b: Uint8Array, off: number, endian: Endian = 'big'): number {
  if (endian === 'little') {
    return (b[off] | (b[off + 1] << 8) | (b[off + 2] << 16) | (b[off + 3] << 24)) >>> 0;
  }
  return ((b[off] << 24) | (b[off + 1] << 16) | (b[off + 2] << 8) | b[off + 3]) >>> 0;
}

function writeU32(b: Uint8Array, off: number, v: number, endian: Endian = 'big'): void {
  if (endian === 'little') {
    b[off] = v & 0xff;
    b[off + 1] = (v >>> 8) & 0xff;
    b[off + 2] = (v >>> 16) & 0xff;
    b[off + 3] = (v >>> 24) & 0xff;
  } else {
    b[off] = (v >>> 24) & 0xff;
    b[off + 1] = (v >>> 16) & 0xff;
    b[off + 2] = (v >>> 8) & 0xff;
    b[off + 3] = v & 0xff;
  }
}

function keyToWords(key: Uint8Array, endian: Endian = 'big'): [number, number, number, number] {
  return [
    readU32(key, 0, endian),
    readU32(key, 4, endian),
    readU32(key, 8, endian),
    readU32(key, 12, endian),
  ];
}

function readU32BE(b: Uint8Array, off: number): number {
  return readU32(b, off, 'big');
}

function writeU32BE(b: Uint8Array, off: number, v: number): void {
  writeU32(b, off, v, 'big');
}

function bytesToWords(data: Uint8Array, endian: Endian = 'big'): Uint32Array {
  const words = new Uint32Array(data.length / 4);
  for (let i = 0; i < words.length; i++) words[i] = readU32(data, i * 4, endian);
  return words;
}

function wordsToBytes(words: Uint32Array, endian: Endian = 'big'): Uint8Array {
  const out = new Uint8Array(words.length * 4);
  for (let i = 0; i < words.length; i++) writeU32(out, i * 4, words[i], endian);
  return out;
}

/** TEA 单块加密 / 解密（v0,v1 为大端 32 位字） */
export function teaBlock(v0In: number, v1In: number, key: Uint8Array, rounds: number, delta: number, encrypt: boolean, endian: Endian = 'big'): [number, number] {
  const [k0, k1, k2, k3] = keyToWords(key, endian);
  let v0 = v0In >>> 0;
  let v1 = v1In >>> 0;
  const d = delta >>> 0;
  if (encrypt) {
    let sum = 0;
    for (let i = 0; i < rounds; i++) {
      sum = (sum + d) >>> 0;
      v0 = (v0 + ((((v1 << 4) >>> 0) + k0) ^ (v1 + sum) ^ (((v1 >>> 5) >>> 0) + k1))) >>> 0;
      v1 = (v1 + ((((v0 << 4) >>> 0) + k2) ^ (v0 + sum) ^ (((v0 >>> 5) >>> 0) + k3))) >>> 0;
    }
  } else {
    let sum = Math.imul(d, rounds) >>> 0;
    for (let i = 0; i < rounds; i++) {
      v1 = (v1 - ((((v0 << 4) >>> 0) + k2) ^ (v0 + sum) ^ (((v0 >>> 5) >>> 0) + k3))) >>> 0;
      v0 = (v0 - ((((v1 << 4) >>> 0) + k0) ^ (v1 + sum) ^ (((v1 >>> 5) >>> 0) + k1))) >>> 0;
      sum = (sum - d) >>> 0;
    }
  }
  return [v0 >>> 0, v1 >>> 0];
}

/** XTEA 单块加密 / 解密 */
export function xteaBlock(v0In: number, v1In: number, key: Uint8Array, rounds: number, delta: number, encrypt: boolean, endian: Endian = 'big'): [number, number] {
  const k = keyToWords(key, endian);
  let v0 = v0In >>> 0;
  let v1 = v1In >>> 0;
  const d = delta >>> 0;
  if (encrypt) {
    let sum = 0;
    for (let i = 0; i < rounds; i++) {
      v0 = (v0 + (((((v1 << 4) ^ (v1 >>> 5)) >>> 0) + v1) ^ (sum + k[sum & 3]))) >>> 0;
      sum = (sum + d) >>> 0;
      v1 = (v1 + (((((v0 << 4) ^ (v0 >>> 5)) >>> 0) + v0) ^ (sum + k[(sum >>> 11) & 3]))) >>> 0;
    }
  } else {
    let sum = Math.imul(d, rounds) >>> 0;
    for (let i = 0; i < rounds; i++) {
      v1 = (v1 - (((((v0 << 4) ^ (v0 >>> 5)) >>> 0) + v0) ^ (sum + k[(sum >>> 11) & 3]))) >>> 0;
      sum = (sum - d) >>> 0;
      v0 = (v0 - (((((v1 << 4) ^ (v1 >>> 5)) >>> 0) + v1) ^ (sum + k[sum & 3]))) >>> 0;
    }
  }
  return [v0 >>> 0, v1 >>> 0];
}

/** XXTEA 多字块加密 / 解密（原地修改 words，n >= 2） */
export function xxteaWords(words: Uint32Array, key: Uint8Array, rounds: number, delta: number, encrypt: boolean, endian: Endian = 'big'): void {
  const n = words.length;
  if (n < 2) throw new UserError('XXTEA 至少需要 2 个 32 位字（8 字节）的数据块');
  const k = keyToWords(key, endian);
  const d = delta >>> 0;
  const mx = (p: number, e: number, sum: number, y: number, z: number): number => {
    const a = ((z >>> 5) ^ (y << 2)) + ((y >>> 3) ^ (z << 4));
    const b = (sum ^ y) + (k[(p & 3) ^ e] ^ z);
    return (a ^ b) >>> 0;
  };
  if (encrypt) {
    let sum = 0;
    let z = words[n - 1];
    for (let q = 0; q < rounds; q++) {
      sum = (sum + d) >>> 0;
      const e = (sum >>> 2) & 3;
      for (let p = 0; p < n - 1; p++) {
        const y = words[p + 1];
        z = words[p] = (words[p] + mx(p, e, sum, y, z)) >>> 0;
      }
      const y0 = words[0];
      z = words[n - 1] = (words[n - 1] + mx(n - 1, e, sum, y0, z)) >>> 0;
    }
  } else {
    let sum = Math.imul(d, rounds) >>> 0;
    let y = words[0];
    for (let q = 0; q < rounds; q++) {
      const e = (sum >>> 2) & 3;
      for (let p = n - 1; p > 0; p--) {
        const z = words[p - 1];
        y = words[p] = (words[p] - mx(p, e, sum, y, z)) >>> 0;
      }
      const z = words[n - 1];
      y = words[0] = (words[0] - mx(0, e, sum, y, z)) >>> 0;
      sum = (sum - d) >>> 0;
    }
  }
}

function pkcs7Pad8(data: Uint8Array): Uint8Array {
  return pkcs7Pad(data, 8);
}

function pkcs7Unpad8(data: Uint8Array): Uint8Array {
  if (data.length === 0 || data.length % 8 !== 0) {
    throw new UserError('TEA 家族解密失败：密文长度必须是 8 字节的整数倍（或数据为空）');
  }
  try {
    return pkcs7Unpad(data, 8);
  } catch {
    throw new UserError('TEA 家族解密失败：PKCS#7 填充无效（密钥、轮数、Delta 或模式可能不正确）');
  }
}

/**
 * TEA / XTEA / XXTEA 的 ECB 变换入口。
 *  - TEA / XTEA：按 8 字节分组独立处理；padding 开启时使用 PKCS#7（块大小 8）。
 *  - XXTEA：整段数据视为一个可变长度分组（至少 8 字节）；padding 开启时同样补齐到 8 字节边界，
 *    轮数由 rounds 指定（默认 32，与其它两种模式保持一致；标准建议值为 6 + 52/n）。
 */
export function teaFamilyTransform(data: Uint8Array, opts: TeaTransformOptions): Uint8Array {
  const { mode, encrypt, key, rounds, delta, padding, onRound } = opts;
  const endian: Endian = opts.endian === 'little' ? 'little' : 'big';
  validateTeaParams(key, rounds, delta);
  const modeLabel = mode;

  if (mode === 'XXTEA') {
    let buf: Uint8Array;
    if (encrypt) {
      if (padding) buf = pkcs7Pad8(data);
      else {
        if (data.length === 0) throw new UserError('XXTEA 关闭填充时数据长度不能为空，且必须为 8 字节的整数倍（至少 8 字节）');
        if (data.length % 8 !== 0) throw new UserError(`XXTEA 关闭填充时数据长度必须为 8 字节的整数倍（当前 ${data.length} 字节）`);
        if (data.length < 8) throw new UserError('XXTEA 数据至少需要 8 字节（2 个 32 位字）');
        buf = data.slice();
      }
    } else {
      if (data.length === 0 || data.length % 8 !== 0) {
        throw new UserError(`XXTEA 密文长度必须为 8 字节的正整数倍（当前 ${data.length} 字节）`);
      }
      buf = data.slice();
    }
    const words = bytesToWords(buf, endian);
    const totalRounds = rounds;
    try {
      // 分轮执行以便输出每轮中间结果
      const keyWords = keyToWords(key, endian);
      if (encrypt) {
        let z = words[words.length - 1];
        let sum = 0;
        for (let q = 0; q < totalRounds; q++) {
          sum = (sum + (delta >>> 0)) >>> 0;
          const e = (sum >>> 2) & 3;
          for (let p = 0; p < words.length - 1; p++) {
            const y = words[p + 1];
            const a = (((z >>> 5) ^ (y << 2)) + ((y >>> 3) ^ (z << 4))) >>> 0;
            const b = (((sum ^ y) + (keyWords[(p & 3) ^ e] ^ z)) >>> 0);
            words[p] = (words[p] + ((a ^ b) >>> 0)) >>> 0;
            z = words[p];
          }
          const y0 = words[0];
          const a0 = (((z >>> 5) ^ (y0 << 2)) + ((y0 >>> 3) ^ (z << 4))) >>> 0;
          const b0 = (((sum ^ y0) + (keyWords[((words.length - 1) & 3) ^ e] ^ z)) >>> 0);
          z = words[words.length - 1] = (words[words.length - 1] + ((a0 ^ b0) >>> 0)) >>> 0;
          if (onRound) onRound(q + 1, 0, 1, wordsToBytes(words, endian));
        }
      } else {
        let sum = Math.imul(delta >>> 0, totalRounds) >>> 0;
        let y = words[0];
        for (let q = 0; q < totalRounds; q++) {
          const e = (sum >>> 2) & 3;
          for (let p = words.length - 1; p > 0; p--) {
            const z = words[p - 1];
            const a = ((((z >>> 5) ^ (y << 2)) + ((y >>> 3) ^ (z << 4)))) >>> 0;
            const b = (((sum ^ y) + (keyWords[(p & 3) ^ e] ^ z)) >>> 0);
            y = words[p] = (words[p] - ((a ^ b) >>> 0)) >>> 0;
          }
          const z = words[words.length - 1];
          const a = ((((z >>> 5) ^ (y << 2)) + ((y >>> 3) ^ (z << 4)))) >>> 0;
          const b = (((sum ^ y) + (keyWords[e] ^ z)) >>> 0);
          y = words[0] = (words[0] - ((a ^ b) >>> 0)) >>> 0;
          sum = (sum - (delta >>> 0)) >>> 0;
          if (onRound) onRound(q + 1, 0, 1, wordsToBytes(words, endian));
        }
      }
      buf = wordsToBytes(words, endian);
    } catch (e) {
      if (e instanceof UserError) throw e;
      throw new UserError(`${modeLabel} 变换失败：${e instanceof Error ? e.message : String(e)}`);
    }
    if (!encrypt && padding) {
      try {
        return pkcs7Unpad8(buf);
      } catch (e) {
        throw e instanceof UserError ? e : new UserError(`${modeLabel} 解密失败：${String(e)}`);
      }
    }
    return buf;
  }

  // TEA / XTEA：8 字节 ECB 分组
  if (encrypt) {
    const buf = padding ? pkcs7Pad8(data) : data.slice();
    if (!padding && buf.length % 8 !== 0) {
      throw new UserError(`${modeLabel} 关闭填充时数据长度必须为 8 字节的整数倍（当前 ${buf.length} 字节）`);
    }
    if (buf.length === 0) return new Uint8Array(0);
    const blocks = buf.length / 8;
    for (let b = 0; b < blocks; b++) {
      const off = b * 8;
      let v0 = readU32(buf, off, endian);
      let v1 = readU32(buf, off + 4, endian);
      const blockFn = mode === 'TEA' ? teaBlock : xteaBlock;
      const outBlock = new Uint8Array(8);
      if (!onRound) {
        [v0, v1] = blockFn(v0, v1, key, rounds, delta, true);
        writeU32BE(outBlock, 0, v0);
        writeU32BE(outBlock, 4, v1);
        buf.set(outBlock, off);
      } else {
        // 逐轮执行并回调中间状态
        execTeaOrXteaRounds(mode, buf, off, key, rounds, delta, true, (round, v0r, v1r) => {
          writeU32BE(outBlock, 0, v0r);
          writeU32BE(outBlock, 4, v1r);
          onRound(round, b, blocks, outBlock.slice());
        });
        buf.set(outBlock, off);
      }
    }
    return buf;
  }

  if (data.length === 0 || data.length % 8 !== 0) {
    throw new UserError(`${modeLabel} 密文长度必须为 8 字节的正整数倍（当前 ${data.length} 字节）`);
  }
  const buf = data.slice();
  const blocks = buf.length / 8;
  for (let b = 0; b < blocks; b++) {
    const off = b * 8;
    const blockFn = mode === 'TEA' ? teaBlock : xteaBlock;
    if (!onRound) {
      let v0 = readU32(buf, off, endian);
      let v1 = readU32(buf, off + 4, endian);
      [v0, v1] = blockFn(v0, v1, key, rounds, delta, false);
      writeU32BE(buf, off, v0);
      writeU32BE(buf, off + 4, v1);
    } else {
      const outBlock = new Uint8Array(8);
      execTeaOrXteaRounds(mode, buf, off, key, rounds, delta, false, (round, v0r, v1r) => {
        writeU32BE(outBlock, 0, v0r);
        writeU32BE(outBlock, 4, v1r);
        onRound(round, b, blocks, outBlock.slice());
      });
      buf.set(outBlock, off);
    }
  }
  if (padding) return pkcs7Unpad8(buf);
  return buf;
}

/** 供日志逐轮回调使用的 TEA / XTEA 执行器（与 teaBlock / xteaBlock 语义一致） */
function execTeaOrXteaRounds(
  mode: 'TEA' | 'XTEA',
  buf: Uint8Array,
  off: number,
  key: Uint8Array,
  rounds: number,
  delta: number,
  encrypt: boolean,
  onRound: (round: number, v0: number, v1: number) => void,
  endian: Endian = 'big',
): void {
  const k = keyToWords(key, endian);
  const d = delta >>> 0;
  let v0 = readU32(buf, off, endian);
  let v1 = readU32(buf, off + 4, endian);
  if (mode === 'TEA') {
    if (encrypt) {
      let sum = 0;
      for (let i = 0; i < rounds; i++) {
        sum = (sum + d) >>> 0;
        v0 = (v0 + ((((v1 << 4) >>> 0) + k[0]) ^ (v1 + sum) ^ (((v1 >>> 5) >>> 0) + k[1]))) >>> 0;
        v1 = (v1 + ((((v0 << 4) >>> 0) + k[2]) ^ (v0 + sum) ^ (((v0 >>> 5) >>> 0) + k[3]))) >>> 0;
        onRound(i + 1, v0, v1);
      }
    } else {
      let sum = Math.imul(d, rounds) >>> 0;
      for (let i = 0; i < rounds; i++) {
        v1 = (v1 - ((((v0 << 4) >>> 0) + k[2]) ^ (v0 + sum) ^ (((v0 >>> 5) >>> 0) + k[3]))) >>> 0;
        v0 = (v0 - ((((v1 << 4) >>> 0) + k[0]) ^ (v1 + sum) ^ (((v1 >>> 5) >>> 0) + k[1]))) >>> 0;
        sum = (sum - d) >>> 0;
        onRound(i + 1, v0, v1);
      }
    }
  } else {
    if (encrypt) {
      let sum = 0;
      for (let i = 0; i < rounds; i++) {
        v0 = (v0 + (((((v1 << 4) ^ (v1 >>> 5)) >>> 0) + v1) ^ (sum + k[sum & 3]))) >>> 0;
        sum = (sum + d) >>> 0;
        v1 = (v1 + (((((v0 << 4) ^ (v0 >>> 5)) >>> 0) + v0) ^ (sum + k[(sum >>> 11) & 3]))) >>> 0;
        onRound(i + 1, v0, v1);
      }
    } else {
      let sum = Math.imul(d, rounds) >>> 0;
      for (let i = 0; i < rounds; i++) {
        v1 = (v1 - (((((v0 << 4) ^ (v0 >>> 5)) >>> 0) + v0) ^ (sum + k[(sum >>> 11) & 3]))) >>> 0;
        sum = (sum - d) >>> 0;
        v0 = (v0 - (((((v1 << 4) ^ (v1 >>> 5)) >>> 0) + v1) ^ (sum + k[sum & 3]))) >>> 0;
        onRound(i + 1, v0, v1);
      }
    }
  }
}

/** 解析 Delta 参数（支持 0x 十六进制、十进制与负数的 32 位回绕） */
export function parseDelta(text: string): number {
  let n: bigint;
  try {
    n = parseBigIntFlexible(text);
  } catch (e) {
    throw new UserError(`Delta 值无法解析：${e instanceof Error ? e.message : String(e)}`);
  }
  return Number(BigInt.asUintN(32, n));
}

export { xxteaWords as xxteaTransformWords };

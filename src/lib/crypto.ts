/** 哈希、校验、对称加密与 KDF（WebCrypto + 纯 JS 补充实现） */
import { UserError, bytesToBigInt, concatBytes, toArrayBuffer } from './bytes';

/* ------------------------------------------------------------------ */
/* WebCrypto 辅助                                                      */
/* ------------------------------------------------------------------ */

function getSubtle(): SubtleCrypto {
  const c = globalThis.crypto;
  if (!c || !c.subtle) {
    throw new UserError('当前环境不支持 WebCrypto（请通过 localhost 或 HTTPS 访问）');
  }
  return c.subtle;
}

export type ShaAlgorithm = 'SHA-1' | 'SHA-256';
export type HashAlgorithm = 'MD5' | 'SHA-1' | 'SHA-256';
export const HASH_OPTIONS = [
  { value: 'SHA-256', label: 'SHA-256' },
  { value: 'SHA-1', label: 'SHA-1' },
  { value: 'MD5', label: 'MD5' },
];

export async function computeHash(algorithm: HashAlgorithm, data: Uint8Array): Promise<Uint8Array> {
  if (algorithm === 'MD5') return md5(data);
  const buf = await getSubtle().digest(algorithm, toArrayBuffer(data));
  return new Uint8Array(buf);
}

export async function computeHmac(algorithm: ShaAlgorithm, key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  if (key.length === 0) throw new UserError('HMAC 密钥不能为空');
  const subtle = getSubtle();
  const cryptoKey = await subtle.importKey('raw', toArrayBuffer(key), { name: 'HMAC', hash: algorithm }, false, ['sign']);
  const sig = await subtle.sign('HMAC', cryptoKey, toArrayBuffer(data));
  return new Uint8Array(sig);
}

export async function derivePbkdf2(
  password: Uint8Array,
  salt: Uint8Array,
  iterations: number,
  hash: ShaAlgorithm,
  lengthBytes: number,
): Promise<Uint8Array> {
  if (!Number.isInteger(iterations) || iterations < 1) throw new UserError('PBKDF2 迭代次数必须为正整数');
  if (!Number.isInteger(lengthBytes) || lengthBytes < 1 || lengthBytes > 65536) {
    throw new UserError('PBKDF2 派生长度必须在 1..65536 字节之间');
  }
  const subtle = getSubtle();
  const baseKey = await subtle.importKey('raw', toArrayBuffer(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle.deriveBits(
    { name: 'PBKDF2', salt: toArrayBuffer(salt), iterations, hash },
    baseKey,
    lengthBytes * 8,
  );
  return new Uint8Array(bits);
}

/* ------------------------------------------------------------------ */
/* AES-CBC / AES-ECB（基于 WebCrypto）                                  */
/* ------------------------------------------------------------------ */

export type AesMode = 'CBC' | 'ECB' | 'GCM';

export function validateAesKey(key: Uint8Array): void {
  if (![16, 24, 32].includes(key.length)) {
    throw new UserError(`AES 密钥长度必须为 16 / 24 / 32 字节（当前 ${key.length} 字节）`);
  }
}

export function pkcs7Pad(data: Uint8Array, blockSize = 16): Uint8Array {
  const padLen = blockSize - (data.length % blockSize);
  const out = new Uint8Array(data.length + padLen);
  out.set(data, 0);
  out.fill(padLen, data.length);
  return out;
}

export function pkcs7Unpad(data: Uint8Array, blockSize = 16): Uint8Array {
  if (data.length === 0 || data.length % blockSize !== 0) {
    throw new UserError('解密失败：密文长度不是 16 字节的整数倍（或数据为空）');
  }
  const padLen = data[data.length - 1];
  if (padLen < 1 || padLen > blockSize) throw new UserError('解密失败：PKCS#7 填充无效（密钥或密文可能不正确）');
  for (let i = data.length - padLen; i < data.length; i++) {
    if (data[i] !== padLen) throw new UserError('解密失败：PKCS#7 填充无效（密钥或密文可能不正确）');
  }
  return data.slice(0, data.length - padLen);
}

async function importAesKey(key: Uint8Array): Promise<CryptoKey> {
  validateAesKey(key);
  return getSubtle().importKey('raw', toArrayBuffer(key), { name: 'AES-CBC' }, false, ['encrypt', 'decrypt']);
}

export function randomBytes(length: number): Uint8Array {
  const buf = new Uint8Array(length);
  globalThis.crypto.getRandomValues(buf);
  return buf;
}

export async function aesEncrypt(data: Uint8Array, key: Uint8Array, mode: AesMode, iv: Uint8Array): Promise<Uint8Array> {
  validateAesKey(key);
  const subtle = getSubtle();
  const cryptoKey = await importAesKey(key);
  if (mode === 'GCM') {
    if (!iv || iv.length !== 12) throw new UserError(`AES-GCM 的 IV / Nonce 必须为 12 字节（当前 ${iv ? iv.length : 0} 字节）`);
    validateAesKey(key);
    const gcmKey = await getSubtle().importKey('raw', toArrayBuffer(key), { name: 'AES-GCM' }, false, ['encrypt']);
    const ct = await getSubtle().encrypt({ name: 'AES-GCM', iv: toArrayBuffer(iv) }, gcmKey, toArrayBuffer(data));
    return new Uint8Array(ct);
  }
  if (mode === 'CBC') {
    if (iv.length !== 16) throw new UserError(`AES-CBC 的 IV 必须为 16 字节（当前 ${iv.length} 字节）`);
    const res = await subtle.encrypt({ name: 'AES-CBC', iv: toArrayBuffer(iv) }, cryptoKey, toArrayBuffer(data));
    return new Uint8Array(res);
  }
  // ECB：对每个 16 字节分组单独调用零 IV 的 AES-CBC 加密。
  // WebCrypto 的 AES-CBC 会自动做 PKCS#7 填充，因此每块输出 32 字节，截取前 16 字节即为原始 ECB 密文分组。
  const padded = pkcs7Pad(data, 16);
  const zeroIv = new Uint8Array(16);
  const blocks: Uint8Array[] = [];
  for (let off = 0; off < padded.length; off += 16) {
    const block = padded.subarray(off, off + 16);
    const res = await subtle.encrypt({ name: 'AES-CBC', iv: toArrayBuffer(zeroIv) }, cryptoKey, toArrayBuffer(block));
    blocks.push(new Uint8Array(res).subarray(0, 16));
  }
  return concatBytes(...blocks);
}

export async function aesDecrypt(data: Uint8Array, key: Uint8Array, mode: AesMode, iv: Uint8Array): Promise<Uint8Array> {
  validateAesKey(key);
  const subtle = getSubtle();
  if (mode === 'GCM') {
    if (!iv || iv.length !== 12) throw new UserError(`AES-GCM 的 IV / Nonce 必须为 12 字节（当前 ${iv ? iv.length : 0} 字节）`);
    if (data.length < 16) throw new UserError('AES-GCM 解密失败：密文长度至少需要 16 字节（含认证标签）');
    try {
      const gcmKey = await subtle.importKey('raw', toArrayBuffer(key), { name: 'AES-GCM' }, false, ['decrypt']);
      const pt = await subtle.decrypt({ name: 'AES-GCM', iv: toArrayBuffer(iv) }, gcmKey, toArrayBuffer(data));
      return new Uint8Array(pt);
    } catch {
      throw new UserError('AES-GCM 解密失败：密钥 / IV 不正确，或密文认证标签校验未通过');
    }
  }
  if (data.length === 0 || data.length % 16 !== 0) {
    throw new UserError('AES 解密失败：密文长度必须为 16 字节的正整数倍');
  }
  const cryptoKey = await importAesKey(key);
  if (mode === 'CBC') {
    if (iv.length !== 16) throw new UserError(`AES-CBC 的 IV 必须为 16 字节（当前 ${iv.length} 字节）`);
    try {
      const res = await subtle.decrypt({ name: 'AES-CBC', iv: toArrayBuffer(iv) }, cryptoKey, toArrayBuffer(data));
      return new Uint8Array(res);
    } catch {
      throw new UserError('AES-CBC 解密失败：密钥 / IV 不正确，或密文填充无效');
    }
  }
  // ECB 解密：WebCrypto 只提供带 PKCS#7 去填充的 AES-CBC 解密，无法直接取得单个分组的原始解密结果。
  // 利用 CBC 链接性质，一次解密整段密文即可还原所有分组：
  //   构造密文 [0, C1, C2, …, Cn, B]（IV = 0），CBC 解密得到
  //   D(0) ‖ D(C1) ‖ (D(C2) ⊕ C1) ‖ … ‖ (D(Cn) ⊕ Cn-1) ‖ (D(B) ⊕ Cn)
  // 从第 2 个分组起再与前一密文分组异或，即可消去链接得到 ECB 原始分组明文 D(C1)…D(Cn)。
  // 末尾附加块 B 的唯一作用是让最后一个分组的 PKCS#7 填充合法；用 [Cn, B] 探测，改变 B 的末两字节
  //（平均约 256 次尝试）即可找到这样的 B，与密文长度无关。
  const zeroIv = new Uint8Array(16);
  const lastBlock = data.subarray(data.length - 16, data.length);
  const probe = new Uint8Array(32);
  probe.set(lastBlock, 0);
  let fixBlock: Uint8Array | null = null;
  for (let t = 0; t < 65536; t++) {
    probe[30] = (t >>> 8) & 0xff;
    probe[31] = t & 0xff;
    try {
      await subtle.decrypt({ name: 'AES-CBC', iv: toArrayBuffer(zeroIv) }, cryptoKey, toArrayBuffer(probe));
      fixBlock = probe.slice(16, 32);
      break;
    } catch {
      // 填充不合法，尝试下一个候选字节
    }
  }
  if (!fixBlock) throw new UserError('AES-ECB 解密失败：密钥或密文不正确');
  const full = new Uint8Array(16 + data.length + 16);
  full.set(data, 16);
  full.set(fixBlock, 16 + data.length);
  try {
    const dec = new Uint8Array(await subtle.decrypt({ name: 'AES-CBC', iv: toArrayBuffer(zeroIv) }, cryptoKey, toArrayBuffer(full)));
    const raw = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i++) {
      // 目标分组 i 的 CBC 解密结果位于 dec[16 + i]，与前一个密文分组 full[i] 异或得到 D(Ci)
      raw[i] = dec[16 + i] ^ full[i];
    }
    return pkcs7Unpad(raw, 16);
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw new UserError('AES-ECB 解密失败：密钥或密文不正确，或 PKCS#7 填充无效');
  }
}

/* ------------------------------------------------------------------ */
/* MD5（RFC 1321，纯 JS 实现）                                          */
/* ------------------------------------------------------------------ */

const MD5_K = new Uint32Array([
  0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
  0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
  0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
  0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
  0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
  0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
  0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
  0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
]);

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

function rotl32(x: number, c: number): number {
  return ((x << c) | (x >>> (32 - c))) >>> 0;
}

export function md5(data: Uint8Array): Uint8Array {
  const bitLenLo = (data.length << 3) >>> 0;
  const bitLenHi = Math.floor(data.length / 0x20000000) >>> 0;
  const padLen = ((56 - ((data.length + 1) % 64)) + 64) % 64;
  const buf = new Uint8Array(data.length + 1 + padLen + 8);
  buf.set(data, 0);
  buf[data.length] = 0x80;
  const dv = new DataView(buf.buffer);
  const lenPos = buf.length - 8;
  dv.setUint32(lenPos, bitLenLo, true);
  dv.setUint32(lenPos + 4, bitLenHi, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const M = new Uint32Array(16);

  for (let off = 0; off < buf.length; off += 64) {
    for (let j = 0; j < 16; j++) M[j] = dv.getUint32(off + j * 4, true);
    let A = a0;
    let B = b0;
    let C = c0;
    let D = d0;
    for (let i = 0; i < 64; i++) {
      let F: number;
      let g: number;
      if (i < 16) {
        F = (B & C) | (~B & D);
        g = i;
      } else if (i < 32) {
        F = (D & B) | (~D & C);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        F = B ^ C ^ D;
        g = (3 * i + 5) % 16;
      } else {
        F = C ^ (B | ~D);
        g = (7 * i) % 16;
      }
      const tmp = D;
      D = C;
      C = B;
      const sum = (A + F + MD5_K[i] + M[g]) >>> 0;
      B = (B + rotl32(sum, MD5_S[i])) >>> 0;
      A = tmp;
    }
    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }
  const out = new Uint8Array(16);
  const outDv = new DataView(out.buffer);
  outDv.setUint32(0, a0, true);
  outDv.setUint32(4, b0, true);
  outDv.setUint32(8, c0, true);
  outDv.setUint32(12, d0, true);
  return out;
}

/* ------------------------------------------------------------------ */
/* CRC32 / Adler32                                                     */
/* ------------------------------------------------------------------ */

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC32_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function adler32(data: Uint8Array): number {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  for (let i = 0; i < data.length; i++) {
    a = (a + data[i]) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

/* ------------------------------------------------------------------ */
/* RC4                                                                 */
/* ------------------------------------------------------------------ */

export function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  if (key.length === 0) throw new UserError('RC4 密钥不能为空');
  const S = new Uint8Array(256);
  for (let i = 0; i < 256; i++) S[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + S[i] + key[i % key.length]) & 0xff;
    const tmp = S[i];
    S[i] = S[j];
    S[j] = tmp;
  }
  const out = new Uint8Array(data.length);
  let i = 0;
  j = 0;
  for (let k = 0; k < data.length; k++) {
    i = (i + 1) & 0xff;
    j = (j + S[i]) & 0xff;
    const tmp = S[i];
    S[i] = S[j];
    S[j] = tmp;
    out[k] = data[k] ^ S[(S[i] + S[j]) & 0xff];
  }
  return out;
}

/** 多字节密钥循环 XOR 流密码 */
export function xorStream(data: Uint8Array, key: Uint8Array): Uint8Array {
  if (key.length === 0) throw new UserError('XOR 密钥不能为空');
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data[i] ^ key[i % key.length];
  return out;
}

/** 把 32 位无符号整数格式化为 8 位十六进制 */
export function u32Hex(n: number): string {
  return (n >>> 0).toString(16).padStart(8, '0').toUpperCase();
}

/** 计算 CRC32 的十六进制字符串（用于测试/展示） */
export function crc32Hex(data: Uint8Array): string {
  return u32Hex(crc32(data));
}

export function bytesToU32BE(data: Uint8Array): number {
  return Number(bytesToBigInt(data) & 0xffffffffn);
}

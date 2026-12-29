import { describe, expect, it } from 'vitest';
import { createCipheriv, createDecipheriv, createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import {
  adler32,
  aesDecrypt,
  aesEncrypt,
  computeHash,
  computeHmac,
  crc32,
  derivePbkdf2,
  md5,
  rc4,
  u32Hex,
  xorStream,
} from '../src/lib/crypto';
import { bytesToHex, hexToBytes, utf8Encode } from '../src/lib/bytes';

const h = (s: string) => hexToBytes(s);
const hex = (b: Uint8Array) => bytesToHex(b, false);
const text = (s: string) => utf8Encode(s);

describe('哈希与校验', () => {
  it('MD5 标准测试向量与随机数据对照 Node crypto', () => {
    expect(hex(md5(text('')))).toBe('d41d8cd98f00b204e9800998ecf8427e');
    expect(hex(md5(text('a')))).toBe('0cc175b9c0f1b6a831c399e269772661');
    expect(hex(md5(text('abc')))).toBe('900150983cd24fb0d6963f7d28e17f72');
    expect(hex(md5(text('message digest')))).toBe('f96b697d7cb7938d525a2f31aaf161d0');
    expect(hex(md5(text('abcdefghijklmnopqrstuvwxyz')))).toBe('c3fcd3d76192e4007dfb496cca67e13b');
    expect(hex(md5(text('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789')))).toBe('d174ab98d277d9f5a5611c2c9f419d9f');
    for (const len of [0, 1, 55, 56, 57, 63, 64, 65, 119, 120, 128, 1000]) {
      const data = Uint8Array.from({ length: len }, (_, i) => (i * 73 + 19) & 0xff);
      expect(hex(md5(data))).toBe(createHash('md5').update(data).digest('hex'));
    }
  });

  it('SHA-256 / SHA-1 与 Node crypto 一致', async () => {
    expect(hex(await computeHash('SHA-256', text('abc')))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(hex(await computeHash('SHA-1', text('abc')))).toBe('a9993e364706816aba3e25717850c26c9cd0d89d');
    for (const len of [0, 3, 55, 56, 64, 1000]) {
      const data = Uint8Array.from({ length: len }, (_, i) => (i * 31 + 7) & 0xff);
      expect(hex(await computeHash('SHA-256', data))).toBe(createHash('sha256').update(data).digest('hex'));
      expect(hex(await computeHash('SHA-1', data))).toBe(createHash('sha1').update(data).digest('hex'));
    }
  });

  it('HMAC-SHA-256 / HMAC-SHA-1', async () => {
    const msg = text('The quick brown fox jumps over the lazy dog');
    expect(hex(await computeHmac('SHA-256', text('key'), msg))).toBe('f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8');
    expect(hex(await computeHmac('SHA-1', text('key'), msg))).toBe('de7c9b85b8b78aa6bc8a7a36f70a90701c9db4d9');
    const key = randomBytes(37);
    const data = randomBytes(200);
    expect(hex(await computeHmac('SHA-256', new Uint8Array(key), new Uint8Array(data)))).toBe(createHmac('sha256', key).update(data).digest('hex'));
    expect(hex(await computeHmac('SHA-1', new Uint8Array(key), new Uint8Array(data)))).toBe(createHmac('sha1', key).update(data).digest('hex'));
    await expect(computeHmac('SHA-256', new Uint8Array(0), msg)).rejects.toThrow();
  });

  it('CRC32 / Adler32 标准向量', () => {
    expect(u32Hex(crc32(text('123456789')))).toBe('CBF43926');
    expect(u32Hex(crc32(text('')))).toBe('00000000');
    expect(u32Hex(crc32(text('The quick brown fox jumps over the lazy dog')))).toBe('414FA339');
    expect(u32Hex(adler32(text('Wikipedia')))).toBe('11E60398');
    expect(adler32(text(''))).toBe(1);
  });
});

describe('流密码', () => {
  it('RC4 标准测试向量', () => {
    expect(hex(rc4(text('Key'), text('Plaintext')))).toBe('bbf316e8d940af0ad3');
    expect(hex(rc4(text('Wiki'), text('pedia')))).toBe('1021bf0420');
    expect(hex(rc4(text('Secret'), text('Attack at dawn')))).toBe('45a01f645fc35b383552544b9bf5');
    // 自反性
    const data = randomBytes(333);
    const r = rc4(text('Key'), new Uint8Array(data));
    expect(hex(rc4(text('Key'), r))).toBe(hex(new Uint8Array(data)));
  });

  it('XOR 流密码多字节密钥循环', () => {
    const data = h('0102030405060708');
    const key = text('KEY');
    const enc = xorStream(data, key);
    expect(hex(enc)).toBe('4a475a4f405f4c4d');
    expect(xorStream(enc, key)).toEqual(data);
    expect(() => xorStream(data, new Uint8Array(0))).toThrow();
  });
});

describe('AES（WebCrypto）与 PBKDF2', () => {
  it('AES-256-ECB 已知答案（NIST SP 800-38A）与多分组对照 Node', async () => {
    const key = h('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f');
    const pt = h('00112233445566778899aabbccddeeff');
    const ct = await aesEncrypt(pt, key, 'ECB', new Uint8Array(16));
    // PKCS#7：16 字节明文 → 32 字节密文，第一块等于标准 ECB 向量
    expect(hex(ct.subarray(0, 16))).toBe('8ea2b7ca516745bfeafc49904b496089');
    expect(ct.length).toBe(32);
    expect(await aesDecrypt(ct, key, 'ECB', new Uint8Array(16))).toEqual(pt);

    for (const klen of [16, 24, 32]) {
      const k = randomBytes(klen);
      for (const plen of [0, 1, 15, 16, 17, 64, 100]) {
        const p = randomBytes(plen);
        const cipher = createCipheriv(`aes-${klen * 8}-ecb`, k, null);
        const expected = Buffer.concat([cipher.update(p), cipher.final()]);
        const got = await aesEncrypt(new Uint8Array(p), new Uint8Array(k), 'ECB', new Uint8Array(16));
        expect(Buffer.from(got).toString('hex'), `ECB ${klen * 8} / ${plen}B`).toBe(expected.toString('hex'));
        expect(Buffer.from(await aesDecrypt(got, new Uint8Array(k), 'ECB', new Uint8Array(16))).toString('hex')).toBe(p.toString('hex'));
      }
    }
  });

  it('AES-CBC 与 Node crypto 一致，PKCS#7 填充与错误检测', async () => {
    for (const klen of [16, 24, 32]) {
      const k = randomBytes(klen);
      const iv = randomBytes(16);
      for (const plen of [0, 1, 15, 16, 17, 64, 100]) {
        const p = randomBytes(plen);
        const cipher = createCipheriv(`aes-${klen * 8}-cbc`, k, iv);
        const expected = Buffer.concat([cipher.update(p), cipher.final()]);
        const got = await aesEncrypt(new Uint8Array(p), new Uint8Array(k), 'CBC', new Uint8Array(iv));
        expect(Buffer.from(got).toString('hex')).toBe(expected.toString('hex'));
        const dec = await aesDecrypt(got, new Uint8Array(k), 'CBC', new Uint8Array(iv));
        expect(Buffer.from(dec).toString('hex')).toBe(p.toString('hex'));
      }
    }
    const key = randomBytes(16);
    const iv = randomBytes(16);
    const ct = await aesEncrypt(text('hello'), new Uint8Array(key), 'CBC', new Uint8Array(iv));
    await expect(aesDecrypt(ct, new Uint8Array(key), 'CBC', new Uint8Array(randomBytes(16)))).rejects.toThrow(/解密失败/);
    await expect(aesEncrypt(text('x'), new Uint8Array(15), 'CBC', new Uint8Array(iv))).rejects.toThrow(/密钥长度/);
    await expect(aesEncrypt(text('x'), new Uint8Array(key), 'CBC', new Uint8Array(12))).rejects.toThrow(/IV/);
    // 篡改最后一个字节（CBC 填充损坏）
    const bad = ct.slice();
    bad[bad.length - 1] ^= 1;
    await expect(aesDecrypt(bad, new Uint8Array(key), 'CBC', new Uint8Array(iv))).rejects.toThrow(/解密失败/);
    // ECB 密文长度非法
    await expect(aesDecrypt(h('0011'), new Uint8Array(key), 'ECB', new Uint8Array(16))).rejects.toThrow(/16 字节/);
  });

  it('PBKDF2-HMAC-SHA256 标准向量', async () => {
    const dk = await derivePbkdf2(text('password'), text('salt'), 1, 'SHA-256', 32);
    expect(hex(dk)).toBe('120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b');
    const dk2 = await derivePbkdf2(text('password'), text('salt'), 2, 'SHA-256', 32);
    expect(hex(dk2)).toBe('ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43');
    const dk3 = await derivePbkdf2(text('password'), text('salt'), 4096, 'SHA-256', 32);
    expect(hex(dk3)).toBe('c5e478d59288c841aa530db6845c4c8d962893a001ce4e11a4963873aa98134a');
    const salt = randomBytes(16);
    const got = await derivePbkdf2(text('pw'), new Uint8Array(salt), 5000, 'SHA-256', 48);
    expect(hex(got)).toBe(pbkdf2Sync('pw', salt, 5000, 48, 'sha256').toString('hex'));
    const got1 = await derivePbkdf2(text('pw'), new Uint8Array(salt), 1000, 'SHA-1', 20);
    expect(hex(got1)).toBe(pbkdf2Sync('pw', salt, 1000, 20, 'sha1').toString('hex'));
  });
});

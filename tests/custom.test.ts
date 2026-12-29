import { describe, expect, it } from 'vitest';
import {
  AES_SBOX,
  AES_SBOX_HEX_STRING,
  applySbox,
  invertSbox,
  parseDelta,
  parseSboxSpec,
  teaBlock,
  teaFamilyTransform,
  validateSbox,
  xteaBlock,
} from '../src/lib/customCrypto';
import {
  bytesToDisplayText,
  chiSquareUniform,
  DEFAULT_READABILITY_WEIGHTS,
  printableRatio,
  readabilityScore,
  shannonEntropy,
  wordFeatureScore,
} from '../src/lib/scoring';
import { bytesToHex, utf8Encode } from '../src/lib/bytes';
import { bytesValue, numberValue, stringValue } from '../src/lib/values';
import { hx, hex, runDirect } from './new-helpers';

const text = (s: string) => utf8Encode(s);
const outBytes = (v: any): Uint8Array => {
  if (!v || v.kind !== 'bytes') throw new Error('expected bytes, got ' + JSON.stringify(v?.kind));
  return v.bytes;
};

describe('S 盒核心与节点', () => {
  it('解析 Hex 字符串与数组形式，并给出明确的中文错误', () => {
    const fromHex = parseSboxSpec(AES_SBOX_HEX_STRING);
    expect(fromHex).toEqual(AES_SBOX);
    expect(parseSboxSpec('0x' + AES_SBOX_HEX_STRING.toLowerCase())).toEqual(AES_SBOX);
    const arr = Array.from(AES_SBOX);
    expect(parseSboxSpec(JSON.stringify(arr))).toEqual(AES_SBOX);
    // 按行 / 按 32 位分组的连续 Hex 字符串同样支持（YAML 块标量常用写法）
    expect(parseSboxSpec(AES_SBOX_HEX_STRING.match(/.{1,32}/g)!.join('\n'))).toEqual(AES_SBOX);
    expect(() => parseSboxSpec(AES_SBOX_HEX_STRING.slice(0, 510).match(/.{1,32}/g)!.join('\n'))).toThrow(/长度必须为 256 字节/);
    expect(() => parseSboxSpec('[0x63, 0x7c, 0x77]')).toThrow(/长度必须为 256 字节，当前为 3/);
    expect(() => parseSboxSpec('[' + arr.slice(1).join(', ') + ']')).toThrow(/长度必须为 256 字节，当前为 255/);
    expect(() => parseSboxSpec(AES_SBOX_HEX_STRING.slice(0, 510))).toThrow(/长度必须为 256 字节/);
    expect(() => parseSboxSpec('zz')).toThrow(/格式错误/);
    expect(() => parseSboxSpec('')).toThrow(/不能为空/);
    expect(() => parseSboxSpec(JSON.stringify([...arr.slice(0, 255), 300]))).toThrow(/超出范围/);
    expect(() => parseSboxSpec(JSON.stringify([...arr.slice(0, 255), 'x']))).toThrow(/不是合法整数/);
  });

  it('校验双射并自动生成逆 S 盒', () => {
    validateSbox(AES_SBOX);
    const inv = invertSbox(AES_SBOX);
    for (let i = 0; i < 256; i++) {
      expect(inv[AES_SBOX[i]]).toBe(i);
      expect(AES_SBOX[inv[i]]).toBe(i);
    }
    expect(inv[0x63]).toBe(0x00);
    expect(inv[0x00]).toBe(0x52);
    expect(() => validateSbox(new Uint8Array(256))).toThrow(/双射.*重复值.*缺失值/);
    const dup = AES_SBOX.slice();
    dup[1] = dup[0];
    expect(() => invertSbox(dup)).toThrow(/重复值 0x63/);
    expect(() => validateSbox(new Uint8Array(10))).toThrow(/长度必须为 256 字节，当前为 10 字节/);
  });

  it('自定义 S 盒节点：正向 / 逆向 / 多轮 / S 盒输入端口覆盖', async () => {
    const fwd = await runDirect('sbox', {}, { data: bytesValue(hx('00010203')) });
    expect(hex(outBytes(fwd.out.out))).toBe('637C777B');
    expect(hex(outBytes(fwd.out.inverse)).slice(0, 4)).toBe('5209');
    expect(fwd.logs.join('\n')).toContain('双射有效');
    const inv = await runDirect('sbox', { direction: 'inverse' }, { data: bytesValue(hx('637C777B')) });
    expect(hex(outBytes(inv.out.out))).toBe('00010203');
    // 两轮 S 盒 = S[S[x]]
    const twice = await runDirect('sbox', { rounds: 2 }, { data: bytesValue(hx('00')) });
    expect(hex(outBytes(twice.out.out))).toBe(hex(applySbox(applySbox(new Uint8Array([0]), AES_SBOX), AES_SBOX)));
    expect(twice.logs.filter((l) => l.includes('轮替换结果')).length).toBe(2);
    // 身份 S 盒 + 逆 S 盒端口覆盖
    const identity = Uint8Array.from({ length: 256 }, (_, i) => i);
    const r = await runDirect('sbox', { rounds: 1 }, { data: bytesValue(hx('A1B2')), sbox: bytesValue(identity) });
    expect(hex(outBytes(r.out.out))).toBe('A1B2');
    expect(outBytes(r.out.inverse)).toEqual(identity);
    // 错误提示
    await expect(runDirect('sbox', { sboxInput: AES_SBOX_HEX_STRING.slice(0, 510) }, { data: bytesValue(hx('00')) })).rejects.toThrow(/长度必须为 256 字节/);
    await expect(runDirect('sbox', {}, { data: bytesValue(hx('00')), sbox: bytesValue(new Uint8Array(100)) })).rejects.toThrow(/长度必须为 256 字节，当前为 100 字节/);
    await expect(runDirect('sbox', { rounds: 0 }, { data: bytesValue(hx('00')) })).rejects.toThrow(/正整数/);
  });
});

describe('TEA / XTEA / XXTEA 纯 JS 实现', () => {
  const zeroKey = new Uint8Array(16);
  it('TEA 与 XTEA 已知测试向量（密钥与明文全 0，32 轮，默认 Delta）', () => {
    const [t0, t1] = teaBlock(0, 0, zeroKey, 32, 0x9e3779b9, true);
    const tBytes = new Uint8Array(8);
    tBytes[0] = t0 >>> 24;
    tBytes[1] = (t0 >>> 16) & 0xff;
    tBytes[2] = (t0 >>> 8) & 0xff;
    tBytes[3] = t0 & 0xff;
    tBytes[4] = t1 >>> 24;
    tBytes[5] = (t1 >>> 16) & 0xff;
    tBytes[6] = (t1 >>> 8) & 0xff;
    tBytes[7] = t1 & 0xff;
    expect(hex(tBytes)).toBe('41EA3A0A94BAA940');
    expect(hexa(teaBlock(t0, t1, zeroKey, 32, 0x9e3779b9, false))).toBe('0000000000000000');

    const [x0, x1] = xteaBlock(0, 0, zeroKey, 32, 0x9e3779b9, true);
    expect(hexa([x0, x1])).toBe('DEE9D4D8F7131ED9');
    expect(hexa(xteaBlock(x0, x1, zeroKey, 32, 0x9e3779b9, false))).toBe('0000000000000000');
  });
  function hexa(pair: [number, number]): string {
    return [pair[0], pair[1]].map((v) => (v >>> 0).toString(16).padStart(8, '0')).join('').toUpperCase();
  }

  it('三种模式在任意长度明文下往返一致（PKCS#7 填充）', () => {
    const key = hx('000102030405060708090A0B0C0D0E0F');
    for (const mode of ['TEA', 'XTEA', 'XXTEA'] as const) {
      for (const len of [0, 1, 7, 8, 9, 15, 16, 17, 31, 64, 100]) {
        const plain = Uint8Array.from({ length: len }, (_, i) => (i * 37 + 11) & 0xff);
        const enc = teaFamilyTransform(plain, { mode, encrypt: true, key, rounds: 16, delta: 0x9e3779b9, padding: true });
        expect(enc.length % 8, `${mode} len ${len}`).toBe(0);
        const dec = teaFamilyTransform(enc, { mode, encrypt: false, key, rounds: 16, delta: 0x9e3779b9, padding: true });
        expect(hex(dec), `${mode} roundtrip len ${len}`).toBe(hex(plain));
      }
    }
  });

  it('关闭填充时校验长度；错误密钥 / 轮数 / 填充给出中文错误', () => {
    const key = hx('000102030405060708090A0B0C0D0E0F');
    const plain = hx('00112233445566778899AABBCCDDEEFF');
    for (const mode of ['TEA', 'XTEA', 'XXTEA'] as const) {
      const enc = teaFamilyTransform(plain, { mode, encrypt: true, key, rounds: 12, delta: 0x9e3779b9, padding: false });
      expect(enc.length).toBe(16);
      expect(hex(teaFamilyTransform(enc, { mode, encrypt: false, key, rounds: 12, delta: 0x9e3779b9, padding: false }))).toBe(hex(plain));
      expect(hex(teaFamilyTransform(plain, { mode, encrypt: true, key, rounds: 12, delta: 0x9e3779b9, padding: false }))).not.toBe(hex(plain));
      expect(() => teaFamilyTransform(hx('0011'), { mode, encrypt: true, key, rounds: 12, delta: 0x9e3779b9, padding: false })).toThrow(/8 字节的整数倍/);
    }
    expect(() => teaFamilyTransform(hx('0000'), { mode: 'TEA', encrypt: true, key, rounds: 4, delta: 0x9e3779b9, padding: false })).toThrow(/8 字节/);
    const enc = teaFamilyTransform(plain, { mode: 'TEA', encrypt: true, key, rounds: 8, delta: 0x9e3779b9, padding: true });
    const wrongKey = key.slice();
    wrongKey[0] ^= 1;
    expect(() => teaFamilyTransform(enc, { mode: 'TEA', encrypt: false, key: wrongKey, rounds: 8, delta: 0x9e3779b9, padding: true })).toThrow(/解密失败/);
    expect(() => teaFamilyTransform(enc, { mode: 'TEA', encrypt: false, key: new Uint8Array(15), rounds: 8, delta: 0x9e3779b9, padding: true })).toThrow(/16 字节/);
    expect(() => teaFamilyTransform(enc, { mode: 'TEA', encrypt: false, key, rounds: 0, delta: 0x9e3779b9, padding: true })).toThrow(/正整数/);
    expect(() => teaFamilyTransform(enc, { mode: 'TEA', encrypt: false, key, rounds: 8, delta: -1, padding: true })).toThrow(/Delta/);
    expect(() => teaFamilyTransform(enc, { mode: 'TEA', encrypt: false, key, rounds: 7, delta: 0x9e3779b9, padding: true })).toThrow(/解密失败/);
    expect(parseDelta('-1')).toBe(0xffffffff);
    expect(parseDelta('0x9E3779B9')).toBe(0x9e3779b9);
  });

  it('自定义 TEA 家族节点：加解密、逐轮日志、XXTEA 与参数校验', async () => {
    const key = '000102030405060708090A0B0C0D0E0F';
    const plain = bytesValue(text('Hello TEA family! 你好'));
    for (const mode of ['TEA', 'XTEA', 'XXTEA']) {
      const enc = await runDirect('tea-family', { mode, direction: 'encrypt', keyEncoding: 'hex', key, rounds: 16, delta: '0x9E3779B9', padding: true, logRounds: true }, { data: plain });
      expect(enc.logs.join('\n')).toContain('第 1/16 轮');
      expect(enc.logs.join('\n')).toContain('第 16/16 轮');
      const dec = await runDirect('tea-family', { mode, direction: 'decrypt', keyEncoding: 'hex', key, rounds: 16, delta: '0x9E3779B9', padding: true, logRounds: false }, { data: enc.out.out! });
      expect(hex(outBytes(dec.out.out))).toBe(hex(text('Hello TEA family! 你好')));
      expect(dec.logs.join('\n')).not.toContain('第 1/16 轮');
    }
    // 文本密钥（16 字节）与自定义 Delta、无填充
    const encTextKey = await runDirect('tea-family', { mode: 'XTEA', direction: 'encrypt', keyEncoding: 'text', key: '0123456789abcdef', rounds: 8, delta: '0x12345678', padding: false }, { data: bytesValue(hx('0011223344556677')) });
    expect(outBytes(encTextKey.out.out).length).toBe(8);
    const decTextKey = await runDirect('tea-family', { mode: 'XTEA', direction: 'decrypt', keyEncoding: 'text', key: '0123456789abcdef', rounds: 8, delta: '0x12345678', padding: false }, { data: encTextKey.out.out! });
    expect(hex(outBytes(decTextKey.out.out))).toBe('0011223344556677');
    await expect(runDirect('tea-family', { key: '0011' }, { data: plain })).rejects.toThrow(/128 位（16 字节）/);
    await expect(runDirect('tea-family', { rounds: 32, key, padding: false }, { data: bytesValue(hx('0011')) })).rejects.toThrow(/8 字节的整数倍/);
  });
});

describe('通用轮函数节点', () => {
  it('规则组合（加 + 循环移位 + XOR + S 盒）结果可预测', async () => {
    // 单字节：add 1 → 0x01；rol 4 → 0x10（8 位容器循环左移 4）
    const r1 = await runDirect('round-fn', { rule: 'add 1\nrol 4', rounds: 1, key: '00', keyEncoding: 'hex' }, { data: bytesValue(hx('00')) });
    expect(hex(outBytes(r1.out.out))).toBe('10');
    // 两轮 add 1 + add round：第 0 轮 00+1+0=01；第 1 轮 01+1+1=03（验证 round 为 0 起的当前轮序号）
    const r2 = await runDirect('round-fn', { rule: 'add 1\nadd round', rounds: 2, key: '00', keyEncoding: 'hex' }, { data: bytesValue(hx('00')) });
    expect(hex(outBytes(r2.out.out))).toBe('03');
    // xor key（循环） + sbox(AES)
    const r3 = await runDirect('round-fn', { rule: 'xor key; sbox', rounds: 1, keyEncoding: 'hex', key: 'FF00', sbox: 'aes' }, { data: bytesValue(hx('0000')) });
    expect(hex(outBytes(r3.out.out))).toBe(hex(applySbox(hx('FF00'), AES_SBOX)));
    // inv_sbox 还原
    const r4 = await runDirect('round-fn', { rule: 'xor key\nsbox\ninv_sbox', rounds: 1, keyEncoding: 'hex', key: 'FF00', sbox: 'aes' }, { data: bytesValue(hx('0000')) });
    expect(hex(outBytes(r4.out.out))).toBe('FF00');
    // 移位、取反、字节序、位反转
    const r5 = await runDirect('round-fn', { rule: 'not\nswap\nbitrev', rounds: 1, key: '00', keyEncoding: 'hex' }, { data: bytesValue(hx('1200')) });
    // 12 00 → not: ED FF → swap: FF ED → 整体位反转: ED 的位逆序为 B7、FF 的位逆序为 FF，再逆序字节 → B7 FF
    expect(hex(outBytes(r5.out.out))).toBe('B7FF');
    // 逐轮日志
    const r6 = await runDirect('round-fn', { rule: 'xor 1', rounds: 3, logRounds: true, key: '00', keyEncoding: 'hex' }, { data: bytesValue(hx('AA')) });
    expect(hex(outBytes(r6.out.out))).toBe('AB');
    expect(r6.logs.filter((l) => l.includes('轮 →')).length).toBe(3);
    // 密钥输入端口覆盖
    const r7 = await runDirect('round-fn', { rule: 'xor key', rounds: 1, key: '00', keyEncoding: 'hex' }, { data: bytesValue(hx('AAAA')), key: bytesValue(hx('0F')) });
    expect(hex(outBytes(r7.out.out))).toBe('A5A5');
  });

  it('非法规则、空规则与非法 S 盒给出明确中文错误', async () => {
    await expect(runDirect('round-fn', { rule: 'foobar 1' }, { data: bytesValue(hx('00')) })).rejects.toThrow(/第 1 行：未知操作/);
    await expect(runDirect('round-fn', { rule: '# 只有注释\n// 仍为空' }, { data: bytesValue(hx('00')) })).rejects.toThrow(/规则为空/);
    await expect(runDirect('round-fn', { rule: 'rol x' }, { data: bytesValue(hx('00')) })).rejects.toThrow(/非负整数位数/);
    await expect(runDirect('round-fn', { rule: 'xor' }, { data: bytesValue(hx('00')) })).rejects.toThrow(/需要一个操作数/);
    await expect(runDirect('round-fn', { rule: 'sbox', sbox: '1234' }, { data: bytesValue(hx('00')) })).rejects.toThrow(/256 字节/);
    await expect(runDirect('round-fn', { rule: 'xor key', keyEncoding: 'hex', key: '' }, { data: bytesValue(hx('00')) })).rejects.toThrow(/密钥为空/);
  });
});

describe('统一可读性评分与统计工具', () => {
  it('熵、卡方、可打印比例与常见单词特征', () => {
    expect(shannonEntropy(new Uint8Array(0))).toBe(0);
    expect(shannonEntropy(hx('00FF'))).toBe(1);
    expect(shannonEntropy(Uint8Array.from({ length: 256 }, (_, i) => i))).toBe(8);
    expect(chiSquareUniform(new Uint8Array(0))).toBe(0);
    expect(chiSquareUniform(hx('00FF'))).toBeCloseTo(254, 6);
    expect(printableRatio(text('Hello, World!'))).toBe(1);
    expect(printableRatio(hx('00FF41'))).toBeCloseTo(1 / 3, 5);
    expect(bytesToDisplayText(hx('414200FF430A'), 80)).toBe('AB··C↵');
    expect(wordFeatureScore(text('flag{this_is_the_secret}')).score).toBeGreaterThan(0.5);
    expect(wordFeatureScore(hx('00112233445566778899AABBCCDDEEFF')).score).toBe(0);
    const good = readabilityScore(text('The quick brown fox jumps over the lazy dog. flag{known_plaintext}'));
    const random = readabilityScore(Uint8Array.from({ length: 64 }, (_, i) => (i * 73 + 29) & 0xff));
    expect(good.score).toBeGreaterThan(60);
    expect(good.score).toBeGreaterThan(random.score + 30);
    expect(good.printableRatio).toBe(1);
    expect(good.wordHits.length).toBeGreaterThan(0);
    expect(readabilityScore(new Uint8Array(0)).score).toBe(0);
    // 权重：只看可打印比例时，可打印文本得 100
    const pOnly = readabilityScore(text('abc'), { printable: 1, entropy: 0, words: 0 });
    expect(pOnly.score).toBe(100);
    expect(pOnly.score).toBeGreaterThan(readabilityScore(text('abc'), { printable: 0, entropy: 1, words: 0 }).score);
    expect(DEFAULT_READABILITY_WEIGHTS.printable).toBeGreaterThan(0);
  });
});

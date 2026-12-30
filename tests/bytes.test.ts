import { describe, expect, it } from 'vitest';
import {
  base64ToBytes,
  bigIntToBytes,
  bytesToBase64,
  bytesToBigInt,
  bytesToSignedBigInt,
  bytesToHex,
  hexToBytes,
  parseBigIntFlexible,
  parseInBase,
  signedBigIntToBytes,
  utf16Decode,
  utf16Encode,
  utf8Decode,
  utf8Encode,
} from '../src/lib/bytes';
import { gbkDecode, gbkEncode } from '../src/lib/gbk';

describe('Hex / Base64 / 文本编码', () => {
  it('Hex 解析支持常见分隔符与 0x 前缀', () => {
    expect(bytesToHex(hexToBytes('DE AD 0xBE_EF'))).toBe('DEADBEEF');
    expect(bytesToHex(hexToBytes('de:ad,be-ef'))).toBe('DEADBEEF');
    expect(bytesToHex(hexToBytes('F', { padOdd: true }))).toBe('0F');
    expect(() => hexToBytes('F')).toThrow(/偶数/);
    expect(() => hexToBytes('ZZ')).toThrow(/非法字符/);
    expect(bytesToHex(hexToBytes(''))).toBe('');
    expect(bytesToHex(hexToBytes('ab', { padOdd: true }), false, ':')).toBe('ab');
  });

  it('Base64 与标准实现一致，支持 URL 安全与无填充', () => {
    const data = utf8Encode('hello 世界!');
    const expected = Buffer.from(data).toString('base64');
    expect(bytesToBase64(data)).toBe(expected);
    expect(utf8Decode(base64ToBytes(expected))).toBe('hello 世界!');
    expect(bytesToBase64(utf8Encode('foobar'))).toBe('Zm9vYmFy');
    expect(utf8Decode(base64ToBytes('Zm9vYmFy'))).toBe('foobar');
    expect(bytesToBase64(new Uint8Array([0xfb, 0xff]), true, false)).toBe('-_8');
    expect(Array.from(base64ToBytes('-_8'))).toEqual([0xfb, 0xff]);
    expect(bytesToBase64(new Uint8Array([0xfb, 0xff]), true, true)).toBe('-_8=');
    expect(bytesToBase64(new Uint8Array([0xfb, 0xff]), false, true)).toBe('+/8=');
    expect(() => base64ToBytes('a')).toThrow(/长度非法/);
    expect(() => base64ToBytes('ab$d')).toThrow(/非法字符/);
    // 随机往返
    for (let len = 0; len < 64; len++) {
      const arr = Uint8Array.from({ length: len }, (_, i) => (i * 37 + 11) & 0xff);
      expect(base64ToBytes(bytesToBase64(arr))).toEqual(arr);
      expect(base64ToBytes(bytesToBase64(arr, true, false))).toEqual(arr);
    }
  });

  it('UTF-8 / UTF-16LE / UTF-16BE 编解码', () => {
    const s = 'A中😀';
    expect(utf8Decode(utf8Encode(s))).toBe(s);
    expect(bytesToHex(utf8Encode('中'))).toBe('E4B8AD');
    const le = utf16Encode('hi中', 'little');
    expect(bytesToHex(le)).toBe('680069002D4E');
    expect(utf16Decode(le, 'little')).toBe('hi中');
    const be = utf16Encode('hi中', 'big');
    expect(bytesToHex(be)).toBe('006800694E2D');
    expect(utf16Decode(be, 'big')).toBe('hi中');
    const withBom = utf16Encode('A中', 'little', true);
    expect(bytesToHex(withBom.subarray(0, 2))).toBe('FFFE');
    expect(utf16Decode(withBom, 'big', true)).toBe('A中'); // BOM 自动纠正字节序
    expect(() => utf16Decode(utf8Encode('😀').subarray(0, 3), 'little')).toThrow(/偶数/);
    expect(() => utf16Decode(new Uint8Array([0x00]), 'little')).toThrow(/偶数/);
  });

  it('GBK 编解码（内置映射表）', async () => {
    const gbk = await gbkEncode('你好，世界！ABC');
    expect(bytesToHex(gbk)).toBe('C4E3BAC3A3ACCAC0BDE7A3A1414243');
    expect(await gbkDecode(gbk)).toBe('你好，世界！ABC');
    expect(await gbkEncode('€')).toEqual(new Uint8Array([0x80]));
    expect(await gbkDecode(new Uint8Array([0x80]))).toBe('€');
    await expect(gbkEncode('😀')).rejects.toThrow(/GBK 无法编码/);
    await expect(gbkDecode(new Uint8Array([0x81]))).rejects.toThrow(/GBK 解码失败/);
    await expect(gbkDecode(new Uint8Array([0x81, 0x20]))).rejects.toThrow(/后继字节/);
  });
});

describe('任意精度整数 <-> 字节 / 进制', () => {
  it('大端 / 小端无符号与有符号转换', () => {
    expect(bytesToBigInt(hexToBytes('0100'))).toBe(256n);
    expect(bytesToBigInt(hexToBytes('0001'), 'little')).toBe(256n);
    expect(bytesToSignedBigInt(hexToBytes('FF'))).toBe(-1n);
    expect(bytesToSignedBigInt(hexToBytes('80'))).toBe(-128n);
    expect(bytesToSignedBigInt(hexToBytes('7F'))).toBe(127n);
    expect(bytesToSignedBigInt(hexToBytes('FFFF'))).toBe(-1n);
    expect(bytesToHex(bigIntToBytes(0x1234n, 4))).toBe('00001234');
    expect(bytesToHex(bigIntToBytes(0x1234n))).toBe('1234');
    expect(bytesToHex(bigIntToBytes(0n))).toBe('00');
    expect(bytesToHex(bigIntToBytes(0x1234n, 4, 'little'))).toBe('34120000');
    expect(bytesToHex(signedBigIntToBytes(-1n, 4))).toBe('FFFFFFFF');
    expect(bytesToHex(signedBigIntToBytes(-2n, 5))).toBe('FFFFFFFFFE');
    expect(() => bigIntToBytes(-1n)).toThrow();
    // 远超 64 位
    const huge = (1n << 128n) + 12345n;
    expect(bytesToBigInt(bigIntToBytes(huge))).toBe(huge);
    expect(bytesToHex(bigIntToBytes(huge, 20))).toBe('0000000100000000000000000000000000003039');
  });

  it('灵活整数解析与指定进制解析', () => {
    expect(parseBigIntFlexible('0x10')).toBe(16n);
    expect(parseBigIntFlexible('-0x10')).toBe(-16n);
    expect(parseBigIntFlexible('0b1010')).toBe(10n);
    expect(parseBigIntFlexible('0o17')).toBe(15n);
    expect(parseBigIntFlexible('1_000_000')).toBe(1000000n);
    expect(parseBigIntFlexible('+42')).toBe(42n);
    expect(parseBigIntFlexible(3.0)).toBe(3n);
    expect(() => parseBigIntFlexible('12.5')).toThrow();
    expect(() => parseBigIntFlexible('0xZZ')).toThrow();
    expect(parseInBase('ff', 16)).toBe(255n);
    expect(parseInBase('0xFF', 16)).toBe(255n);
    expect(parseInBase('0b1010', 2)).toBe(10n);
    expect(parseInBase('777', 8)).toBe(511n);
    expect(parseInBase('-123456789012345678901234567890', 10)).toBe(-123456789012345678901234567890n);
    expect(() => parseInBase('12', 2)).toThrow(/2 进制/);
  });
});

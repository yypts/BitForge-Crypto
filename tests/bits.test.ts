import { describe, expect, it } from 'vitest';
import {
  applyBitMask,
  bitShiftArithmeticRight,
  bitShiftLeft,
  bitShiftLogicalRight,
  bitStats,
  bitwiseBinary,
  bitwiseNot,
  concatBitSegments,
  diffBytes,
  extractBits,
  findSetBits,
  multiExtractBits,
  reverseBits,
  rotateLeft,
  rotateRight,
  setBitField,
  swapEndian,
} from '../src/lib/bits';
import { bytesToHex, hexToBytes } from '../src/lib/bytes';

const h = (s: string) => hexToBytes(s, { padOdd: true });
const out = (b: Uint8Array) => bytesToHex(b, true, ' ');
const roundtrip = (r: { bytes: Uint8Array }) => out(r.bytes);

describe('位运算核心（任意长度字节数组）', () => {
  it('左移 << 保持长度并丢弃溢出的高位', () => {
    expect(out(bitShiftLeft(h('1234'), 4).bytes)).toBe('23 40');
    expect(out(bitShiftLeft(h('1234'), 0).bytes)).toBe('12 34');
    expect(out(bitShiftLeft(h('1234'), 16).bytes)).toBe('00 00');
    expect(out(bitShiftLeft(h('1234'), 100).bytes)).toBe('00 00');
    // 跨字节、大整数（> 64 位）
    expect(out(bitShiftLeft(h('00 00 00 00 00 00 00 00 00 01'), 1).bytes)).toBe('00 00 00 00 00 00 00 00 00 02');
    expect(out(bitShiftLeft(h('80 00 00 00 00 00 00 00 00 00'), 1).bytes)).toBe('00 00 00 00 00 00 00 00 00 00');
    expect(() => bitShiftLeft(h('12'), -1)).toThrow();
  });

  it('逻辑右移 >>> 高位补 0', () => {
    expect(out(bitShiftLogicalRight(h('1234'), 4).bytes)).toBe('01 23');
    expect(out(bitShiftLogicalRight(h('8000'), 4).bytes)).toBe('08 00');
    expect(out(bitShiftLogicalRight(h('FF00'), 8).bytes)).toBe('00 FF');
    expect(out(bitShiftLogicalRight(h('1234'), 32).bytes)).toBe('00 00');
    // 10 字节（80 位）测试
    expect(out(bitShiftLogicalRight(h('01 00 00 00 00 00 00 00 00 00'), 64).bytes)).toBe('00 00 00 00 00 00 00 00 01 00');
  });

  it('算术右移 >> 按二补码符号位扩展', () => {
    expect(out(bitShiftArithmeticRight(h('8000'), 1).bytes)).toBe('C0 00');
    expect(out(bitShiftArithmeticRight(h('8000'), 4).bytes)).toBe('F8 00');
    expect(out(bitShiftArithmeticRight(h('7FFF'), 4).bytes)).toBe('07 FF');
    expect(out(bitShiftArithmeticRight(h('FF00'), 8).bytes)).toBe('FF FF');
    expect(out(bitShiftArithmeticRight(h('8000'), 32).bytes)).toBe('FF FF');
    expect(out(bitShiftArithmeticRight(h('7FFF'), 32).bytes)).toBe('00 00');
    // 9 字节（72 位）负数：符号位为 1
    expect(out(bitShiftArithmeticRight(h('80 00 00 00 00 00 00 00 00'), 4).bytes)).toBe('F8 00 00 00 00 00 00 00 00');
    expect(out(bitShiftArithmeticRight(h('7F FF FF FF FF FF FF FF FF'), 4).bytes)).toBe('07 FF FF FF FF FF FF FF FF');
  });

  it('循环左移 ROL / 循环右移 ROR 在总位宽内回卷', () => {
    expect(out(rotateLeft(h('12 34'), 4).bytes)).toBe('23 41');
    expect(out(rotateRight(h('12 34'), 4).bytes)).toBe('41 23');
    expect(out(rotateLeft(h('80000001'), 1).bytes)).toBe('00 00 00 03');
    expect(out(rotateRight(h('80000001'), 1).bytes)).toBe('C0 00 00 00');
    // 32 位容器中 ROL 33 == ROL 1
    expect(out(rotateLeft(h('80000001'), 33).bytes)).toBe(out(rotateLeft(h('80000001'), 1).bytes));
    // 80 位容器
    const v = h('80 00 00 00 00 00 00 00 00 01');
    expect(out(rotateLeft(v, 1).bytes)).toBe('00 00 00 00 00 00 00 00 00 03');
    expect(out(rotateRight(v, 1).bytes)).toBe('C0 00 00 00 00 00 00 00 00 00');
    expect(out(rotateLeft(h('1234'), 16).bytes)).toBe('12 34');
    expect(out(rotateLeft(h('1234'), 0).bytes)).toBe('12 34');
  });

  it('AND / OR / XOR / NOT 支持任意长度并右对齐补 0', () => {
    expect(out(bitwiseBinary(h('0F'), h('12 34'), 'and').bytes)).toBe('00 04');
    expect(out(bitwiseBinary(h('0F'), h('12 34'), 'or').bytes)).toBe('12 3F');
    expect(out(bitwiseBinary(h('0F'), h('12 34'), 'xor').bytes)).toBe('12 3B');
    expect(out(bitwiseBinary(h('12 34'), h('12 34'), 'xor').bytes)).toBe('00 00');
    expect(out(bitwiseNot(h('0F')).bytes)).toBe('F0');
    expect(out(bitwiseNot(h('00 00 00')).bytes)).toBe('FF FF FF');
    const andRes = bitwiseBinary(h('0F'), h('12 34'), 'and');
    expect(bytesToHex(andRes.meta?.highlightMask!)).toBe('1234');
  });

  it('位提取与多段提取', () => {
    expect(out(extractBits(h('1234'), 4, 8).bytes)).toBe('23');
    expect(out(extractBits(h('1234'), 12, 8).bytes)).toBe('01');
    expect(out(extractBits(h('1234'), 1, 4).bytes)).toBe('0A');
    expect(out(extractBits(h('1234'), 0, 12).bytes)).toBe('02 34');
    expect(out(extractBits(h('1234'), 0, 16).bytes)).toBe('12 34');
    // 超出部分补 0
    expect(out(extractBits(h('FF'), 7, 3).bytes)).toBe('01');
    expect(out(extractBits(h('FF'), 20, 4).bytes)).toBe('00');
    expect(() => extractBits(h('FF'), -1, 4)).toThrow();
    expect(() => extractBits(h('FF'), 0, 0)).toThrow();

    expect(out(multiExtractBits(h('12 34 56'), [{ start: 0, length: 4 }, { start: 8, length: 4 }, { start: 16, length: 8 }]).bytes)).toBe('64 12');
    const r = multiExtractBits(h('12 34 56'), [{ start: 0, length: 4 }, { start: 8, length: 4 }, { start: 16, length: 4 }]);
    // 12 位结果按说明右侧补 4 个 0 至字节对齐：0x642 << 4 = 0x6420
    expect(out(r.bytes)).toBe('64 20');
    expect(bytesToHex(r.meta?.highlightMask!)).toBe('FFF0');
    // 起始位不在字节边界 + 超出位宽
    // 5 位 0b00110 右侧补 3 个 0 至字节对齐 → 0b00110000 = 0x30
    expect(out(multiExtractBits(h('1234'), [{ start: 3, length: 5 }]).bytes)).toBe('30');
  });

  it('位拼接（指定位宽 / 自动位宽 / 截断与补零）', () => {
    expect(() => concatBitSegments([h('0A')], [])).toThrow();
    expect(out(concatBitSegments([h('0A'), h('0B')], [4, 4]).bytes)).toBe('AB');
    expect(out(concatBitSegments([h('0A'), h('0B')], []).bytes)).toBe('0A 0B');
    expect(out(concatBitSegments([h('0A'), h('FF')], [4, 4]).bytes)).toBe('AF');
    // 宽度大于输入 → 左侧补 0：0x0A 宽 12 位 = 0x00A，接 4 位 0xB → 0x00AB
    expect(out(concatBitSegments([h('0A'), h('0B')], [12, 4]).bytes)).toBe('00 AB');
    // 3 段：4 + 8 + 4 位 → 0xA|0xBC|0xD = 0xABCD
    expect(out(concatBitSegments([h('0A'), h('BC'), h('0D')], [4, 8, 4]).bytes)).toBe('AB CD');
    // 总位数非 8 的倍数：高对齐填充
    expect(out(concatBitSegments([h('05'), h('03')], [3, 3]).bytes)).toBe('2B');
  });

  it('位反转、字节序转换、位掩码、位域设置/清除', () => {
    expect(out(reverseBits(h('12')).bytes)).toBe('48');
    expect(out(reverseBits(h('12 34')).bytes)).toBe('2C 48');
    expect(out(reverseBits(h('01 00')).bytes)).toBe('00 80');
    expect(out(reverseBits(h('FF 00')).bytes)).toBe('00 FF');
    expect(out(swapEndian(h('12 34 56 78')).bytes)).toBe('78 56 34 12');

    expect(out(applyBitMask(h('AB'), h('0F'), 'and').bytes)).toBe('0B');
    expect(out(applyBitMask(h('AB'), h('0F'), 'or').bytes)).toBe('AF');
    expect(out(applyBitMask(h('AB'), h('0F'), 'xor').bytes)).toBe('A4');
    expect(out(applyBitMask(h('AB'), h('0F'), 'clear').bytes)).toBe('A0');
    expect(out(applyBitMask(h('12 34'), h('0F'), 'and').bytes)).toBe('00 04');
    expect(out(applyBitMask(h('AB'), h('F0 0F'), 'and').bytes)).toBe('00 0B');

    expect(out(setBitField(h('00 FF'), 8, 4, 1).bytes)).toBe('0F FF');
    expect(out(setBitField(h('FF FF'), 4, 8, 0).bytes)).toBe('F0 0F');
    expect(out(setBitField(h('00 00 00 00 00'), 32, 8, 1).bytes)).toBe('FF 00 00 00 00');
    expect(out(setBitField(h('00 00 00 00 00'), 0, 1, 1).bytes)).toBe('00 00 00 00 01');
    expect(out(setBitField(h('00 00 00 00 00'), 0, 8, 1).bytes)).toBe('00 00 00 00 FF');
    expect(() => setBitField(h('FF'), 4, 5, 1)).toThrow(/超出/);
  });

  it('位统计与位查找', () => {
    const s = bitStats(h('12'));
    expect(s).toMatchObject({ totalBits: 8, popcount: 2, leadingZeros: 3, trailingZeros: 1, firstOne: 1, lastOne: 4 });
    const z = bitStats(h('00 00'));
    expect(z).toMatchObject({ totalBits: 16, popcount: 0, leadingZeros: 16, trailingZeros: 16 });
    expect(findSetBits(h('00 00'))).toEqual({ firstOne: -1, lastOne: -1, totalBits: 16 });
    expect(findSetBits(h('FF 00'))).toEqual({ firstOne: 8, lastOne: 15, totalBits: 16 });
    expect(findSetBits(h('00 01 00'))).toEqual({ firstOne: 8, lastOne: 8, totalBits: 24 });
    const big = bitStats(h('80 00 00 00 00 00 00 00 01'));
    expect(big).toMatchObject({ popcount: 2, firstOne: 0, lastOne: 71, leadingZeros: 0, trailingZeros: 0 });
  });

  it('差分掩码与差异位数', () => {
    const d = diffBytes(h('12 34'), h('12 35'));
    expect(out(d.mask)).toBe('00 01');
    expect(d).toMatchObject({ diffBytes: 1, diffBits: 1, lengthDelta: 0 });
    const d2 = diffBytes(h('12'), h('00 12'));
    expect(out(d2.mask)).toBe('12 12');
    expect(d2).toMatchObject({ diffBytes: 2, diffBits: 4, lengthDelta: -1 });
    const dSamePrefix = diffBytes(h('12 34'), h('12 34 00'));
    expect(out(dSamePrefix.mask)).toBe('00 00 00');
    expect(dSamePrefix).toMatchObject({ diffBytes: 1, diffBits: 0, lengthDelta: -1 });
    const d3 = diffBytes(h('00'), h('FF'));
    expect(d3).toMatchObject({ diffBytes: 1, diffBits: 8 });
  });
});

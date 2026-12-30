import { describe, expect, it } from 'vitest';
import { getNodeDef, getAllNodeDefs } from '../src/nodes/registry';
import type { Params, PortValue } from '../src/types';
import { bytesToHex, hexToBytes, utf8Encode } from '../src/lib/bytes';
import { bytesValue, numberValue, stringValue } from '../src/lib/values';

const hex = (b: Uint8Array, sep = ' ') => bytesToHex(b, true, sep);
const h = (s: string) => hexToBytes(s, { padOdd: true });
const b = (s: string) => bytesValue(h(s));

async function run(typeId: string, params: Params = {}, inputs: Record<string, PortValue | undefined> = {}) {
  const def = getNodeDef(typeId);
  if (!def) throw new Error(`missing def ${typeId}`);
  const logs: string[] = [];
  const store = { global: new Map<string, any>(), locals: [new Map<string, any>()] };
  const vars = {
    get: (name: string, scope: 'global' | 'local' = 'local') => {
      if (scope === 'global') return store.global.get(name);
      for (let i = store.locals.length - 1; i >= 0; i--) if (store.locals[i].has(name)) return store.locals[i].get(name);
      return store.global.get(name);
    },
    set: (name: string, value: any, scope: 'global' | 'local' = 'local') => {
      if (scope === 'global') store.global.set(name, value);
      else store.locals[store.locals.length - 1].set(name, value);
    },
    has: (name: string, scope: 'global' | 'local' = 'local') => vars.get(name, scope) !== undefined,
    all: () => ({}),
  };
  const progress: any[] = [];
  const res = await def.run({
    nodeId: 'test',
    params: { ...def.defaultParams, ...params },
    inputs,
    log: (m) => logs.push(m),
    report: (p) => progress.push(p),
    isCancelled: () => false,
    throwIfCancelled: () => undefined,
    yieldToUI: async () => undefined,
    vars: vars as any,
    runSubflow: async () => {
      throw new Error('runSubflow not mocked');
    },
    getSubflowDef: () => undefined,
  });
  return { out: res.outputs ?? {}, notes: res.notes ?? [], logs, progress, vars: store };
}

const bytesOut = (v: PortValue | undefined): Uint8Array => {
  if (!v || v.kind !== 'bytes') throw new Error('expected bytes value');
  return v.bytes;
};
const strOut = (v: PortValue | undefined): string => {
  if (!v || v.kind !== 'string') throw new Error('expected string value');
  return v.text;
};
const numOut = (v: PortValue | undefined): number | bigint => {
  if (!v || v.kind !== 'number') throw new Error('expected number value');
  return v.value;
};

describe('节点注册表', () => {
  it('注册了全部必需节点且类型唯一、输入输出定义合法', () => {
    const all = getAllNodeDefs();
    const types = all.map((d) => d.type);
    expect(new Set(types).size).toBe(types.length);
    expect(all.length).toBe(77);
    for (const required of [
      'text-input', 'output-display', 'bit-view',
      'bit-shl', 'bit-lsr', 'bit-asr', 'bit-rol', 'bit-ror', 'bit-and', 'bit-or', 'bit-xor', 'bit-not', 'bit-extract', 'bit-concat', 'bit-reverse', 'bit-endian', 'bit-mask', 'bit-field', 'bit-stats', 'bit-find', 'multi-extract',
      'fixed-slice', 'var-parse', 'struct-map', 'pointer-calc', 'align-pad',
      'hex-codec', 'base64-codec', 'utf8-codec', 'url-codec', 'unicode-codec', 'radix-convert', 'charset-convert', 'string-ops', 'numeric-calc', 'compression',
      'hash', 'hmac', 'aes-crypt', 'rc4', 'xor-stream', 'checksum', 'pbkdf2',
      'condition', 'compare', 'debug-print', 'breakpoint',
      'entropy', 'freq-analysis', 'diff-compare',
    ]) {
      expect(types, `缺少节点 ${required}`).toContain(required);
    }
    for (const def of all) {
      expect(def.title.length).toBeGreaterThan(0);
      expect(def.description.length).toBeGreaterThan(0);
      expect(Object.keys(def.defaultParams).sort()).toEqual(def.fields.map((f) => f.key).sort());
      const outs = typeof def.outputs === 'function' ? def.outputs({ ...def.defaultParams }) : def.outputs;
      const ins = typeof def.inputs === 'function' ? def.inputs({ ...def.defaultParams }) : def.inputs;
      expect(new Set(outs.map((p) => p.id)).size).toBe(outs.length);
      expect(new Set(ins.map((p) => p.id)).size).toBe(ins.length);
    }
  });
});

describe('输入输出节点', () => {
  it('文本输入三种模式', async () => {
    expect(hex(bytesOut((await run('text-input', { mode: 'hex', value: 'F' })).out.out))).toBe('0F');
    expect(hex(bytesOut((await run('text-input', { mode: 'hex', value: 'DE AD 0xBE_EF' })).out.out))).toBe('DE AD BE EF');
    expect(hex(bytesOut((await run('text-input', { mode: 'hex', value: '' })).out.out))).toBe('');
    expect(strOut((await run('text-input', { mode: 'text', value: '你好' })).out.out)).toBe('你好');
    expect(hex(bytesOut((await run('text-input', { mode: 'number', value: '0x1234' })).out.out))).toBe('12 34');
    expect(hex(bytesOut((await run('text-input', { mode: 'number', value: '0' })).out.out))).toBe('00');
    await expect(run('text-input', { mode: 'number', value: '-5' })).rejects.toThrow(/非负整数/);
    await expect(run('text-input', { mode: 'hex', value: 'XYZ' })).rejects.toThrow(/非法字符/);
  });

  it('输出显示与二进制可视化节点', async () => {
    const r1 = await run('output-display', {}, { in: b('DE AD') });
    expect(r1.logs[0]).toContain('DE AD');
    await expect(run('output-display', {}, {})).rejects.toThrow(/缺少输入/);
    const r2 = await run('bit-view', {}, { in: bytesValue(h('1234'), { highlightRanges: [{ start: 4, length: 8, label: '提取位' }], note: '说明' }) });
    expect(r2.notes.join(' ')).toContain('共 2 字节');
    expect(r2.notes.join(' ')).toContain('提取位');
  });
});

describe('位操作节点', () => {
  it('移位与循环移位', async () => {
    const data = { data: b('DE AD BE EF') };
    expect(hex(bytesOut((await run('bit-shl', { amount: 4 }, data)).out.out))).toBe('EA DB EE F0');
    expect(hex(bytesOut((await run('bit-lsr', { amount: 4 }, data)).out.out))).toBe('0D EA DB EE');
    expect(hex(bytesOut((await run('bit-asr', { amount: 4 }, data)).out.out))).toBe('FD EA DB EE');
    expect(hex(bytesOut((await run('bit-rol', { amount: 4 }, data)).out.out))).toBe('EA DB EE FD');
    expect(hex(bytesOut((await run('bit-ror', { amount: 4 }, data)).out.out))).toBe('FD EA DB EE');
    await expect(run('bit-shl', { amount: -1 }, data)).rejects.toThrow(/不能小于/);
    await expect(run('bit-shl', { amount: 1.5 }, data)).rejects.toThrow(/整数/);
  });

  it('AND / OR / XOR / NOT 及高亮掩码', async () => {
    const inputs = { a: b('DE AD BE EF'), b: b('0F 0F') };
    const and = await run('bit-and', {}, inputs);
    expect(hex(bytesOut(and.out.out))).toBe('00 00 0E 0F');
    expect(bytesToHex((and.out.out as any).meta.highlightMask)).toBe('00000F0F');
    expect(hex(bytesOut((await run('bit-or', {}, inputs)).out.out))).toBe('DE AD BF EF');
    expect(hex(bytesOut((await run('bit-xor', {}, inputs)).out.out))).toBe('DE AD B1 E0');
    expect(hex(bytesOut((await run('bit-not', {}, { data: b('DE AD BE EF') })).out.out))).toBe('21 52 41 10');
  });

  it('位提取 / 位拼接 / 多段提取 / 位反转 / 字节序 / 掩码 / 位域', async () => {
    expect(hex(bytesOut((await run('bit-extract', { start: 4, length: 8 }, { data: b('1234') })).out.out))).toBe('23');
    expect(hex(bytesOut((await run('bit-extract', { start: 0, length: 12 }, { data: b('1234') })).out.out))).toBe('02 34');
    expect(hex(bytesOut((await run('multi-extract', { segments: '0:4, 8:4, 16:8' }, { data: b('12 34 56') })).out.out))).toBe('64 12');
    await expect(run('multi-extract', { segments: '0-4' }, { data: b('1234') })).rejects.toThrow(/格式错误/);
    expect(hex(bytesOut((await run('bit-concat', { count: '3', widths: '4, 8, 4' }, { s1: b('0A'), s2: b('BC'), s3: b('0D') })).out.out))).toBe('AB CD');
    expect(hex(bytesOut((await run('bit-concat', { count: '2', widths: '0, 0' }, { s1: b('0A'), s2: b('0B') })).out.out))).toBe('0A 0B');
    expect(hex(bytesOut((await run('bit-concat', { count: '3', widths: '4' }, { s1: b('0A'), s2: b('0B'), s3: b('0C') })).out.out))).toBe('0A 0B 0C');
    expect(hex(bytesOut((await run('bit-concat', { count: '3', widths: '4, 4, 4' }, { s1: b('0A'), s2: b('0B'), s3: b('0C') })).out.out))).toBe('0A BC');
    await expect(run('bit-concat', { count: '2', widths: '1, 2, 3' }, { s1: b('0A'), s2: b('0B') })).rejects.toThrow(/宽度列表/);
    expect(hex(bytesOut((await run('bit-reverse', {}, { data: b('12 34') })).out.out))).toBe('2C 48');
    expect(hex(bytesOut((await run('bit-endian', {}, { data: b('12 34 56 78') })).out.out))).toBe('78 56 34 12');
    expect(hex(bytesOut((await run('bit-endian', { from: 'big', to: 'big' }, { data: b('12 34') })).out.out))).toBe('12 34');
    expect(hex(bytesOut((await run('bit-mask', { mode: 'xor', maskHex: '0F' }, { data: b('AB') })).out.out))).toBe('A4');
    expect(hex(bytesOut((await run('bit-mask', { mode: 'or', maskHex: 'F0' }, { data: b('0B'), mask: b('0F') })).out.out))).toBe('0F');
    expect(hex(bytesOut((await run('bit-mask', { mode: 'clear', maskHex: '0F' }, { data: b('FF') })).out.out))).toBe('F0');
    expect(hex(bytesOut((await run('bit-field', { start: 8, length: 4, value: '1' }, { data: b('00 FF') })).out.out))).toBe('0F FF');
    expect(hex(bytesOut((await run('bit-field', { start: 4, length: 8, value: '0' }, { data: b('FF FF') })).out.out))).toBe('F0 0F');
    await expect(run('bit-field', { start: 4, length: 5, value: '1' }, { data: b('FF') })).rejects.toThrow(/超出/);
  });

  it('位统计与位查找', async () => {
    const stats = await run('bit-stats', {}, { data: b('80 01') });
    expect(numOut(stats.out.popcount)).toBe(2);
    expect(numOut(stats.out.leadingZeros)).toBe(0);
    expect(numOut(stats.out.trailingZeros)).toBe(0);
    expect(numOut(stats.out.totalBits)).toBe(16);
    const zero = await run('bit-stats', {}, { data: b('00 00') });
    expect(numOut(zero.out.leadingZeros)).toBe(16);
    expect(numOut(zero.out.trailingZeros)).toBe(16);
    const f = await run('bit-find', {}, { data: b('00 10') });
    expect(numOut(f.out.first)).toBe(4);
    expect(numOut(f.out.last)).toBe(4);
    const f2 = await run('bit-find', {}, { data: b('00 00') });
    expect(numOut(f2.out.first)).toBe(-1);
    expect(numOut(f2.out.last)).toBe(-1);
  });
});

describe('数据解析节点', () => {
  it('固定长度切片', async () => {
    const r = await run('fixed-slice', { unit: '4', count: 2, endian: 'big' }, { data: b('11223344 55667788') });
    expect(hex(bytesOut(r.out.part1))).toBe('11 22 33 44');
    expect(hex(bytesOut(r.out.part2))).toBe('55 66 77 88');
    const r2 = await run('fixed-slice', { unit: '2', count: 2, endian: 'little' }, { data: b('11223344') });
    expect(hex(bytesOut(r2.out.part1))).toBe('22 11');
    expect(hex(bytesOut(r2.out.part2))).toBe('44 33');
    await expect(run('fixed-slice', { unit: '4', count: 4 }, { data: b('1122') })).rejects.toThrow(/不足以切分/);
  });

  it('变长字段解析（长度前缀与 TLV）', async () => {
    const lp = await run('var-parse', { format: 'length-prefix', offset: 0, lengthSize: '1', endian: 'big' }, { data: b('03 41 42 43 99') });
    expect(hex(bytesOut(lp.out.value), '')).toBe('414243');
    expect(hex(bytesOut(lp.out.type), '')).toBe('03');
    expect(numOut(lp.out.length)).toBe(3);
    expect(hex(bytesOut(lp.out.rest), '')).toBe('99');
    const tlv = await run('var-parse', { format: 'tlv', offset: 0, lengthSize: '2', endian: 'big' }, { data: b('01 00 02 41 42 99') });
    expect(hex(bytesOut(tlv.out.type), '')).toBe('01');
    expect(numOut(tlv.out.length)).toBe(2);
    expect(hex(bytesOut(tlv.out.value), '')).toBe('4142');
    expect(hex(bytesOut(tlv.out.rest), '')).toBe('99');
    const tlvLe = await run('var-parse', { format: 'tlv', offset: 0, lengthSize: '2', endian: 'little' }, { data: b('02 02 00 41 42') });
    expect(numOut(tlvLe.out.length)).toBe(2);
    const offset = await run('var-parse', { format: 'length-prefix', offset: 2, lengthSize: '1', endian: 'big' }, { data: b('FF FF 02 41 42') });
    expect(hex(bytesOut(offset.out.value), '')).toBe('4142');
    await expect(run('var-parse', { format: 'length-prefix', offset: 0, lengthSize: '1', endian: 'big' }, { data: b('05 41') })).rejects.toThrow(/负载越界/);
    await expect(run('var-parse', { format: 'tlv', offset: 0, lengthSize: '2', endian: 'big' }, { data: b('01') })).rejects.toThrow(/数据不足/);
  });

  it('结构体映射', async () => {
    const sample = b('50 4B 03 04 00 02 2A 00 00 00 01 46 4C 41 47 7B');
    const r = await run('struct-map', {}, { data: sample });
    const text = strOut(r.out.text);
    expect(text).toContain('magic');
    expect(text).toContain('50 4B 03 04');
    expect(text).toContain('version');
    expect(text).toContain('42');
    expect(text).toContain('true');
    expect(text).toContain('"FLAG{"');
    const json = JSON.parse(strOut(r.out.json));
    expect(json).toMatchObject({ magic: '50 4B 03 04', version: '2', length: '42', enabled: true, tag: 'FLAG{' });
    await expect(run('struct-map', {}, { data: b('00') })).rejects.toThrow(/越界/);
    await expect(run('struct-map', { schema: 'not json' }, { data: sample })).rejects.toThrow(/JSON/);
    const signed = await run(
      'struct-map',
      { schema: JSON.stringify([{ name: 'x', offset: 0, length: 1, type: 'int' }, { name: 'u', offset: 1, length: 2, type: 'uint', endian: 'little' }, { name: 's', offset: 3, length: 2, type: 'utf8' }]) },
      { data: b('FF 34 12 68 69') },
    );
    const j2 = JSON.parse(strOut(signed.out.json));
    expect(j2).toMatchObject({ x: '-1', u: '4660', s: 'hi' });
  });

  it('指针 / 偏移计算与对齐填充', async () => {
    const r = await run('pointer-calc', { width: '8', base: '0x7FFD0000', offset: '0x100' });
    expect(strOut(r.out.hex)).toBe('0x000000007FFD0100');
    expect(hex(bytesOut(r.out.addr))).toBe('00 00 00 00 7F FD 01 00');
    const neg = await run('pointer-calc', { width: '8', base: '0x7FFD0000', offset: '-0x200' });
    expect(strOut(neg.out.hex)).toBe('0x000000007FFCFE00');
    const wrap = await run('pointer-calc', { width: '4', base: '0xFFFFFFF0', offset: '0x20' });
    expect(strOut(wrap.out.hex)).toBe('0x00000010');
    expect(wrap.logs.join(' ')).toContain('回绕');
    expect(neg.logs.join(' ')).not.toContain('回绕');
    const conn = await run('pointer-calc', { width: '8', base: '0', offset: '0' }, { base: bytesValue(h('10')), offset: numberValue(-4n) });
    expect(strOut(conn.out.hex)).toBe('0x000000000000000C');
    await expect(run('pointer-calc', { base: 'zzz', offset: '0' })).rejects.toThrow();

    const a = await run('align-pad', { align: '4', padByte: '00' }, { data: b('0102030405') });
    expect(bytesOut(a.out.out).length).toBe(8);
    expect(hex(bytesOut(a.out.out))).toBe('01 02 03 04 05 00 00 00');
    expect(numOut(a.out.padding)).toBe(3);
    const a2 = await run('align-pad', { align: '4', padByte: 'FF' }, { data: b('01020304') });
    expect(numOut(a2.out.padding)).toBe(0);
    const a3 = await run('align-pad', { align: '8', padByte: 'FF' }, { data: b('01020304') });
    expect(hex(bytesOut(a3.out.out))).toBe('01 02 03 04 FF FF FF FF');
  });
});

describe('编码与变换节点', () => {
  it('Hex / Base64 / UTF-8 / URL 编解码', async () => {
    expect(hex(bytesOut((await run('hex-codec', { mode: 'hex-to-bytes' }, { in: stringValue('DE AD BE EF') })).out.out))).toBe('DE AD BE EF');
    expect(strOut((await run('hex-codec', { mode: 'bytes-to-hex', uppercase: false, sep: ' ' }, { in: b('DEAD') })).out.out)).toBe('de ad');
    expect(strOut((await run('hex-codec', { mode: 'bytes-to-hex', uppercase: true, sep: '' }, { in: b('DEAD') })).out.out)).toBe('DEAD');
    await expect(run('hex-codec', { mode: 'hex-to-bytes' }, { in: stringValue('ABC') })).rejects.toThrow(/偶数/);

    expect(strOut((await run('base64-codec', { mode: 'encode' }, { in: stringValue('hello 世界') })).out.out)).toBe(Buffer.from('hello 世界').toString('base64'));
    expect(strOut((await run('base64-codec', { mode: 'decode' }, { in: stringValue(Buffer.from('hello 世界').toString('base64')) })).out.out)).toBe('hello 世界');
    expect(strOut((await run('base64-codec', { mode: 'encode', urlSafe: true, padding: false }, { in: stringValue('??>') })).out.out)).toBe('Pz8-');
    expect(strOut((await run('base64-codec', { mode: 'decode' }, { in: stringValue('Pz8-') })).out.out)).toBe('??>');
    await expect(run('base64-codec', { mode: 'decode' }, { in: stringValue('@@@') })).rejects.toThrow(/非法字符/);

    expect(hex(bytesOut((await run('utf8-codec', { mode: 'encode' }, { in: stringValue('中') })).out.out))).toBe('E4 B8 AD');
    expect(strOut((await run('utf8-codec', { mode: 'decode', fatal: false }, { in: b('E4 B8 AD') })).out.out)).toBe('中');
    expect(strOut((await run('utf8-codec', { mode: 'decode', fatal: false }, { in: b('FF') })).out.out)).toBe('\uFFFD');
    await expect(run('utf8-codec', { mode: 'decode', fatal: true }, { in: b('FF') })).rejects.toThrow(/UTF-8/);

    expect(strOut((await run('url-codec', { mode: 'encode' }, { in: stringValue('a b/中&') })).out.out)).toBe('a%20b%2F%E4%B8%AD%26');
    expect(strOut((await run('url-codec', { mode: 'decode' }, { in: stringValue('a%20b%2F%E4%B8%AD%26') })).out.out)).toBe('a b/中&');
    await expect(run('url-codec', { mode: 'decode' }, { in: stringValue('%E4') })).rejects.toThrow(/URL 解码失败/);
  });

  it('Unicode UTF-16 编解码', async () => {
    expect(hex(bytesOut((await run('unicode-codec', { mode: 'encode', endian: 'little' }, { in: stringValue('A中') })).out.out))).toBe('41 00 2D 4E');
    expect(hex(bytesOut((await run('unicode-codec', { mode: 'encode', endian: 'big' }, { in: stringValue('A中') })).out.out))).toBe('00 41 4E 2D');
    expect(hex(bytesOut((await run('unicode-codec', { mode: 'encode', endian: 'little', bom: true }, { in: stringValue('A中') })).out.out))).toBe('FF FE 41 00 2D 4E');
    expect(strOut((await run('unicode-codec', { mode: 'decode', endian: 'little' }, { in: b('FF FE 41 00 2D 4E') })).out.out)).toBe('A中');
    expect(strOut((await run('unicode-codec', { mode: 'decode', endian: 'big', detectBom: true }, { in: b('FF FE 41 00 2D 4E') })).out.out)).toBe('A中');
    expect(strOut((await run('unicode-codec', { mode: 'decode', endian: 'big', detectBom: false }, { in: b('00 41 4E 2D') })).out.out)).toBe('A中');
    await expect(run('unicode-codec', { mode: 'decode', endian: 'big' }, { in: b('FF') })).rejects.toThrow(/偶数/);
  });

  it('进制转换与字符集转换', async () => {
    expect(strOut((await run('radix-convert', { inputBase: '16', outputBase: '10' }, { in: stringValue('FF') })).out.out)).toBe('255');
    expect(strOut((await run('radix-convert', { inputBase: '2', outputBase: '16', uppercase: true }, { in: stringValue('0b1010') })).out.out)).toBe('0xA');
    expect(strOut((await run('radix-convert', { outputBase: '16', uppercase: false }, { in: stringValue('-10') })).out.out)).toBe('-0xa');
    expect(strOut((await run('radix-convert', { outputBase: '10' }, { in: b('0100') })).out.out)).toBe('256');
    expect(strOut((await run('radix-convert', { outputBase: '2' }, { in: numberValue(5n) })).out.out)).toBe('0b101');
    await expect(run('radix-convert', { inputBase: '2', outputBase: '10' }, { in: stringValue('123') })).rejects.toThrow(/2 进制/);
    await expect(run('radix-convert', { outputBase: '10' }, { in: numberValue(3.5) })).rejects.toThrow(/整数/);

    expect(hex(bytesOut((await run('charset-convert', { mode: 'gbk-encode' }, { in: stringValue('你好') })).out.out))).toBe('C4 E3 BA C3');
    expect(strOut((await run('charset-convert', { mode: 'gbk-decode' }, { in: b('C4 E3 BA C3') })).out.out)).toBe('你好');
    expect(hex(bytesOut((await run('charset-convert', { mode: 'utf8-encode' }, { in: stringValue('中') })).out.out))).toBe('E4 B8 AD');
    expect(strOut((await run('charset-convert', { mode: 'utf8-decode' }, { in: b('E4 B8 AD') })).out.out)).toBe('中');
    const u2g = await run('charset-convert', { mode: 'utf8-to-gbk' }, { in: bytesValue(utf8Encode('中文测试')) });
    expect(hex(bytesOut(u2g.out.out), '')).toBe('D6D0CEC4B2E2CAD4');
    const g2u = await run('charset-convert', { mode: 'gbk-to-utf8' }, { in: bytesOut(u2g.out.out).length ? bytesValue(bytesOut(u2g.out.out)) : b('') });
    expect(hex(bytesOut(g2u.out.out), '')).toBe(hex(utf8Encode('中文测试'), ''));
    await expect(run('charset-convert', { mode: 'gbk-encode' }, { in: stringValue('😀') })).rejects.toThrow(/GBK 无法编码/);
  });

  it('字符串处理', async () => {
    expect(strOut((await run('string-ops', { mode: 'reverse' }, { in: stringValue('ab😀c') })).out.out)).toBe('c😀ba');
    expect(strOut((await run('string-ops', { mode: 'slice', start: 1, count: 2 }, { in: stringValue('abcdef') })).out.out)).toBe('bc');
    expect(strOut((await run('string-ops', { mode: 'slice', start: -2, count: -1 }, { in: stringValue('abcdef') })).out.out)).toBe('ef');
    expect(strOut((await run('string-ops', { mode: 'slice', start: 0, count: 99 }, { in: stringValue('ab😀c') })).out.out)).toBe('ab😀c');
    expect(strOut((await run('string-ops', { mode: 'replace', search: 'a', replacement: 'b', replaceAll: false }, { in: stringValue('aaa') })).out.out)).toBe('baa');
    expect(strOut((await run('string-ops', { mode: 'replace', search: 'a', replacement: 'b', replaceAll: true }, { in: stringValue('aaa') })).out.out)).toBe('bbb');
    await expect(run('string-ops', { mode: 'replace', search: '', replacement: 'x' }, { in: stringValue('a') })).rejects.toThrow(/不能为空/);
  });

  it('数值运算（任意精度）', async () => {
    const add = await run('numeric-calc', { op: 'add', a: '0x10', b: '3' });
    expect(numOut(add.out.result)).toBe(19n);
    expect(strOut(add.out.hex)).toBe('0x13');
    expect(numOut((await run('numeric-calc', { op: 'sub', a: '5', b: '5' }, { a: b('0A'), b: numberValue(5n) })).out.result)).toBe(5n);
    expect(numOut((await run('numeric-calc', { op: 'mul', a: '99999999999999999999', b: '2' })).out.result)).toBe(199999999999999999998n);
    expect(numOut((await run('numeric-calc', { op: 'div', a: '7', b: '2' })).out.result)).toBe(3n);
    expect(numOut((await run('numeric-calc', { op: 'mod', a: '7', b: '3' })).out.result)).toBe(1n);
    await expect(run('numeric-calc', { op: 'div', a: '1', b: '0' })).rejects.toThrow(/不能为 0/);
    await expect(run('numeric-calc', { op: 'add', a: '1.5', b: '2' })).rejects.toThrow();
  });

  it('压缩 / 解压（zlib 与 gzip 往返）', async () => {
    const original = utf8Encode('BitForge 压缩测试 '.repeat(40));
    for (const format of ['zlib', 'gzip']) {
      const c = await run('compression', { format, mode: 'compress' }, { data: bytesValue(original) });
      const compressed = bytesOut(c.out.out);
      expect(compressed.length).toBeLessThan(original.length);
      const d = await run('compression', { format, mode: 'decompress' }, { data: bytesValue(compressed) });
      expect(bytesOut(d.out.out)).toEqual(original);
    }
    await expect(run('compression', { format: 'gzip', mode: 'decompress' }, { data: b('01020304') })).rejects.toThrow(/解压失败/);
    await expect(run('compression', { format: 'zlib', mode: 'decompress' }, { data: bytesValue(new Uint8Array(0)) })).rejects.toThrow();
  });
});

describe('加密与哈希节点', () => {
  it('哈希与 HMAC', async () => {
    const sha = await run('hash', { algorithm: 'SHA-256' }, { data: b('616263') });
    expect(strOut(sha.out.hex)).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(hex(bytesOut(sha.out.digest), '').toLowerCase()).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(strOut((await run('hash', { algorithm: 'SHA-1' }, { data: b('616263') })).out.hex)).toBe('a9993e364706816aba3e25717850c26c9cd0d89d');
    expect(strOut((await run('hash', { algorithm: 'MD5' }, { data: b('616263') })).out.hex)).toBe('900150983cd24fb0d6963f7d28e17f72');

    const msg = { data: bytesValue(utf8Encode('The quick brown fox jumps over the lazy dog')) };
    expect(strOut((await run('hmac', { algorithm: 'SHA-256', keyEncoding: 'text', key: 'key' }, msg)).out.hex)).toBe('f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8');
    // 密钥以 Hex 提供：0x6b6579 = "key"
    expect(strOut((await run('hmac', { algorithm: 'SHA-256', keyEncoding: 'hex', key: '6b6579' }, msg)).out.hex)).toBe('f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8');
    expect(strOut((await run('hmac', { algorithm: 'SHA-1', keyEncoding: 'text', key: 'key' }, msg)).out.hex)).toBe('de7c9b85b8b78aa6bc8a7a36f70a90701c9db4d9');
    await expect(run('hmac', { key: '' }, msg)).rejects.toThrow(/密钥不能为空/);
  });

  it('AES / RC4 / XOR / 校验和 / PBKDF2', async () => {
    const key = '000102030405060708090A0B0C0D0E0F';
    const iv = '101112131415161718191A1B1C1D1E1F';
    const plain = b('68656C6C6F20776F726C6421');
    for (const mode of ['CBC', 'ECB']) {
      const enc = await run('aes-crypt', { mode, direction: 'encrypt', keyEncoding: 'hex', key, iv }, { data: plain });
      const cipher = bytesOut(enc.out.out);
      expect(cipher.length).toBe(16);
      expect(hex(cipher)).not.toBe(hex(bytesOut(plain)));
      const dec = await run('aes-crypt', { mode, direction: 'decrypt', keyEncoding: 'hex', key, iv }, { data: bytesValue(cipher) });
      expect(bytesOut(dec.out.out)).toEqual(bytesOut(plain));
    }
    const cbcVec = await run(
      'aes-crypt',
      { mode: 'CBC', direction: 'encrypt', keyEncoding: 'hex', key: '2b7e151628aed2a6abf7158809cf4f3c', iv: '000102030405060708090a0b0c0d0e0f' },
      { data: bytesValue(h('6bc1bee22e409f96e93d7e117393172a')) },
    );
    expect(hex(bytesOut(cbcVec.out.out).subarray(0, 16), '').toLowerCase()).toBe('7649abac8119b246cee98e9b12e9197d');
    // 文本密钥 "0123456789abcdef" 恰好 16 字节
    const textKey = await run('aes-crypt', { mode: 'CBC', direction: 'encrypt', keyEncoding: 'text', key: '0123456789abcdef', iv }, { data: plain });
    expect(bytesOut(textKey.out.out).length).toBe(16);
    await expect(run('aes-crypt', { key: '00' }, { data: plain })).rejects.toThrow(/密钥长度/);
    const enc = await run('aes-crypt', { mode: 'ECB', direction: 'encrypt', keyEncoding: 'hex', key, iv }, { data: plain });
    await expect(run('aes-crypt', { mode: 'ECB', direction: 'decrypt', keyEncoding: 'hex', key, iv: '00'.repeat(16) }, { data: bytesValue(bytesOut(enc.out.out).slice(0, 15)) })).rejects.toThrow(/16 字节/);

    expect(hex(bytesOut((await run('rc4', { keyEncoding: 'text', key: 'Key' }, { data: bytesValue(utf8Encode('Plaintext')) })).out.out), '').toLowerCase()).toBe('bbf316e8d940af0ad3');
    const x1 = await run('xor-stream', { keyEncoding: 'hex', key: 'DEADBEEF' }, { data: b('01020304') });
    expect(hex(bytesOut(x1.out.out))).toBe('DF AF BD EB');
    const x2 = await run('xor-stream', { keyEncoding: 'hex', key: 'DEADBEEF' }, { data: b('01020304'), key: b('FF') });
    expect(hex(bytesOut(x2.out.out))).toBe('FE FD FC FB');
    await expect(run('xor-stream', { keyEncoding: 'hex', key: '' }, { data: b('01') })).rejects.toThrow(/不能为空/);

    const crc = await run('checksum', { algorithm: 'crc32' }, { data: bytesValue(utf8Encode('123456789')) });
    expect(numOut(crc.out.value)).toBe(0xcbf43926n);
    expect(strOut(crc.out.hex)).toBe('CBF43926');
    const adler = await run('checksum', { algorithm: 'adler32' }, { data: bytesValue(utf8Encode('Wikipedia')) });
    expect(numOut(adler.out.value)).toBe(0x11e60398n);
    expect(strOut(adler.out.hex)).toBe('11E60398');

    const k1 = await run('pbkdf2', { password: 'password', saltEncoding: 'text', salt: 'salt', hash: 'SHA-256', iterations: 1, length: 32 });
    expect(strOut(k1.out.hex)).toBe('120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b');
    const k2 = await run('pbkdf2', { password: 'password', saltEncoding: 'text', salt: 'salt', hash: 'SHA-1', iterations: 1, length: 20 });
    expect(strOut(k2.out.hex)).toBe('0c60c80f961f0e71f3a9b524af6012062fe037a6');
    // 默认参数 salt 为 Hex
    const k3 = await run('pbkdf2', { password: 'password', saltEncoding: 'hex', salt: '73616C74', hash: 'SHA-256', iterations: 1, length: 16 });
    expect(strOut(k3.out.hex)).toBe('120fb6cffcf8b32c43e7225256c4f837');
    await expect(run('pbkdf2', { iterations: 0, length: 16 })).rejects.toThrow(/正整数/);
  });
});

describe('流程控制与分析节点', () => {
  it('条件分支', async () => {
    const input = b('05');
    const t = await run('condition', { mode: 'number', operator: 'gt', target: '3' }, { value: input });
    expect(t.out.true).toBe(input);
    expect(t.out.false).toBeUndefined();
    const f = await run('condition', { mode: 'number', operator: 'lt', target: '3' }, { value: input });
    expect(f.out.false).toBe(input);
    expect(f.out.true).toBeUndefined();
    const len = await run('condition', { mode: 'length', operator: 'eq', target: '4' }, { value: stringValue('abcd') });
    expect(len.out.true).toBeDefined();
    const flt = await run('condition', { mode: 'number', operator: 'lte', target: '3.5' }, { value: numberValue(3.5) });
    expect(flt.out.true).toBeDefined();
    await expect(run('condition', { mode: 'number', target: '1' }, { value: stringValue('abc') })).rejects.toThrow(/无法解析/);
    await expect(run('condition', { mode: 'length', target: '1' }, { value: numberValue(3) })).rejects.toThrow(/只支持/);
  });

  it('比较 / 调试打印 / 断点', async () => {
    const eq = await run('compare', {}, { a: b('1234'), b: b('1234') });
    expect(numOut(eq.out.equal)).toBe(1);
    expect(hex(bytesOut(eq.out.mask))).toBe('00 00');
    const ne = await run('compare', {}, { a: b('1234'), b: b('1235') });
    expect(numOut(ne.out.equal)).toBe(0);
    expect(strOut(ne.out.detail)).toContain('首个差异在偏移 1');
    expect(hex(bytesOut(ne.out.mask))).toBe('00 01');
    expect(ne.out.mask?.kind === 'bytes' && bytesToHex(ne.out.mask.meta?.highlightMask ?? new Uint8Array())).toBe('0001');
    expect(numOut((await run('compare', {}, { a: numberValue(5n), b: b('05') })).out.equal)).toBe(1);
    expect(numOut((await run('compare', {}, { a: stringValue('abc'), b: bytesValue(utf8Encode('abc')) })).out.equal)).toBe(1);
    expect(numOut((await run('compare', {}, { a: stringValue('abc'), b: stringValue('abd') })).out.equal)).toBe(0);

    const dbg = await run('debug-print', { label: '探针', detail: true }, { in: b('DE AD') });
    expect(dbg.out.out).toEqual(b('DE AD'));
    expect(dbg.logs[0]).toContain('探针');
    expect(dbg.logs[0]).toContain('DE AD');

    const bp = await run('breakpoint', { note: '检查' }, { in: b('DE AD') });
    expect(bp.out.out).toEqual(b('DE AD'));
    expect(bp.logs[0]).toContain('检查');
  });

  it('熵值 / 频率分析 / 差分对比', async () => {
    const e0 = await run('entropy', {}, { data: b('00000000') });
    expect(numOut(e0.out.entropy)).toBe(0);
    const e1 = await run('entropy', {}, { data: b('00FF') });
    expect(numOut(e1.out.entropy)).toBe(1);
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    const e8 = await run('entropy', {}, { data: bytesValue(all) });
    expect(numOut(e8.out.entropy)).toBe(8);
    expect(numOut(e8.out.size)).toBe(256);

    const fr = await run('freq-analysis', {}, { data: b('010102FF') });
    expect(numOut(fr.out.mostCommon)).toBe(1);
    expect(numOut(fr.out.count)).toBe(2);
    expect(numOut(fr.out.unique)).toBe(3);
    expect(fr.logs[0]).toContain('0x01');

    const d = await run('diff-compare', {}, { a: b('1234'), b: b('1235') });
    expect(numOut(d.out.diffBytes)).toBe(1);
    expect(numOut(d.out.diffBits)).toBe(1);
    expect(hex(bytesOut(d.out.mask))).toBe('00 01');
    const d2 = await run('diff-compare', {}, { a: b('12'), b: b('0012') });
    expect(numOut(d2.out.diffBytes)).toBe(2);
    expect(numOut(d2.out.diffBits)).toBe(4);
    expect(hex(bytesOut(d2.out.mask))).toBe('12 12');
    expect(d2.logs[0]).toContain('长度相差 1 字节');
    // 前缀相同、仅长度不同：差异字节数为多出的字节数
    const d3 = await run('diff-compare', {}, { a: b('1234'), b: b('123400') });
    expect(numOut(d3.out.diffBytes)).toBe(1);
    expect(numOut(d3.out.diffBits)).toBe(0);
    await expect(run('diff-compare', {}, { a: b('12') })).rejects.toThrow(/缺少输入 B/);
  });
});

import { describe, expect, it } from 'vitest';
import { teaFamilyTransform } from '../src/lib/customCrypto';
import { bytesToHex, utf8Encode } from '../src/lib/bytes';
import { arrayValue, booleanValue, bytesValue, numberValue, stringValue } from '../src/lib/values';
import { executeGraph } from '../src/lib/engine';
import type { FlowEdge, FlowNode } from '../src/types';
import { getNodeDef } from '../src/nodes/registry';
import { hx, hex, runDirect } from './new-helpers';

const text = (s: string) => utf8Encode(s);
const outBytes = (v: any): Uint8Array => {
  if (!v || v.kind !== 'bytes') throw new Error('expected bytes, got ' + JSON.stringify(v?.kind));
  return v.bytes;
};
const outStr = (v: any): string => {
  if (!v || v.kind !== 'string') throw new Error('expected string');
  return v.text;
};

describe('XOR 密钥爆破', () => {
  it('单字节：找出正确密钥并按可读性排序', async () => {
    const plain = text('flag{xor_single_byte_is_easy}');
    const cipher = plain.map((b) => b ^ 0x5a);
    const r = await runDirect('xor-brute', { keyLengthMin: 1, keyLengthMax: 1, maxResults: 8 }, { data: bytesValue(cipher) });
    expect(hex(outBytes(r.out.bestKey))).toBe('5A');
    expect(hex(outBytes(r.out.best))).toBe(hex(plain));
    expect(outStr(r.out.candidates)).toContain('★'.repeat(0) + '#1 评分');
    expect(outStr(r.out.candidates)).toContain('密钥 0x5A（1 字节）');
    const arr = r.out.results as any;
    expect(arr.kind).toBe('array');
    expect(arr.items.length).toBe(8);
    expect(hex(arr.items[0].bytes)).toBe(hex(plain));
    expect(r.logs.join('\n')).toContain('开始 XOR 爆破');
    expect(r.logs.join('\n')).toContain('密钥 0x5A');
  });

  it('多字节：在 1–2 字节范围内恢复 2 字节循环密钥', async () => {
    const plain = text('The quick brown fox jumps over the lazy dog. flag{multi_byte_xor_key}');
    const key = [0x13, 0x37];
    const cipher = plain.map((b, i) => b ^ key[i % 2]);
    const r = await runDirect('xor-brute', { keyLengthMin: 1, keyLengthMax: 2, maxResults: 5 }, { data: bytesValue(cipher) });
    expect(hex(outBytes(r.out.bestKey))).toBe('1337');
    expect(hex(outBytes(r.out.best))).toBe(hex(plain));
    const r2 = await runDirect('xor-brute', { keyLengthMin: 2, keyLengthMax: 2, maxResults: 5 }, { data: bytesValue(cipher) });
    expect(hex(outBytes(r2.out.bestKey))).toBe('1337');
  });

  it('参数校验', async () => {
    await expect(runDirect('xor-brute', {}, { data: bytesValue(new Uint8Array(0)) })).rejects.toThrow(/密文数据为空/);
    await expect(runDirect('xor-brute', { keyLengthMin: 2, keyLengthMax: 1 }, { data: bytesValue(hx('00')) })).rejects.toThrow(/不能大于/);
    await expect(runDirect('xor-brute', { keyLengthMax: 4 }, { data: bytesValue(hx('00')) })).rejects.toThrow(/1–3 字节/);
  });
});

describe('凯撒 / ROT 爆破', () => {
  it('字母表模式恢复正确偏移并高亮最可能明文', async () => {
    const plain = 'The quick brown fox jumps over the lazy dog, and this is a secret message.'.replace(/[A-Za-z]/g, (ch) => {
      const base = ch >= 'a' ? 97 : 65;
      return String.fromCharCode(base + ((ch.charCodeAt(0) - base + 7) % 26));
    });
    const r = await runDirect('caesar-brute', { mode: 'latin' }, { data: bytesValue(text(plain)) });
    expect((r.out.bestShift as any).value).toBe(19n);
    expect(hex(outBytes(r.out.best))).toBe(hex(text('The quick brown fox jumps over the lazy dog, and this is a secret message.')));
    const all = r.out.all as any;
    expect(all.kind).toBe('array');
    expect(all.items.length).toBe(26);
    const table = outStr(r.out.table);
    expect(table.split('\n').length).toBe(26);
    expect(table).toContain('★ 最可能');
    expect(table.split('\n').find((l) => l.includes('★'))).toContain('ROT19');
    expect(r.logs.join('\n')).toContain('最可能明文：偏移 19（ROT19）');
  });

  it('可打印 ASCII 与全字节模式输出全部偏移', async () => {
    const data = text('Hello, World!');
    const r1 = await runDirect('caesar-brute', { mode: 'printable' }, { data: bytesValue(data) });
    expect((r1.out.all as any).items.length).toBe(95);
    expect((r1.out.bestShift as any).value).toBe(0n);
    const r2 = await runDirect('caesar-brute', { mode: 'byte' }, { data: bytesValue(data) });
    expect((r2.out.all as any).items.length).toBe(256);
    await expect(runDirect('caesar-brute', { mode: 'byte' }, { data: bytesValue(new Uint8Array(0)) })).rejects.toThrow(/密文数据为空/);
  });
});

describe('短密钥爆破', () => {
  it('XOR 模式（1–2 字节）恢复明文', async () => {
    const plain = text('Short key brute force with xor succeeds, flag{short_key_brute}!');
    const cipher = plain.map((b, i) => b ^ [0xA5, 0x5A][i % 2]);
    const r = await runDirect('short-key-brute', { cipher: 'xor', xorMaxKeyLength: 2, maxResults: 5, timeoutMs: 5000 }, { data: bytesValue(cipher) });
    expect(hex(outBytes(r.out.bestKey))).toBe('A55A');
    expect(outStr(r.out.bestKeyText)).toContain('XOR 密钥 0xA55A（2 字节）');
    expect(hex(outBytes(r.out.best))).toBe(hex(plain));
    expect(outStr(r.out.stats)).toContain('停止原因：完成');
    expect(outStr(r.out.table)).toContain('评分');
    expect((r.out.results as any).items.length).toBe(5);
    expect(r.progress.length).toBeGreaterThan(0);
  });

  it('仿射简单替换模式恢复 (a, b)', async () => {
    const plain = text('Affine cipher brute force recovers the key easily. flag{affine_ok}');
    const a = 7;
    const b = 13;
    const cipher = plain.map((x) => (a * x + b) & 0xff);
    const r = await runDirect('short-key-brute', { cipher: 'affine', maxResults: 5, timeoutMs: 5000 }, { data: bytesValue(cipher) });
    expect(hex(outBytes(r.out.bestKey))).toBe('070D');
    expect(outStr(r.out.bestKeyText)).toContain('a=7, b=13');
    expect(hex(outBytes(r.out.best))).toBe(hex(plain));
    expect(outStr(r.out.stats)).toContain('32,768');
  });

  it('低轮 TEA 模式穷举计数器密钥并恢复明文', async () => {
    const plain = text('flag{low_round_tea_brute_force_works!}');
    const rounds = 4;
    const keyHex = '00000000000000000000000000001234';
    const key = hx(keyHex);
    const cipher = teaFamilyTransform(plain, { mode: 'TEA', encrypt: true, key, rounds, delta: 0x9e3779b9, padding: true });
    const r = await runDirect(
      'short-key-brute',
      { cipher: 'tea', teaRounds: rounds, teaKeyPrefix: '0000000000000000000000000000', teaCounterBytes: '2', maxResults: 5, timeoutMs: 8000 },
      { data: bytesValue(cipher) },
    );
    expect(hex(outBytes(r.out.bestKey))).toMatch(/1234$/);
    expect(outStr(r.out.bestKeyText)).toContain('计数器 0x1234');
    expect(hex(outBytes(r.out.best))).toBe(hex(plain));
    expect(r.logs.join('\n')).toContain('发现更优候选');
    expect(outStr(r.out.stats)).toContain('低轮 TEA');
  }, 20000);

  it('超时保护与中断可停止穷举并保留部分结果', async () => {
    // 超时保护：3 字节 XOR（约 1678 万密钥）在 150ms 内不可能完成
    const plain = text('timeout and cancellation must stop brute force');
    const cipher = plain.map((b, i) => b ^ [0x11, 0x22, 0x33][i % 3]);
    const r = await runDirect('short-key-brute', { cipher: 'xor', xorMaxKeyLength: 3, maxResults: 3, timeoutMs: 150 }, { data: bytesValue(cipher) });
    expect(outStr(r.out.stats)).toContain('超时');
    expect(outStr(r.out.stats)).not.toContain('停止原因：完成');
    expect(r.logs.join('\n')).toContain('达到超时保护时限');
    expect((r.out.results as any).items.length).toBeGreaterThan(0);
    expect(r.progress.length).toBeGreaterThanOrEqual(1);

    // 主动中断
    const controller = new AbortController();
    const p = runDirect('short-key-brute', { cipher: 'xor', xorMaxKeyLength: 3, maxResults: 3, timeoutMs: 10000 }, { data: bytesValue(cipher) }, { signal: controller.signal });
    setTimeout(() => controller.abort(), 60);
    const r2 = await p;
    expect(outStr(r2.out.stats)).toMatch(/被用户中断|完成/);
    expect(outStr(r2.out.stats)).toContain('被用户中断');
    expect((r2.out.results as any).items.length).toBeGreaterThan(0);
  });

  it('参数校验：TEA 前缀长度、密文长度、空数据', async () => {
    await expect(runDirect('short-key-brute', {}, { data: bytesValue(new Uint8Array(0)) })).rejects.toThrow(/密文数据为空/);
    await expect(runDirect('short-key-brute', { cipher: 'tea', teaKeyPrefix: '001122', teaCounterBytes: '2' }, { data: bytesValue(hx('00'.repeat(16))) })).rejects.toThrow(/之和必须等于 16 字节/);
    await expect(runDirect('short-key-brute', { cipher: 'tea', teaKeyPrefix: '00'.repeat(14), teaCounterBytes: '2' }, { data: bytesValue(hx('001122')) })).rejects.toThrow(/8 字节的正整数倍/);
    await expect(runDirect('short-key-brute', { cipher: 'xor', timeoutMs: 10 }, { data: bytesValue(hx('00')) })).rejects.toThrow(/超时保护/);
  });
});

describe('已知明文辅助', () => {
  it('重复 XOR 密钥：在多个对齐位置中恢复完整密钥并标记最佳偏移', async () => {
    const plain = text('Known plaintext attack recovers repeating xor keys. flag{kp_helper}');
    const key = [0x11, 0x22, 0x33];
    const cipher = plain.map((b, i) => b ^ key[i % 3]);
    const r = await runDirect('known-plaintext', { mode: 'xor', maxKeyLength: 4, maxResults: 10 }, { cipher: bytesValue(cipher), known: bytesValue(text('Known plaintext')) });
    expect(hex(outBytes(r.out.bestKey))).toBe('112233');
    expect((r.out.bestOffset as any).value).toBe(0n);
    expect(hex(outBytes(r.out.bestPlain))).toBe(hex(plain));
    expect((r.out.matchCount as any).value > 0n).toBe(true);
    const table = outStr(r.out.table);
    expect(table).toContain('✓');
    expect(table).toContain('完整密钥');
    expect(table).toContain('密钥 0x112233');
    expect(r.logs.join('\n')).toContain('与已知明文一致');
  });

  it('模 256 加法模式与错误输入', async () => {
    const plain = text('additive repeating key known plaintext attack example');
    const key = [5, 250];
    const cipher = plain.map((b, i) => (b + key[i % 2]) & 0xff);
    const r = await runDirect('known-plaintext', { mode: 'add', maxKeyLength: 2, maxResults: 5 }, { cipher: bytesValue(cipher), known: bytesValue(text('additive')) });
    expect(hex(outBytes(r.out.bestKey))).toBe('05FA');
    await expect(runDirect('known-plaintext', {}, { cipher: bytesValue(hx('0011')), known: bytesValue(hx('001122')) })).rejects.toThrow(/不能超过密文长度/);
    await expect(runDirect('known-plaintext', {}, { cipher: bytesValue(hx('0011')), known: bytesValue(new Uint8Array(0)) })).rejects.toThrow(/不能为空/);
  });
});

describe('候选评分筛选、重复块检测与多组差分', () => {
  it('候选评分筛选：过滤阈值、排序并支持自定义权重', async () => {
    const candidates = [hx('001122334455'), hx('FFEEDDCCBBAA'), text('Hello, this is the flag{winner}!'), text('another readable secret message')];
    const r = await runDirect('candidate-scorer', { printableWeight: 0.45, entropyWeight: 0.2, wordWeight: 0.35, minScore: 50, maxResults: 10 }, { candidates: arrayValue(candidates.map((b) => bytesValue(b))) });
    expect((r.out.count as any).value).toBe(2n);
    const filtered = r.out.filtered as any;
    expect(filtered.items.length).toBe(2);
    expect(filtered.items[0].kind).toBe('bytes');
    expect(hex(outBytes(r.out.best))).toBe(hex(text('Hello, this is the flag{winner}!')));
    expect(outStr(r.out.table)).toContain('flag{winner}');
    // 只看可打印比例：可打印文本得 100 分
    const r2 = await runDirect('candidate-scorer', { printableWeight: 1, entropyWeight: 0, wordWeight: 0, minScore: 0, maxResults: 10 }, { candidates: arrayValue([bytesValue(hx('00FF')), bytesValue(text('abc'))]) });
    expect((r2.out.count as any).value).toBe(2n);
    expect(hex(outBytes(r2.out.best))).toBe(hex(text('abc')));
    // 极高阈值全部过滤
    const r3 = await runDirect('candidate-scorer', { minScore: 100, printableWeight: 0, entropyWeight: 1, wordWeight: 0 }, { candidates: bytesValue(text('abc')) });
    expect((r3.out.count as any).value).toBe(0n);
    expect(r3.out.best).toBeUndefined();
    // 单个非数组输入也可处理
    const r4 = await runDirect('candidate-scorer', { minScore: 0 }, { candidates: bytesValue(text('hello world')) });
    expect((r4.out.count as any).value).toBe(1n);
    await expect(runDirect('candidate-scorer', {}, { candidates: arrayValue([]) })).resolves.toBeDefined();
  });

  it('重复块 / ECB 检测：统计重复分组、偏移与报告', async () => {
    const A = 'AA'.repeat(16);
    const B = 'BB'.repeat(16);
    const C = 'CC'.repeat(16);
    const data = hx(A + B + A + C + A + '0102');
    const r = await runDirect('repeat-block', { blockSize: '16' }, { data: bytesValue(data) });
    expect((r.out.totalBlocks as any).value).toBe(5n);
    expect((r.out.uniqueBlocks as any).value).toBe(3n);
    expect((r.out.repeatedBlocks as any).value).toBe(2n);
    expect((r.out.repeatedBytes as any).value).toBe(48n);
    const report = outStr(r.out.report);
    expect(report).toContain('重复组 1 ×3');
    expect(report).toContain('分组 #0（偏移 0x0000）');
    expect(report).toContain('#4（偏移 0x0040）');
    expect(report).toContain('末尾 2 字节未分组');
    expect(r.logs.join('\n')).toContain('发现 1 组重复块');
    const uniq = await runDirect('repeat-block', { blockSize: '8' }, { data: bytesValue(hx('0011223344556677' + '8899AABBCCDDEEFF')) });
    expect((uniq.out.repeatedBlocks as any).value).toBe(0n);
    expect(outStr(uniq.out.report)).toContain('未发现重复分组');
    const tiny = await runDirect('repeat-block', { blockSize: '16' }, { data: bytesValue(hx('0011')) });
    expect(outStr(tiny.out.report)).toContain('不足一个分组');
  });

  it('多组差分分析：2–6 组动态端口、差异字节 / 位 / 首个偏移 / 掩码', async () => {
    const def = getNodeDef('multi-diff')!;
    const inputs3 = typeof def.inputs === 'function' ? def.inputs({ groupCount: 3 }) : def.inputs;
    expect(inputs3.map((p) => p.id)).toEqual(['g1', 'g2', 'g3']);
    const r = await runDirect(
      'multi-diff',
      { groupCount: '3' },
      { g1: bytesValue(hx('01020304')), g2: bytesValue(hx('01020305')), g3: bytesValue(hx('01030304')) },
    );
    expect((r.out.diffBytes as any).value).toBe(2n);
    expect((r.out.diffBits as any).value).toBe(2n);
    expect((r.out.firstDiff as any).value).toBe(1n);
    expect(hex(outBytes(r.out.mask))).toBe('00010001');
    expect(outStr(r.out.report)).toContain('共对比 3 组数据');
    expect(r.logs.join('\n')).toContain('差异位置 2 个，差异位 2 位');
    // 长度不同 + 仅连接部分可选组
    const r2 = await runDirect('multi-diff', { groupCount: '4' }, { g1: bytesValue(hx('010203')), g2: bytesValue(hx('0102')), g3: bytesValue(hx('010203')) });
    expect((r2.out.diffBytes as any).value).toBe(1n);
    expect((r2.out.firstDiff as any).value).toBe(2n);
    expect(outStr(r2.out.report)).toContain('缺少数据的位置按差异计');
    const r3 = await runDirect('multi-diff', { groupCount: '3' }, { g1: stringValue('abc'), g2: stringValue('abc'), g3: stringValue('abc') });
    expect((r3.out.diffBytes as any).value).toBe(0n);
    await expect(runDirect('multi-diff', { groupCount: '3' }, { g1: bytesValue(hx('00')) })).rejects.toThrow(/至少需要连接两组/);
  });

  it('引擎集成：爆破节点在图中运行并输出进度、可被中断', async () => {
    const plain = text('The quick brown fox jumps. flag{engine_cancel_test}');
    const cipher = plain.map((b, i) => b ^ [0x42, 0x99][i % 2]);
    const nodes: FlowNode[] = [
      { id: 'in', type: 'forge', position: { x: 0, y: 0 }, data: { typeId: 'text-input', params: { mode: 'hex', value: bytesToHex(cipher, true, ' ') } } },
      { id: 'brute', type: 'forge', position: { x: 200, y: 0 }, data: { typeId: 'short-key-brute', params: { cipher: 'xor', xorMaxKeyLength: 3, maxResults: 3, timeoutMs: 10000 } } },
    ];
    const edges: FlowEdge[] = [{ id: 'e1', source: 'in', sourceHandle: 'out', target: 'brute', targetHandle: 'data', type: 'data' }];
    const controller = new AbortController();
    const progressEvents: any[] = [];
    const run = executeGraph(nodes, edges, {
      signal: controller.signal,
      onProgress: (nodeId, p) => {
        progressEvents.push({ nodeId, ...p });
        if (p.ratio !== undefined && p.ratio > 0) controller.abort();
      },
    });
    const res = await run;
    expect(res.cancelled).toBe(true);
    expect(res.summary.cancelled).toBe(1);
    expect(res.runtime.brute.status).toBe('cancelled');
    const bruteLog = res.logs.find((l) => l.nodeId === 'brute')!;
    expect(bruteLog.status).toBe('cancelled');
    expect(progressEvents.some((p) => p.nodeId === 'brute')).toBe(true);
    expect(bruteLog.outputs.bestKey).toBeDefined();
    // 未中断时完整恢复最佳密钥（限制上限 2，快速完成）
    const nodes2 = nodes.map((n) => (n.id === 'brute' ? { ...n, data: { ...n.data, params: { ...n.data.params, xorMaxKeyLength: 2 } } } : n)) as FlowNode[];
    const res2 = await executeGraph(nodes2, edges);
    expect(res2.cancelled).toBe(false);
    expect(res2.runtime.brute.status).toBe('ok');
    expect((res2.runtime.brute.outputs?.bestKeyText as any).text).toContain('0x4299');
    expect(hex((res2.runtime.brute.outputs?.best as any).bytes)).toBe(hex(plain));
  }, 15000);
});

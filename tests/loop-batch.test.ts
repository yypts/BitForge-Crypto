import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import type { FlowEdge, FlowNode, Params, VariableDef } from '../src/types';
import { getNodeDef } from '../src/nodes/registry';
import { executeGraph } from '../src/lib/engine';
import { parseWorkflowYAML } from '../src/lib/yamlIO';
import { bytesValue, numberValue } from '../src/lib/values';

function n(id: string, typeId: string, params: Params = {}, x = 0, y = 0): FlowNode {
  const def = getNodeDef(typeId)!;
  return { id, type: 'forge', position: { x, y }, data: { typeId, params: { ...def.defaultParams, ...params } } };
}
function e(id: string, source: string, sourceHandle: string, target: string, targetHandle: string): FlowEdge {
  return { id, source, sourceHandle, target, targetHandle, type: 'data' };
}
const outBytes = (v: any): Uint8Array => {
  if (!v || v.kind !== 'bytes') throw new Error('expected bytes, got ' + JSON.stringify(v?.kind));
  return v.bytes;
};
const swap = (b: Uint8Array) => Uint8Array.from(b, (x) => ((x >> 4) | (x << 4)) & 0xff);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex').toUpperCase();

describe('n8n 风格循环批次（主画布循环）', () => {
  it('YAML 示例：输入 → 循环批次 → 循环体 ROL 4 → 回环输入 → 完成输出（任意长度，无 S 盒无掩码）', async () => {
    const text = fs.readFileSync('examples/nibble-swap-n8n-loop.yaml', 'utf8');
    const parsed = parseWorkflowYAML(text);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.nodes.length).toBe(4);
    expect(parsed.edges.length).toBe(4);
    const inputs = [
      Buffer.from('66C61676B7162636D7', 'hex'),
      Uint8Array.from([0xab]),
      Uint8Array.from([0x12, 0x34, 0x56]),
      Uint8Array.from({ length: 33 }, (_, i) => (i * 91 + 17) & 0xff),
      new Uint8Array(0),
    ];
    for (const cipher of inputs) {
      const nodes = parsed.nodes.map((node) =>
        node.id === 'cipher-input' ? { ...node, data: { ...node.data, params: { ...node.data.params, value: hex(cipher) } } } : node,
      );
      const res = await executeGraph(nodes, parsed.edges);
      expect(res.summary.error, `len ${cipher.length}`).toBe(0);
      expect(res.runtime.loop.status, res.runtime.loop.error).toBe('ok');
      expect(hex(outBytes(res.runtime.loop.outputs?.done))).toBe(hex(swap(cipher)));
      expect((res.runtime.loop.outputs?.count as any).value).toBe(BigInt(cipher.length));
      if (cipher.length > 0) {
        expect(res.runtime.nibbleRol.status).toBe('ok');
        expect(res.logs.map((l) => l.nodeId)).toEqual(['cipher-input', 'loop', 'nibbleRol', 'plaintext-output']);
        const msgs = res.logs.find((l) => l.nodeId === 'loop')!.messages.join('\n');
        expect(msgs).toContain('循环批次开始：遍历数组 / 字节元素');
        expect(msgs).toContain(`第 ${cipher.length} 次循环`);
      } else {
        expect(res.runtime.nibbleRol.status).toBe('idle');
        expect((res.runtime.loop.outputs?.done as any).bytes.length).toBe(0);
      }
    }
    // 示例密文输出应为 flag{abc}
    const res = await executeGraph(parsed.nodes, parsed.edges);
    expect(Buffer.from(outBytes(res.runtime.loop.outputs?.done)).toString('latin1')).toBe('flag{abc}');
    expect(res.runtime['plaintext-output'].status).toBe('ok');
    expect((res.runtime['plaintext-output'].inputs?.in as any).bytes.length).toBe(9);
  });

  it('遍历模式可同步输出“当前索引”，回环值按全部结果数组 / 最后一次结果输出', async () => {
    const build = (doneMode: string) => ({
      nodes: [
        n('src', 'text-input', { mode: 'hex', value: '10 20 30' }),
        n('loop', 'loop-batch', { loopMode: 'items', doneMode, maxIterations: 10, logIterations: false }),
        n('add', 'numeric-calc', { op: 'add', a: '0', b: '1' }),
      ],
      edges: [
        e('e1', 'src', 'out', 'loop', 'in'),
        e('e2', 'loop', 'index', 'add', 'a'),
        // 本测试故意不把循环输出接入循环体，只使用“当前索引”发射边
        e('e3', 'add', 'result', 'loop', 'loop'),
      ],
    });
    const all = build('all');
    const resAll = await executeGraph(all.nodes, all.edges);
    expect(resAll.runtime.loop.status, resAll.runtime.loop.error).toBe('ok');
    const done = resAll.runtime.loop.outputs?.done as any;
    expect(done.kind).toBe('array');
    expect(done.items.map((v: any) => v.value)).toEqual([1n, 2n, 3n]);
    expect((resAll.runtime.loop.outputs?.count as any).value).toBe(3n);
    expect((resAll.runtime.loop.outputs?.index as any).value).toBe(2n);
    expect((resAll.runtime.add.outputs?.result as any).value).toBe(3n); // 最后一轮循环体运行态保留

    const last = build('last');
    const resLast = await executeGraph(last.nodes, last.edges);
    expect((resLast.runtime.loop.outputs?.done as any).value).toBe(3n);
  });

  it('For 模式：反馈开关、全部 / 最后 / 字节拼接完成输出、0 次与上限校验', async () => {
    const make = (feedback: boolean, doneMode: string, count = 3) => ({
      nodes: [
        n('src', 'text-input', { mode: 'number', value: '0' }),
        n('loop', 'loop-batch', { loopMode: 'for', count, feedback, doneMode, maxIterations: 10, logIterations: false }),
        n('add', 'numeric-calc', { op: 'add', a: '0', b: '2' }),
      ],
      edges: [e('e1', 'src', 'out', 'loop', 'in'), e('e2', 'loop', 'loop', 'add', 'a'), e('e3', 'add', 'result', 'loop', 'loop')],
    });
    const f1 = make(true, 'all');
    const r1 = await executeGraph(f1.nodes, f1.edges);
    expect(r1.runtime.loop.status, r1.runtime.loop.error).toBe('ok');
    expect((r1.runtime.loop.outputs?.done as any).items.map((v: any) => v.value)).toEqual([2n, 4n, 6n]);
    expect((r1.runtime.loop.outputs?.count as any).value).toBe(3n);

    const f2 = make(false, 'all');
    const r2 = await executeGraph(f2.nodes, f2.edges);
    expect((r2.runtime.loop.outputs?.done as any).items.map((v: any) => v.value)).toEqual([2n, 2n, 2n]);
    const f3 = make(false, 'last');
    const r3 = await executeGraph(f3.nodes, f3.edges);
    expect((r3.runtime.loop.outputs?.done as any).value).toBe(2n);

    // 字节拼接要求每轮回环结果为字节数组
    const badConcat = make(true, 'concat');
    const r4 = await executeGraph(badConcat.nodes, badConcat.edges);
    expect(r4.runtime.loop.status).toBe('error');
    expect(r4.runtime.loop.error).toContain('字节拼接');
    expect(r4.runtime.loop.error).toContain('不是字节数组');

    // 0 次迭代：last 输出初始输入，all 输出空数组
    const zeroAll = make(true, 'all', 0);
    const r5 = await executeGraph(zeroAll.nodes, zeroAll.edges);
    expect((r5.runtime.loop.outputs?.done as any).kind).toBe('array');
    expect((r5.runtime.loop.outputs?.done as any).items).toEqual([]);
    const zeroLast = make(true, 'last', 0);
    const r6 = await executeGraph(zeroLast.nodes, zeroLast.edges);
    expect(hex(outBytes(r6.runtime.loop.outputs?.done))).toBe('00'); // 初始输入为数字 0 → 字节 [00]

    const over = make(true, 'all', 11);
    const r7 = await executeGraph(over.nodes, over.edges);
    expect(r7.runtime.loop.status).toBe('error');
    expect(r7.runtime.loop.error).toContain('超过最大迭代上限（10）');
  });

  it('While 模式：按索引迭代、变量条件为假直接结束、缺少变量报错与最大迭代上限保护', async () => {
    const body = (loopParams: Params, variables: VariableDef[] = []) => {
      const nodes = [
        n('src', 'text-input', { mode: 'number', value: '0' }),
        n('loop', 'loop-batch', { loopMode: 'while', feedback: true, doneMode: 'all', maxIterations: 10, logIterations: false, ...loopParams }),
        n('add', 'numeric-calc', { op: 'add', a: '0', b: '1' }),
      ];
      const edges = [e('e1', 'src', 'out', 'loop', 'in'), e('e2', 'loop', 'loop', 'add', 'a'), e('e3', 'add', 'result', 'loop', 'loop')];
      return executeGraph(nodes, edges, { variables });
    };
    const r1 = await body({ whileSubject: 'index', whileOperator: 'lt', whileTarget: '3' });
    expect(r1.runtime.loop.status, r1.runtime.loop.error).toBe('ok');
    expect((r1.runtime.loop.outputs?.done as any).items.map((v: any) => v.value)).toEqual([1n, 2n, 3n]);
    expect((r1.runtime.loop.outputs?.count as any).value).toBe(3n);

    // 变量条件 0 > 0 为假 → 0 次
    const r2 = await body(
      { whileSubject: 'variable', whileVariable: 'runFlag', whileOperator: 'gt', whileTarget: '0' },
      [{ name: 'runFlag', type: 'number', scope: 'global', value: '0' }],
    );
    expect(r2.runtime.loop.status, r2.runtime.loop.error).toBe('ok');
    expect((r2.runtime.loop.outputs?.done as any).items).toEqual([]);
    expect((r2.runtime.loop.outputs?.count as any).value).toBe(0n);

    const r3 = await body({ whileSubject: 'variable', whileVariable: 'missingVar', whileOperator: 'gt', whileTarget: '0' });
    expect(r3.runtime.loop.status).toBe('error');
    expect(r3.runtime.loop.error).toContain('While 条件变量 “missingVar” 未定义');

    // 条件永远为真 → 达到 maxIterations 后保护性终止
    const r4 = await body({ whileSubject: 'index', whileOperator: 'lt', whileTarget: '999', maxIterations: 2 });
    expect(r4.runtime.loop.status).toBe('ok');
    expect((r4.runtime.loop.outputs?.count as any).value).toBe(2n);
    expect(r4.runtime.loop.notes?.join(' ')).toContain('已达到最大迭代次数上限 2 并保护性终止');
    expect(r4.logs.find((l) => l.nodeId === 'loop')!.messages.join('\n')).toContain('保护提示');
  });

  it('连线错误：缺少回环输入、循环体为空、循环体外部输入依赖', async () => {
    // 缺少回环输入
    const nodes1 = [
      n('src', 'text-input', { mode: 'hex', value: 'AA' }),
      n('loop', 'loop-batch', {}),
      n('dbg', 'debug-print'),
      n('out', 'output-display'),
    ];
    const edges1 = [e('e1', 'src', 'out', 'loop', 'in'), e('e2', 'loop', 'loop', 'dbg', 'in'), e('e3', 'loop', 'done', 'out', 'in')];
    const r1 = await executeGraph(nodes1, edges1);
    expect(r1.runtime.loop.status).toBe('error');
    expect(r1.runtime.loop.error).toContain('缺少回环输入');
    expect(r1.runtime.out.status).toBe('skipped');

    // 循环体为空：只连了启动输入，没有把循环输出接到任何节点
    const nodes2 = [
      n('src', 'text-input', { mode: 'hex', value: 'AA' }),
      n('loop', 'loop-batch', {}),
      n('out', 'output-display'),
    ];
    const edges2 = [e('e1', 'src', 'out', 'loop', 'in'), e('e2', 'loop', 'done', 'out', 'in')];
    const r2 = await executeGraph(nodes2, edges2);
    expect(r2.runtime.loop.status).toBe('error');
    expect(r2.runtime.loop.error).toContain('循环体为空');
    expect(r2.runtime.out.status).toBe('skipped');

    // 循环体节点输入来自循环体外“有上游依赖”的预计算节点：支持只读捕获注入
    const nodes3 = [
      n('src', 'text-input', { mode: 'hex', value: 'AA' }),
      n('srcConst', 'text-input', { mode: 'hex', value: '0F' }),
      n('prep', 'debug-print', { label: '外部预处理' }),
      n('loop', 'loop-batch', { doneMode: 'concat' }),
      n('andNode', 'bit-and', {}),
    ];
    const edges3 = [
      e('e1', 'src', 'out', 'loop', 'in'),
      e('e2', 'srcConst', 'out', 'prep', 'in'),
      e('e3', 'prep', 'out', 'andNode', 'b'),
      e('e4', 'loop', 'loop', 'andNode', 'a'),
      e('e5', 'andNode', 'out', 'loop', 'loop'),
    ];
    const r3 = await executeGraph(nodes3, edges3);
    expect(r3.runtime.loop.status).toBe('ok');
    expect(r3.runtime.loop.outputs?.done?.kind).toBe('bytes');
    if (r3.runtime.loop.outputs?.done?.kind === 'bytes') {
      expect(Array.from(r3.runtime.loop.outputs.done.bytes)).toEqual([0x0a]);
    }
  });

  it('循环体错误 / 分支未产生回环值会停止循环并保留错误节点状态', async () => {
    // 循环体中节点参数错误
    const nodes1 = [
      n('src', 'text-input', { mode: 'hex', value: '1234' }),
      n('loop', 'loop-batch', { loopMode: 'for', count: 2, doneMode: 'last', maxIterations: 10 }),
      n('ext', 'bit-extract', { start: -1, length: 8 }),
      n('out', 'output-display'),
    ];
    const edges1 = [
      e('e1', 'src', 'out', 'loop', 'in'),
      e('e2', 'loop', 'loop', 'ext', 'data'),
      e('e3', 'ext', 'out', 'loop', 'loop'),
      e('e4', 'loop', 'done', 'out', 'in'),
    ];
    const r1 = await executeGraph(nodes1, edges1);
    expect(r1.runtime.loop.status).toBe('error');
    expect(r1.runtime.loop.error).toContain('循环体节点「位提取」执行失败');
    expect(r1.runtime.loop.error).toContain('起始位');
    expect(r1.runtime.ext.status).toBe('error');
    expect(r1.runtime.out.status).toBe('skipped');

    // 分支未命中导致回环节点被跳过 → 无回环数据
    const nodes2 = [
      n('src', 'text-input', { mode: 'hex', value: '00' }), // 数值 0 > 1 为假
      n('loop', 'loop-batch', { loopMode: 'for', count: 1, doneMode: 'last', maxIterations: 10 }),
      n('cond', 'condition', { mode: 'number', operator: 'gt', target: '1' }),
      n('dbg', 'debug-print'),
    ];
    const edges2 = [
      e('e1', 'src', 'out', 'loop', 'in'),
      e('e2', 'loop', 'loop', 'cond', 'value'),
      e('e3', 'cond', 'true', 'dbg', 'in'),
      e('e4', 'dbg', 'out', 'loop', 'loop'),
    ];
    const r2 = await executeGraph(nodes2, edges2);
    expect(r2.runtime.loop.status).toBe('error');
    expect(r2.runtime.loop.error).toContain('未在回环输入端口产生数据');
    expect(r2.runtime.dbg.status).toBe('skipped');
  });

  it('支持循环体内部再嵌套 n8n 风格循环（主画布嵌套）', async () => {
    const nodes = [
      n('src', 'text-input', { mode: 'number', value: '0' }),
      n('outer', 'loop-batch', { loopMode: 'for', count: 2, feedback: true, doneMode: 'last', maxIterations: 10, logIterations: false }),
      n('inner', 'loop-batch', { loopMode: 'for', count: 2, feedback: true, doneMode: 'last', maxIterations: 10, logIterations: false }),
      n('innerAdd', 'numeric-calc', { op: 'add', a: '0', b: '1' }),
      n('outerAdd', 'numeric-calc', { op: 'add', a: '0', b: '1' }),
      n('out', 'output-display'),
    ];
    const edges = [
      e('e1', 'src', 'out', 'outer', 'in'),
      e('e2', 'outer', 'loop', 'inner', 'in'),
      e('e3', 'inner', 'loop', 'innerAdd', 'a'),
      e('e4', 'innerAdd', 'result', 'inner', 'loop'),
      e('e5', 'inner', 'done', 'outerAdd', 'a'),
      e('e6', 'outerAdd', 'result', 'outer', 'loop'),
      e('e7', 'outer', 'done', 'out', 'in'),
    ];
    const res = await executeGraph(nodes, edges);
    // 外层第 1 轮：0 → 内层 2 轮 (+1,+1)=2 → 外层 +1=3；外层第 2 轮：3 → 内层=5 → 外层 +1=6
    expect(res.runtime.outer.status, res.runtime.outer.error).toBe('ok');
    expect(res.runtime.inner.status, res.runtime.inner.error).toBe('ok');
    expect((res.runtime.outer.outputs?.done as any).value).toBe(6n);
    expect((res.runtime.outer.outputs?.count as any).value).toBe(2n);
    expect((res.runtime.inner.outputs?.count as any).value).toBe(2n);
    expect((res.runtime.outerAdd.outputs?.result as any).value).toBe(6n);
    expect((res.runtime.innerAdd.outputs?.result as any).value).toBe(5n); // 最后一轮嵌套循环体运行态
  });

  it('长循环可实时上报进度并被中断，保留已完成部分结果', async () => {
    const data = Uint8Array.from({ length: 120 }, (_, i) => (i * 7 + 1) & 0xff);
    const nodes = [
      n('src', 'text-input', { mode: 'hex', value: hex(data) }),
      n('loop', 'loop-batch', { loopMode: 'items', doneMode: 'concat', maxIterations: 1000, logIterations: false }),
      n('rol', 'bit-rol', { amount: 4 }),
      n('out', 'output-display'),
    ];
    const edges = [e('e1', 'src', 'out', 'loop', 'in'), e('e2', 'loop', 'loop', 'rol', 'data'), e('e3', 'rol', 'out', 'loop', 'loop'), e('e4', 'loop', 'done', 'out', 'in')];
    const controller = new AbortController();
    const events: any[] = [];
    const res = await executeGraph(nodes, edges, {
      signal: controller.signal,
      onProgress: (nodeId, p) => {
        events.push({ nodeId, ...p });
        if (nodeId === 'loop' && p.ratio !== undefined && p.ratio > 0.3) controller.abort();
      },
    });
    expect(res.cancelled).toBe(true);
    expect(res.runtime.loop.status).toBe('cancelled');
    expect(res.summary.cancelled).toBe(1);
    const done = res.runtime.loop.outputs?.done as any;
    const count = Number((res.runtime.loop.outputs?.count as any).value);
    expect(count).toBeGreaterThan(30);
    expect(count).toBeLessThan(120);
    expect(done.kind).toBe('bytes');
    expect(done.bytes.length).toBe(count);
    expect(hex(done.bytes)).toBe(hex(swap(data.subarray(0, count))));
    expect(res.runtime.out.status).toBe('skipped');
    expect(events.some((ev) => ev.nodeId === 'loop' && ev.iteration > 1)).toBe(true);
    expect(res.logs.find((l) => l.nodeId === 'loop')!.status).toBe('cancelled');
    expect(res.logs.find((l) => l.nodeId === 'loop')!.messages.join('\n')).toContain('已被用户中断');
  });

  it('循环体变量读写：局部 i 可驱动数组取值/写入，全局变量跨轮共享', async () => {
    // 使用“遍历模式”无法同时取整数组；这里用 For 循环 + 反馈，每轮用 i 作为索引把第 i 字节取反
    const nodes = [
      n('src', 'text-input', { mode: 'hex', value: '00 FF 0F F0' }),
      n('loop', 'loop-batch', { loopMode: 'for', count: 4, feedback: true, doneMode: 'last', maxIterations: 10, logIterations: false }),
      n('dbg', 'debug-print', { label: '当前数组透传' }),
      n('getI', 'var-get', { name: 'i', scope: 'local', defaultValue: '' }),
      n('get', 'array-get', { indexDefault: 0 }),
      n('not', 'bit-not'),
      n('set', 'array-set', { indexDefault: 0, valueType: 'number', writeValue: '0' }),
    ];
    const edges = [
      e('e1', 'src', 'out', 'loop', 'in'),
      e('e2', 'loop', 'loop', 'dbg', 'in'),
      e('e3', 'dbg', 'out', 'get', 'array'),
      e('e4', 'dbg', 'out', 'set', 'array'),
      e('e5', 'getI', 'value', 'get', 'index'),
      e('e6', 'getI', 'value', 'set', 'index'),
      e('e7', 'get', 'element', 'not', 'data'),
      e('e8', 'not', 'out', 'set', 'value'),
      e('e9', 'set', 'out', 'loop', 'loop'),
    ];
    const res = await executeGraph(nodes, edges);
    expect(res.runtime.loop.status, res.runtime.loop.error).toBe('ok');
    expect(hex(outBytes(res.runtime.loop.outputs?.done))).toBe('FF00F00F');
    expect((res.runtime.loop.outputs?.count as any).value).toBe(4n);
  });
});

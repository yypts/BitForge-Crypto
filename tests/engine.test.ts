import { describe, expect, it } from 'vitest';
import type { FlowEdge, FlowNode, Params } from '../src/types';
import { bytesToHex } from '../src/lib/bytes';
import { checkConnection, executeGraph, topoOrder } from '../src/lib/engine';
import { EXAMPLE_WORKFLOWS } from '../src/examples';
import { getNodeDef } from '../src/nodes/registry';

function n(id: string, typeId: string, params: Params = {}, y = 0): FlowNode {
  const def = getNodeDef(typeId);
  if (!def) throw new Error(`missing type ${typeId}`);
  return { id, type: 'forge', position: { x: 0, y }, data: { typeId, params: { ...def.defaultParams, ...params } } };
}

function e(id: string, source: string, sourceHandle: string, target: string, targetHandle: string): FlowEdge {
  return { id, source, sourceHandle, target, targetHandle, type: 'data' };
}

function bytesOf(v: any): Uint8Array {
  if (!v || v.kind !== 'bytes') throw new Error('expected bytes');
  return v.bytes;
}

describe('内置示例工作流', () => {
  it('全部示例都能无错误执行完毕', async () => {
    for (const ex of EXAMPLE_WORKFLOWS) {
      const { nodes, edges } = ex.build();
      const res = await executeGraph(nodes, edges);
      expect(res.summary.total, ex.name).toBe(nodes.length);
      expect(res.summary.ok, `${ex.name}: ${JSON.stringify(res.logs.filter((l) => l.status !== 'ok'))}`).toBe(nodes.length);
      expect(res.summary.error, ex.name).toBe(0);
      expect(res.summary.skipped, ex.name).toBe(0);
      expect(res.logs.length).toBe(nodes.length);
    }
  });

  it('位操作示例的计算结果与高亮元数据正确', async () => {
    const ex = EXAMPLE_WORKFLOWS.find((x) => x.id === 'bit-demo')!;
    const { nodes, edges } = ex.build();
    const res = await executeGraph(nodes, edges);
    expect(bytesToHex(bytesOf(res.runtime.extract.outputs?.out))).toBe('DBEE');
    expect(bytesToHex(bytesOf(res.runtime.and.outputs?.out))).toBe('00000E0F');
    const viewAndIn: any = res.runtime['view-and'].inputs?.in;
    expect(bytesToHex(viewAndIn.meta.highlightMask)).toBe('00000F0F');
    const viewExtractIn: any = res.runtime['view-extract'].inputs?.in;
    expect(viewExtractIn.meta.highlightRanges).toEqual([expect.objectContaining({ start: 0, length: 16 })]);
    const logTitles = res.logs.map((l) => l.title);
    expect(logTitles).toContain('提取 bit 4..19');
    expect(logTitles.indexOf('提取 bit 4..19')).toBeLessThan(logTitles.indexOf('提取结果可视化'));
  });

  it('CTF 解析示例输出结构体字段与转换后的 16 进制', async () => {
    const ex = EXAMPLE_WORKFLOWS.find((x) => x.id === 'ctf-parse')!;
    const { nodes, edges } = ex.build();
    const res = await executeGraph(nodes, edges);
    const jsonOut: any = res.runtime.struct.outputs?.json;
    expect(JSON.parse(jsonOut.text)).toMatchObject({ magic: '50 4B 03 04', version: '2', length: '42', enabled: true, tag: 'FLAG{' });
    const endianOut = res.runtime.endian.outputs?.out;
    expect(bytesToHex(bytesOf(endianOut))).toBe('7B47414C');
    // 输出显示节点拿到字节输入
    const shownIn: any = res.runtime.shown.inputs?.in;
    expect(shownIn.kind).toBe('bytes');
  });

  it('AES 示例完成加密再解密回环', async () => {
    const ex = EXAMPLE_WORKFLOWS.find((x) => x.id === 'crypto-aes')!;
    const { nodes, edges } = ex.build();
    const res = await executeGraph(nodes, edges);
    const plainBytes = bytesOf(res.runtime.utf8enc.outputs?.out);
    const decBytes = bytesOf(res.runtime.dec.outputs?.out);
    expect(bytesToHex(decBytes)).toBe(bytesToHex(plainBytes));
    const shown: any = res.runtime.shown.inputs?.in;
    expect(shown.kind).toBe('string');
    expect(shown.text).toBe('BitForge 加密演示 · 完全本地');
  });
});

describe('流程控制与错误传播', () => {
  it('条件分支只激活命中的路径，未命中路径的下游被跳过', async () => {
    const nodes = [
      n('in', 'text-input', { mode: 'hex', value: '05' }),
      n('cond', 'condition', { mode: 'number', operator: 'gt', target: '3' }, 100),
      n('dbgT', 'debug-print', { label: '真分支' }, 200),
      n('dbgF', 'debug-print', { label: '假分支' }, 300),
      n('out', 'output-display', {}, 400),
    ];
    const edges = [
      e('e1', 'in', 'out', 'cond', 'value'),
      e('e2', 'cond', 'true', 'dbgT', 'in'),
      e('e3', 'cond', 'false', 'dbgF', 'in'),
      e('e4', 'dbgF', 'out', 'out', 'in'),
    ];
    const r1 = await executeGraph(nodes, edges);
    expect(r1.runtime.in.status).toBe('ok');
    expect(r1.runtime.cond.status).toBe('ok');
    expect(r1.runtime.dbgT.status).toBe('ok');
    expect(r1.runtime.dbgF.status).toBe('skipped');
    expect(r1.runtime.out.status).toBe('skipped');
    expect(r1.summary).toMatchObject({ ok: 3, skipped: 2, error: 0, paused: 0 });
    expect(bytesToHex(bytesOf(r1.runtime.dbgT.inputs?.in))).toBe('05');
    expect(r1.runtime.cond.outputs?.false).toBeUndefined();

    // 改为 1 > 3 为假：走假分支
    const nodes2 = nodes.map((x) => (x.id === 'in' ? n('in', 'text-input', { mode: 'hex', value: '01' }) : x));
    const r2 = await executeGraph(nodes2, edges);
    expect(r2.runtime.dbgT.status).toBe('skipped');
    expect(r2.runtime.dbgF.status).toBe('ok');
    expect(r2.runtime.out.status).toBe('ok');
    expect(bytesToHex(bytesOf(r2.runtime.out.inputs?.in))).toBe('01');
    expect(r2.summary).toMatchObject({ ok: 4, skipped: 1, error: 0 });
  });

  it('断点暂停下游，继续后放行；禁用断点则直接透传', async () => {
    const nodes = [n('in', 'text-input', { mode: 'hex', value: 'CAFE' }), n('bp', 'breakpoint', { enabled: true, note: '检查' }), n('dbg', 'debug-print', { label: '下游' }), n('out', 'output-display')];
    const edges = [e('e1', 'in', 'out', 'bp', 'in'), e('e2', 'bp', 'out', 'dbg', 'in'), e('e3', 'dbg', 'out', 'out', 'in')];
    const r1 = await executeGraph(nodes, edges);
    expect(r1.runtime.bp.status).toBe('paused');
    expect(bytesToHex(bytesOf(r1.runtime.bp.outputs?.out))).toBe('CAFE');
    expect(bytesToHex(bytesOf(r1.runtime.bp.pendingOutputs?.out))).toBe('CAFE');
    expect(r1.runtime.dbg.status).toBe('skipped');
    expect(r1.runtime.out.status).toBe('skipped');
    expect(r1.summary).toMatchObject({ paused: 1, ok: 1, skipped: 2 });
    const bpLog = r1.logs.find((l) => l.nodeId === 'bp')!;
    expect(bpLog.status).toBe('paused');
    expect(bpLog.messages.some((m) => m.includes('命中断点'))).toBe(true);

    const r2 = await executeGraph(nodes, edges, { resumed: new Set(['bp']) });
    expect(r2.runtime.bp.status).toBe('ok');
    expect(r2.runtime.dbg.status).toBe('ok');
    expect(r2.runtime.out.status).toBe('ok');
    expect(bytesToHex(bytesOf(r2.runtime.out.inputs?.in))).toBe('CAFE');
    expect(r2.summary).toMatchObject({ paused: 0, ok: 4 });

    const nodesDisabled = nodes.map((x) => (x.id === 'bp' ? n('bp', 'breakpoint', { enabled: false, note: '检查' }) : x));
    const r3 = await executeGraph(nodesDisabled, edges);
    expect(r3.runtime.bp.status).toBe('ok');
    expect(r3.runtime.out.status).toBe('ok');
    expect(r3.summary.paused).toBe(0);
  });

  it('循环依赖节点报错，其余节点不受影响', async () => {
    const nodes = [n('good', 'text-input', { mode: 'text', value: 'ok' }), n('a', 'debug-print', {}, 100), n('b', 'debug-print', {}, 200)];
    const edges = [e('e1', 'a', 'out', 'b', 'in'), e('e2', 'b', 'out', 'a', 'in')];
    const res = await executeGraph(nodes, edges);
    expect(res.runtime.good.status).toBe('ok');
    expect(res.runtime.a.status).toBe('error');
    expect(res.runtime.b.status).toBe('error');
    expect(res.runtime.a.error).toContain('循环依赖');
    expect(res.summary).toMatchObject({ ok: 1, error: 2 });
    const { order, cyclic } = topoOrder(nodes, edges);
    expect(order).toEqual(['good']);
    expect(cyclic.sort()).toEqual(['a', 'b']);
  });

  it('缺少必填输入、参数非法与上游失败都会给出明确中文错误并阻断下游', async () => {
    const r1 = await executeGraph([n('dbg', 'debug-print')], []);
    expect(r1.runtime.dbg.status).toBe('error');
    expect(r1.runtime.dbg.error).toContain('缺少必填输入：输入');

    const nodes = [n('in', 'text-input', { mode: 'hex', value: '1234' }), n('ext', 'bit-extract', { start: -1, length: 8 }), n('dbg', 'debug-print'), n('bp', 'breakpoint')];
    const edges = [e('e1', 'in', 'out', 'ext', 'data'), e('e2', 'ext', 'out', 'dbg', 'in')];
    const r2 = await executeGraph(nodes, edges);
    expect(r2.runtime.ext.status).toBe('error');
    expect(r2.runtime.ext.error).toContain('起始位');
    expect(r2.runtime.dbg.status).toBe('skipped');
    expect(r2.runtime.bp.status).toBe('error'); // 未连接输入
    expect(r2.summary.error).toBe(2);
  });

  it('运行时检测动态端口类型不匹配', async () => {
    // 强制连接：文本输入（字节）→ Hex 编解码的 Hex 文本输入（字符串）
    const nodes = [n('in', 'text-input', { mode: 'hex', value: 'DEAD' }), n('hex', 'hex-codec', { mode: 'hex-to-bytes' })];
    const forced = [e('e1', 'in', 'out', 'hex', 'in')];
    const r1 = await executeGraph(nodes, forced);
    expect(r1.runtime.hex.status).toBe('error');
    expect(r1.runtime.hex.error).toContain('类型不匹配');
    // 切换模式后端口类型变化，同一连线变为合法
    const nodes2 = [nodes[0], n('hex', 'hex-codec', { mode: 'bytes-to-hex' })];
    const r2 = await executeGraph(nodes2, forced);
    expect(r2.runtime.hex.status).toBe('ok');
    expect((r2.runtime.hex.outputs?.out as any).text).toBe('DEAD');
  });

  it('checkConnection 校验类型、重复输入、自连与非法端口', () => {
    const nodes = [n('in', 'text-input', { mode: 'hex', value: 'DEAD' }), n('utf8', 'utf8-codec', { mode: 'encode' }), n('hex', 'hex-codec', { mode: 'bytes-to-hex' })];
    // 字节 → 字符串（UTF-8 编码输入）不匹配
    const bad = checkConnection(nodes, [], { source: 'in', sourceHandle: 'out', target: 'utf8', targetHandle: 'in' });
    expect(bad.ok).toBe(false);
    expect(bad.reason).toContain('类型不匹配');
    expect(bad).toMatchObject({ sourceType: 'bytes', targetType: 'string' });
    // 字节 → 字节合法
    const ok = checkConnection(nodes, [], { source: 'in', sourceHandle: 'out', target: 'hex', targetHandle: 'in' });
    expect(ok.ok).toBe(true);
    expect(ok.sourceType).toBe('bytes');
    // 自连
    expect(checkConnection(nodes, [], { source: 'hex', sourceHandle: 'out', target: 'hex', targetHandle: 'in' }).ok).toBe(false);
    // 非法端口
    expect(checkConnection(nodes, [], { source: 'in', sourceHandle: 'nope', target: 'hex', targetHandle: 'in' }).ok).toBe(false);
    // 同一输入端口已占用
    const existing = [e('e1', 'in', 'out', 'hex', 'in')];
    const dup = checkConnection(nodes, existing, { source: 'in', sourceHandle: 'out', target: 'hex', targetHandle: 'in' });
    expect(dup.ok).toBe(false);
    expect(dup.reason).toContain('已经连接');
    // 任意类型端口可接受任何类型：output-display
    const nodesAny = [n('in', 'text-input', { mode: 'text', value: 'hi' }), n('disp', 'output-display')];
    expect(checkConnection(nodesAny, [], { source: 'in', sourceHandle: 'out', target: 'disp', targetHandle: 'in' }).ok).toBe(true);
  });

  it('异步节点（PBKDF2）可正常参与执行', async () => {
    const nodes = [n('kdf', 'pbkdf2', { password: 'password', saltEncoding: 'text', salt: 'salt', iterations: 1, length: 16, hash: 'SHA-256' }), n('disp', 'output-display')];
    const edges = [e('e1', 'kdf', 'hex', 'disp', 'in')];
    const res = await executeGraph(nodes, edges);
    expect(res.runtime.kdf.status).toBe('ok');
    expect((res.runtime.disp.inputs?.in as any).text).toBe('120fb6cffcf8b32c43e7225256c4f837');
    expect(res.runtime.disp.status).toBe('ok');
  });
});

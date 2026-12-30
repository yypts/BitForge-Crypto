import { describe, expect, it } from 'vitest';
import type { FlowEdge, FlowNode, Params, PortValue, SubflowDef, VariableDef } from '../src/types';
import { getNodeDef } from '../src/nodes/registry';
import { executeGraph } from '../src/lib/engine';
import { bytesValue, numberValue, stringValue } from '../src/lib/values';
import { hx, hex, runDirect } from './new-helpers';

function n(id: string, typeId: string, params: Params = {}, x = 0, y = 0): FlowNode {
  const def = getNodeDef(typeId);
  if (!def) throw new Error(`missing type ${typeId}`);
  return { id, type: 'forge', position: { x, y }, data: { typeId, params: { ...def.defaultParams, ...params } } };
}
function e(id: string, source: string, sourceHandle: string, target: string, targetHandle: string): FlowEdge {
  return { id, source, sourceHandle, target, targetHandle, type: 'data' };
}
function sf(
  id: string,
  name: string,
  nodes: FlowNode[],
  edges: FlowEdge[],
  inputs: SubflowDef['inputs'] = [],
  outputs: SubflowDef['outputs'] = [],
): SubflowDef {
  return { id, name, nodes, edges, inputs, outputs, createdAt: 1, updatedAt: 1 };
}
function outBytes(v: any): Uint8Array {
  if (!v || v.kind !== 'bytes') throw new Error('expected bytes');
  return v.bytes;
}
function snapshot(v: PortValue | undefined): any {
  if (!v) return v;
  if (v.kind === 'bytes') return { kind: v.kind, hex: hex(v.bytes) };
  if (v.kind === 'string') return { kind: v.kind, text: v.text };
  if (v.kind === 'number') return { kind: v.kind, value: v.value };
  if (v.kind === 'boolean') return { kind: v.kind, value: v.value };
  return { kind: v.kind, items: v.items.map(snapshot) };
}

describe('变量节点（直接执行）', () => {
  it('变量设置与读取：类型解析、输入覆盖、作用域回退与默认值', async () => {
    const setNum = await runDirect('var-set', { name: 'counter', scope: 'global', varType: 'number', value: '0x10' });
    expect(snapshot(setNum.store.global.get('counter'))).toEqual({ kind: 'number', value: 16n });
    expect(snapshot(setNum.out.value)).toEqual({ kind: 'number', value: 16n });
    const setBytes = await runDirect('var-set', { name: 'buf', scope: 'local', varType: 'bytes', value: 'DE AD' });
    expect(snapshot(setBytes.store.locals[0].get('buf'))).toEqual({ kind: 'bytes', hex: 'DEAD' });
    const setBool = await runDirect('var-set', { name: 'flag', varType: 'boolean', value: 'true' });
    expect(snapshot(setBool.out.value)).toEqual({ kind: 'boolean', value: true });
    const setOverride = await runDirect('var-set', { name: 'x', varType: 'number', value: '1' }, { value: stringValue('来自端口') });
    expect(snapshot(setOverride.out.value)).toEqual({ kind: 'string', text: '来自端口' });
    await expect(runDirect('var-set', { name: '1bad', varType: 'number', value: '1' })).rejects.toThrow(/变量名.*不合法/);
    await expect(runDirect('var-set', { name: 'x', varType: 'number', value: 'abc' })).rejects.toThrow(/无法解析为数字/);
    await expect(runDirect('var-set', { name: 'x', varType: 'bytes', value: 'ZZ' })).rejects.toThrow(/无法解析为 Hex/);

    const got = await runDirect('var-get', { name: 'g', scope: 'local', defaultValue: '' }, {}, { seed: { g: numberValue(42n) } });
    expect(snapshot(got.out.value)).toEqual({ kind: 'number', value: 42n });
    expect(got.logs[0]).toContain('读取局部变量 g = 42');
    const gotGlobal = await runDirect('var-get', { name: 'g', scope: 'global', defaultValue: '' }, {}, { seed: { g: stringValue('hi') } });
    expect(snapshot(gotGlobal.out.value)).toEqual({ kind: 'string', text: 'hi' });
    const fallback = await runDirect('var-get', { name: 'missing', scope: 'local', defaultType: 'number', defaultValue: '7' });
    expect(snapshot(fallback.out.value)).toEqual({ kind: 'number', value: 7n });
    expect(fallback.logs[0]).toContain('使用默认值');
    await expect(runDirect('var-get', { name: 'missing', scope: 'local', defaultValue: '' })).rejects.toThrow(/变量 “missing” 未定义/);
  });

  it('变量运算：加 / 减 / 乘 / 整除 / 取模 / 自增 / 自减与错误', async () => {
    const seed = { counter: numberValue(10n) };
    const inc = await runDirect('var-op', { name: 'counter', scope: 'global', op: 'inc' }, {}, { seed });
    expect(snapshot(inc.out.value)).toEqual({ kind: 'number', value: 11n });
    expect(snapshot(inc.out.previous)).toEqual({ kind: 'number', value: 10n });
    const add = await runDirect('var-op', { name: 'counter', scope: 'global', op: 'add', operandType: 'number', operand: '5' }, {}, { seed });
    expect(snapshot(add.out.value)).toEqual({ kind: 'number', value: 15n });
    const sub = await runDirect('var-op', { name: 'counter', scope: 'global', op: 'sub', operandType: 'number', operand: '3' }, {}, { seed });
    expect(snapshot(sub.out.value)).toEqual({ kind: 'number', value: 7n });
    const mul = await runDirect('var-op', { name: 'counter', scope: 'global', op: 'mul', operandType: 'number', operand: '3' }, {}, { seed });
    expect(snapshot(mul.out.value)).toEqual({ kind: 'number', value: 30n });
    const div = await runDirect('var-op', { name: 'counter', scope: 'global', op: 'div', operandType: 'number', operand: '3' }, {}, { seed });
    expect(snapshot(div.out.value)).toEqual({ kind: 'number', value: 3n });
    const mod = await runDirect('var-op', { name: 'counter', scope: 'global', op: 'mod', operandType: 'number', operand: '3' }, {}, { seed });
    expect(snapshot(mod.out.value)).toEqual({ kind: 'number', value: 1n });
    const dec = await runDirect('var-op', { name: 'counter', scope: 'global', op: 'dec' }, {}, { seed });
    expect(snapshot(dec.out.value)).toEqual({ kind: 'number', value: 9n });
    // 操作数端口优先于参数
    const fromInput = await runDirect('var-op', { name: 'counter', scope: 'global', op: 'add', operand: '100' }, { operand: bytesValue(hx('02')) }, { seed });
    expect(snapshot(fromInput.out.value)).toEqual({ kind: 'number', value: 12n });
    await expect(runDirect('var-op', { name: 'missing', scope: 'global', op: 'inc' })).rejects.toThrow(/未定义/);
    await expect(runDirect('var-op', { name: 'counter', scope: 'global', op: 'div', operand: '0' }, {}, { seed })).rejects.toThrow(/除数不能为 0/);
    await expect(runDirect('var-op', { name: 'counter', scope: 'global', op: 'mod', operand: '0' }, {}, { seed })).rejects.toThrow(/模数不能为 0/);
    await expect(runDirect('var-op', { name: 'counter', scope: 'global', op: 'inc' }, {}, { seed: { counter: numberValue(1.5) } })).rejects.toThrow(/不是整数/);
  });

  it('变量拼接：字符串拼接、字节数组拼接与混合类型文本化', async () => {
    const s1 = await runDirect('var-concat', { name: 'msg', scope: 'global', operandType: 'string', operand: ' World' }, {}, { seed: { msg: stringValue('Hello') } });
    expect(snapshot(s1.out.value)).toEqual({ kind: 'string', text: 'Hello World' });
    const b1 = await runDirect('var-concat', { name: 'buf', scope: 'global', operandType: 'bytes', operand: 'BEEF' }, {}, { seed: { buf: bytesValue(hx('DEAD')) } });
    expect(snapshot(b1.out.value)).toEqual({ kind: 'bytes', hex: 'DEADBEEF' });
    const mixed = await runDirect('var-concat', { name: 'msg', scope: 'global', operandType: 'bytes', operand: 'FF' }, {}, { seed: { msg: stringValue('X=') } });
    expect(snapshot(mixed.out.value)).toEqual({ kind: 'string', text: 'X=FF' });
    const fromInput = await runDirect('var-concat', { name: 'buf', scope: 'global', operandType: 'string', operand: 'x' }, { operand: bytesValue(hx('01')) }, { seed: { buf: bytesValue(hx('FF')) } });
    expect(snapshot(fromInput.out.value)).toEqual({ kind: 'bytes', hex: 'FF01' });
    await expect(runDirect('var-concat', { name: 'nope', scope: 'global', operand: 'x' })).rejects.toThrow(/未定义/);
  });

  it('变量比较：输出布尔结果并覆盖等于 / 大小比较', async () => {
    const seed = { counter: numberValue(5n), name: stringValue('beta'), ok: { kind: 'boolean', value: true } as PortValue };
    const eq = await runDirect('var-compare', { name: 'counter', scope: 'global', operator: 'eq', operandType: 'number', operand: '5' }, {}, { seed });
    expect(snapshot(eq.out.result)).toEqual({ kind: 'boolean', value: true });
    expect(eq.out.result?.kind).toBe('boolean');
    const lt = await runDirect('var-compare', { name: 'counter', scope: 'global', operator: 'lt', operandType: 'number', operand: '6' }, {}, { seed });
    expect(snapshot(lt.out.result)).toEqual({ kind: 'boolean', value: true });
    const gt = await runDirect('var-compare', { name: 'counter', scope: 'global', operator: 'gt', operandType: 'number', operand: '5' }, {}, { seed });
    expect(snapshot(gt.out.result)).toEqual({ kind: 'boolean', value: false });
    const ne = await runDirect('var-compare', { name: 'counter', scope: 'global', operator: 'ne', operandType: 'number', operand: '5' }, {}, { seed });
    expect(snapshot(ne.out.result)).toEqual({ kind: 'boolean', value: false });
    const strCmp = await runDirect('var-compare', { name: 'name', scope: 'global', operator: 'lt', operandType: 'string', operand: 'gamma' }, {}, { seed });
    expect(snapshot(strCmp.out.result)).toEqual({ kind: 'boolean', value: true });
    const boolCmp = await runDirect('var-compare', { name: 'ok', scope: 'global', operator: 'eq', operandType: 'boolean', operand: 'true' }, {}, { seed });
    expect(snapshot(boolCmp.out.result)).toEqual({ kind: 'boolean', value: true });
    const fromInput = await runDirect('var-compare', { name: 'counter', scope: 'global', operator: 'gte', operandType: 'number', operand: '0' }, { operand: numberValue(5n) }, { seed });
    expect(snapshot(fromInput.out.result)).toEqual({ kind: 'boolean', value: true });
    await expect(runDirect('var-compare', { name: 'none', scope: 'global', operand: '1' })).rejects.toThrow(/未定义/);
  });
});

describe('变量顺序与作用域（引擎）', () => {
  it('无连线时由变量依赖决定顺序：先写后读，读改写按位置累加', async () => {
    const variables: VariableDef[] = [
      { name: 'counter', type: 'number', scope: 'global', value: '0' },
      { name: 'note', type: 'string', scope: 'global', value: 'hi' },
    ];
    const nodes = [
      // 纯读者故意放在最上方（y 最小），验证虚拟依赖使其后执行
      n('getCounter', 'var-get', { name: 'counter', scope: 'local', defaultValue: '' }, 0, 0),
      n('getNote', 'var-get', { name: 'note', scope: 'local', defaultValue: '' }, 200, 0),
      n('set', 'var-set', { name: 'counter', scope: 'global', varType: 'number', value: '2' }, 0, 100),
      n('opAdd', 'var-op', { name: 'counter', scope: 'global', op: 'add', operandType: 'number', operand: '3' }, 0, 200),
      n('opInc', 'var-op', { name: 'counter', scope: 'global', op: 'inc' }, 0, 300),
      n('cat', 'var-concat', { name: 'note', scope: 'global', operandType: 'string', operand: '!' }, 200, 200),
    ];
    const res = await executeGraph(nodes, [], { variables });
    for (const l of res.logs) expect(l.status, `${l.title}: ${l.error}`).toBe('ok');
    expect(snapshot(res.runtime.getCounter.outputs?.value)).toEqual({ kind: 'number', value: 6n });
    expect(snapshot(res.runtime.getNote.outputs?.value)).toEqual({ kind: 'string', text: 'hi!' });
    expect(snapshot(res.variables.global.counter)).toEqual({ kind: 'number', value: 6n });
    expect(snapshot(res.variables.global.note)).toEqual({ kind: 'string', text: 'hi!' });
    const titles = res.logs.map((l) => l.title);
    expect(titles.indexOf('变量设置')).toBeLessThan(titles.indexOf('变量读取'));
  });

  it('全局变量跨节点共享，顶层局部变量单独保留在 variables.local', async () => {
    const nodes = [
      n('setG', 'var-set', { name: 'g', scope: 'global', varType: 'string', value: '全局' }, 0, 0),
      n('setL', 'var-set', { name: 'l', scope: 'local', varType: 'string', value: '局部' }, 0, 100),
      n('getG', 'var-get', { name: 'g', scope: 'local', defaultValue: '' }, 200, 0),
      n('getL', 'var-get', { name: 'l', scope: 'local', defaultValue: '' }, 200, 100),
    ];
    const res = await executeGraph(nodes, []);
    expect(snapshot(res.runtime.getG.outputs?.value)).toEqual({ kind: 'string', text: '全局' });
    expect(snapshot(res.runtime.getL.outputs?.value)).toEqual({ kind: 'string', text: '局部' });
    expect(snapshot(res.variables.global.g)).toEqual({ kind: 'string', text: '全局' });
    expect(snapshot(res.variables.local.l)).toEqual({ kind: 'string', text: '局部' });
    expect(res.variables.global.l).toBeUndefined();
    // 变量定义中的局部变量在运行开始时初始化
    const res2 = await executeGraph([n('get', 'var-get', { name: 'seed', scope: 'local', defaultValue: '' })], [], {
      variables: [{ name: 'seed', type: 'number', scope: 'local', value: '9' }],
    });
    expect(snapshot(res2.runtime.get.outputs?.value)).toEqual({ kind: 'number', value: 9n });
    expect(snapshot(res2.variables.local.seed)).toEqual({ kind: 'number', value: 9n });
  });

  it('重复变量定义与非法初始值会给出中文错误', async () => {
    await expect(
      executeGraph([], [], {
        variables: [
          { name: 'x', type: 'number', scope: 'global', value: '1' },
          { name: 'x', type: 'number', scope: 'global', value: '2' },
        ],
      }),
    ).rejects.toThrow(/变量定义重复：全局变量 “x”/);
    await expect(executeGraph([], [], { variables: [{ name: 'x', type: 'number', scope: 'global', value: 'abc' }] })).rejects.toThrow(/无法解析为数字/);
    await expect(executeGraph([], [], { variables: [{ name: '', type: 'string', scope: 'global', value: '' }] })).rejects.toThrow(/空变量名/);
  });

  it('子工作流中的局部变量隔离、全局变量共享，外部读取依赖子工作流写者', async () => {
    const temp = sf(
      'sf-temp',
      '局部与全局测试',
      [
        n('setLocal', 'var-set', { name: 'temp', scope: 'local', varType: 'number', value: '99' }),
        n('getLocal', 'var-get', { name: 'temp', scope: 'local', defaultValue: '' }, 0, 100),
        n('setGlobal', 'var-set', { name: 'g', scope: 'global', varType: 'number', value: '7' }, 0, 200),
      ],
      [],
      [],
      [{ id: 'out', label: '局部值', type: 'number', internalNodeId: 'getLocal', internalHandle: 'value' }],
    );
    // 外部 getTemp 放在最上方：没有虚拟依赖时会先执行并因未定义报错，这里仍应报错（局部变量已随子工作流结束销毁）
    const nodes = [
      { id: 'sf', type: 'forge' as const, position: { x: 0, y: 100 }, data: { typeId: 'subflow:sf-temp', params: {} } },
      n('getTemp', 'var-get', { name: 'temp', scope: 'local', defaultValue: '' }, 0, 0),
      n('getG', 'var-get', { name: 'g', scope: 'local', defaultValue: '-' }, 200, 0),
    ];
    const res = await executeGraph(nodes, [], { subflows: [temp] });
    expect(res.runtime.sf.status).toBe('ok');
    expect(snapshot(res.runtime.sf.outputs?.out)).toEqual({ kind: 'number', value: 99n });
    expect(res.runtime.getTemp.status).toBe('error');
    expect(res.runtime.getTemp.error).toContain('变量 “temp” 未定义');
    // getG 依赖通配写者（子工作流），即使位于上方也应在子工作流之后执行并读到 7
    expect(res.runtime.getG.status).toBe('ok');
    expect(snapshot(res.runtime.getG.outputs?.value)).toEqual({ kind: 'number', value: 7n });
    expect(snapshot(res.variables.global.g)).toEqual({ kind: 'number', value: 7n });
    expect(res.variables.global.temp).toBeUndefined();
  });
});

describe('循环节点', () => {
  it('For 内置增量：反馈、全部结果数组、最后结果、计数 0 与输入端口', async () => {
    const all = await runDirect('loop', { loopType: 'for', count: 4, bodySource: 'increment', feedback: true, outputMode: 'all', initial: '0', logIterations: true });
    expect((all.out.result as any).kind).toBe('array');
    expect((all.out.result as any).items.map((v: any) => v.value)).toEqual([1n, 2n, 3n, 4n]);
    expect((all.out.iterations as any).value).toBe(4n);
    expect((all.out.history as any).text.split('\n').length).toBe(4);
    expect(all.progress[all.progress.length - 1].iteration).toBe(4);
    expect(all.logs.join('\n')).toContain('第 4 次迭代 / 4');
    expect(all.notes[0]).toContain('实际执行 4 次迭代');

    const last = await runDirect('loop', { loopType: 'for', count: 3, bodySource: 'increment', feedback: true, outputMode: 'last', initial: '5' });
    expect(snapshot(last.out.result)).toEqual({ kind: 'number', value: 8n });

    const noFeedback = await runDirect('loop', { loopType: 'for', count: 3, bodySource: 'increment', feedback: false, outputMode: 'all', initial: '10' });
    expect((noFeedback.out.result as any).items.map((v: any) => v.value)).toEqual([11n, 11n, 11n]);

    const counter = await runDirect('loop', { loopType: 'for', count: 3, bodySource: 'counter', outputMode: 'all' });
    expect((counter.out.result as any).items.map((v: any) => v.value)).toEqual([1n, 2n, 3n]);

    const zero = await runDirect('loop', { loopType: 'for', count: 0, bodySource: 'increment', outputMode: 'all', initial: '0' });
    expect((zero.out.result as any).kind).toBe('array');
    expect((zero.out.result as any).items).toEqual([]);
    const zeroLast = await runDirect('loop', { loopType: 'for', count: 0, bodySource: 'increment', outputMode: 'last', initial: '7' });
    expect(snapshot(zeroLast.out.result)).toEqual({ kind: 'number', value: 7n });

    const fromInput = await runDirect('loop', { loopType: 'for', count: 2, bodySource: 'increment', feedback: true, outputMode: 'last', initial: '0' }, { in: numberValue(100n) });
    expect(snapshot(fromInput.out.result)).toEqual({ kind: 'number', value: 102n });

    await expect(runDirect('loop', { loopType: 'for', count: 10, maxIterations: 3, bodySource: 'counter' })).rejects.toThrow(/超过最大迭代上限（3）/);
    await expect(runDirect('loop', { loopType: 'for', count: -1, bodySource: 'counter' })).rejects.toThrow(/不能为负数/);
  });

  it('While 循环：基于索引与基于变量（子工作流更新全局变量）以及最大迭代上限保护', async () => {
    const byIndex = await runDirect('loop', { loopType: 'while', whileSubject: 'index', whileOperator: 'lt', whileTarget: '4', maxIterations: 100, bodySource: 'counter', outputMode: 'all' });
    expect((byIndex.out.result as any).items.map((v: any) => v.value)).toEqual([1n, 2n, 3n, 4n]);
    expect((byIndex.out.iterations as any).value).toBe(4n);
    expect(byIndex.logs.join('\n')).toContain('While 条件判断');

    // 循环体子工作流：对全局变量 n 自增并输出新值
    const incN = sf(
      'sf-inc-n',
      '递增全局计数器 n',
      [n('op', 'var-op', { name: 'n', scope: 'global', op: 'inc' })],
      [],
      [],
      [{ id: 'out', label: 'n 的新值', type: 'number', internalNodeId: 'op', internalHandle: 'value' }],
    );
    const variables: VariableDef[] = [{ name: 'n', type: 'number', scope: 'global', value: '0' }];
    const loop = n('loop', 'loop', {
      loopType: 'while',
      whileSubject: 'variable',
      whileVariable: 'n',
      whileOperator: 'lt',
      whileTarget: '5',
      maxIterations: 50,
      bodySource: 'subflow',
      bodySubflow: 'sf-inc-n',
      feedback: false,
      outputMode: 'all',
    });
    const res = await executeGraph([loop], [], { subflows: [incN], variables });
    expect(res.runtime.loop.status, res.runtime.loop.error).toBe('ok');
    expect((res.runtime.loop.outputs?.result as any).items.map((v: any) => v.value)).toEqual([1n, 2n, 3n, 4n, 5n]);
    expect((res.runtime.loop.outputs?.iterations as any).value).toBe(5n);
    expect(snapshot(res.variables.global.n)).toEqual({ kind: 'number', value: 5n });
    expect(res.runtime.loop.notes?.join(' ')).toContain('While 循环（条件 n < 5）');

    // 条件永远为真：达到最大迭代上限后保护性终止
    const loopInfinite = n('loop', 'loop', {
      loopType: 'while',
      whileSubject: 'index',
      whileOperator: 'lt',
      whileTarget: '999',
      maxIterations: 3,
      bodySource: 'counter',
      outputMode: 'all',
    });
    const res2 = await executeGraph([loopInfinite], []);
    expect(res2.runtime.loop.status).toBe('ok');
    expect((res2.runtime.loop.outputs?.iterations as any).value).toBe(3n);
    expect(res2.runtime.loop.notes?.join(' ')).toContain('已达到最大迭代次数上限 3 并保护性终止');
    expect(res2.logs[0].messages.join('\n')).toContain('保护提示');

    // While 条件变量未定义
    const missing = await executeGraph([n('loop', 'loop', { loopType: 'while', whileSubject: 'variable', whileVariable: 'noSuchVar', whileOperator: 'lt', whileTarget: '3', bodySource: 'counter' })], []);
    expect(missing.runtime.loop.status).toBe('error');
    expect(missing.runtime.loop.error).toContain('While 条件变量 “noSuchVar” 未定义');
  });

  it('While 条件变量依赖顶层显式写者：即使循环节点位于画布上方也先执行变量设置', async () => {
    const nodes = [
      n('loop', 'loop', { loopType: 'while', whileSubject: 'variable', whileVariable: 'condVar', whileOperator: 'lt', whileTarget: '3', maxIterations: 10, bodySource: 'counter', outputMode: 'last' }, 0, 0),
      n('set', 'var-set', { name: 'condVar', scope: 'global', varType: 'number', value: '3' }, 0, 200),
    ];
    const res = await executeGraph(nodes, [], { variables: [{ name: 'condVar', type: 'number', scope: 'global', value: '0' }] });
    expect(res.runtime.set.status).toBe('ok');
    expect(res.runtime.loop.status, res.runtime.loop.error).toBe('ok');
    // 变量设置先于循环执行（condVar 变为 3），条件 3 < 3 为假，因此 0 次迭代；若顺序相反会读到初始值 0 并跑满上限 10 次
    expect((res.runtime.loop.outputs?.iterations as any).value).toBe(0n);
    expect(res.logs.map((l) => l.nodeId)).toEqual(['set', 'loop']);
  });

  it('以子工作流作为循环体：传递循环输入、注入局部变量 i / index / iteration / item', async () => {
    const echo = sf(
      'sf-echo',
      '回显并读取索引',
      [
        n('dbg', 'debug-print', { label: '循环体回显' }),
        n('getI', 'var-get', { name: 'i', scope: 'local', defaultValue: '' }, 0, 100),
        n('getItem', 'var-get', { name: 'item', scope: 'local', defaultValue: '' }, 0, 200),
      ],
      [],
      [{ id: 'in', label: '本轮输入', type: 'any', internalNodeId: 'dbg', internalHandle: 'in' }],
      [{ id: 'out', label: '回显结果', type: 'any', internalNodeId: 'dbg', internalHandle: 'out' }],
    );
    const loop = n('loop', 'loop', {
      loopType: 'for',
      count: 3,
      bodySource: 'subflow',
      bodySubflow: 'sf-echo',
      feedback: false,
      outputMode: 'all',
      initial: 'X',
      logIterations: true,
    });
    const res = await executeGraph([loop], [], { subflows: [echo] });
    expect(res.runtime.loop.status, res.runtime.loop.error).toBe('ok');
    const items = (res.runtime.loop.outputs?.result as any).items;
    expect(items.map((v: any) => v.text)).toEqual(['X', 'X', 'X']);
    const msgs = res.logs[0].messages.join('\n');
    expect(msgs).toContain('第 1 次迭代 / 3');
    expect(msgs).toContain('循环体回显');
    expect(msgs).toContain('读取局部变量 i = 0');
    expect(msgs).toContain('读取局部变量 i = 2');
    expect(msgs).toContain('读取局部变量 item = "X"');
    // getI 节点未连接到输出但仍在循环体内部执行
  });

  it('循环体子工作流校验：必须选择、最多 1 个输入、至少 1 个输出', async () => {
    await expect(runDirect('loop', { loopType: 'for', count: 1, bodySource: 'subflow', bodySubflow: '' })).rejects.toThrow(/尚未选择循环体子工作流/);
    const inGraph = async (sfDef: SubflowDef) => {
      const def = getNodeDef('loop')!;
      const params = { ...def.defaultParams, bodySource: 'subflow', bodySubflow: sfDef.id };
      return executeGraph([{ id: 'loop', type: 'forge', position: { x: 0, y: 0 }, data: { typeId: 'loop', params } }], [], { subflows: [sfDef] });
    };
    const twoInputs = sf('sf-two-in', '两个输入', [n('dbg', 'debug-print')], [], [
      { id: 'in1', label: 'a', type: 'any', internalNodeId: 'dbg', internalHandle: 'in' },
      { id: 'in2', label: 'b', type: 'any', internalNodeId: 'dbg', internalHandle: 'in' },
    ], []);
    // 多输入子工作流现在已支持作为循环体（仍要求至少 1 个输出端口）
    const r1 = await inGraph(twoInputs);
    expect(r1.runtime.loop.status).toBe('error');
    expect(r1.runtime.loop.error).toContain('至少需要定义 1 个输出端口');
    const noOutput = sf('sf-no-out', '没有输出', [n('dbg', 'debug-print')], [], [], []);
    const r2 = await inGraph(noOutput);
    expect(r2.runtime.loop.status).toBe('error');
    expect(r2.runtime.loop.error).toContain('至少需要定义 1 个输出端口');
  });
});

describe('子工作流运行时（封装节点执行、嵌套与错误传播）', () => {
  const sfShift = sf(
    'sf-shift',
    '左移一位',
    [n('shl', 'bit-shl', { amount: 1 })],
    [],
    [{ id: 'in', label: '字节输入', type: 'bytes', internalNodeId: 'shl', internalHandle: 'data' }],
    [{ id: 'out', label: '移位结果', type: 'bytes', internalNodeId: 'shl', internalHandle: 'out' }],
  );

  it('暴露端口注入输入并收集输出，日志记录内部关键信息', async () => {
    const nodes = [
      n('src', 'text-input', { mode: 'hex', value: '0100' }, 0, 0),
      { id: 'sub', type: 'forge' as const, position: { x: 200, y: 0 }, data: { typeId: 'subflow:sf-shift', params: {} } },
    ];
    const edges = [e('e1', 'src', 'out', 'sub', 'in')];
    const res = await executeGraph(nodes, edges, { subflows: [sfShift] });
    expect(res.runtime.sub.status, res.runtime.sub.error).toBe('ok');
    expect(hex(outBytes(res.runtime.sub.outputs?.out))).toBe('0200');
    const msgs = res.logs.find((l) => l.nodeId === 'sub')!.messages.join('\n');
    expect(msgs).toContain('子工作流「左移一位」执行完成');
    expect(msgs).toContain('内部·左移 <<');
    expect(msgs).toContain('输出 1 个端口');
  });

  it('支持嵌套子工作流（子工作流内再包含子工作流）', async () => {
    // sf-outer：内部 inner(subflow:sf-shift) → shl2(<<2)，总效果 <<3
    const sfOuter = sf(
      'sf-outer',
      '外层组合',
      [
        { id: 'inner', type: 'forge', position: { x: 0, y: 0 }, data: { typeId: 'subflow:sf-shift', params: {} } },
        n('shl2', 'bit-shl', { amount: 2 }, 200, 0),
      ],
      [e('ie1', 'inner', 'out', 'shl2', 'data')],
      [{ id: 'in', label: '字节输入', type: 'bytes', internalNodeId: 'inner', internalHandle: 'in' }],
      [{ id: 'out', label: '结果', type: 'bytes', internalNodeId: 'shl2', internalHandle: 'out' }],
    );
    const nodes = [
      n('src', 'text-input', { mode: 'hex', value: '0100' }, 0, 0),
      { id: 'sub', type: 'forge' as const, position: { x: 200, y: 0 }, data: { typeId: 'subflow:sf-outer', params: {} } },
    ];
    // 故意让内层定义排在外层之后，验证解析器不依赖定义顺序
    const res = await executeGraph(nodes, [e('e1', 'src', 'out', 'sub', 'in')], { subflows: [sfOuter, sfShift] });
    expect(res.runtime.sub.status, res.runtime.sub.error).toBe('ok');
    expect(hex(outBytes(res.runtime.sub.outputs?.out))).toBe('0800');
    const msgs = res.logs.find((l) => l.nodeId === 'sub')!.messages.join('\n');
    expect(msgs).toContain('子工作流「外层组合」执行完成');
    expect(msgs).toContain('子工作流「左移一位」执行完成');
  });

  it('递归引用、类型不匹配与内部错误都会给出明确中文错误', async () => {
    // 自引用
    const sfSelf = sf(
      'sf-self',
      '递归子工作流',
      [{ id: 'me', type: 'forge', position: { x: 0, y: 0 }, data: { typeId: 'subflow:sf-self', params: {} } }],
      [],
      [],
      [],
    );
    const r1 = await executeGraph(
      [{ id: 'sub', type: 'forge', position: { x: 0, y: 0 }, data: { typeId: 'subflow:sf-self', params: {} } }],
      [],
      { subflows: [sfSelf] },
    );
    expect(r1.runtime.sub.status).toBe('error');
    expect(r1.runtime.sub.error).toContain('循环引用');

    // 类型不匹配：文本输入（字符串）→ 子工作流字节输入
    const nodes2 = [
      n('src', 'text-input', { mode: 'text', value: 'hello' }, 0, 0),
      { id: 'sub', type: 'forge' as const, position: { x: 200, y: 0 }, data: { typeId: 'subflow:sf-shift', params: {} } },
    ];
    const r2 = await executeGraph(nodes2, [e('e1', 'src', 'out', 'sub', 'in')], { subflows: [sfShift] });
    expect(r2.runtime.sub.status).toBe('error');
    expect(r2.runtime.sub.error).toContain('类型不匹配');

    // 内部错误传播
    const sfBroken = sf(
      'sf-broken',
      '内部会出错的子工作流',
      [n('ext', 'bit-extract', { start: -1, length: 8 })],
      [],
      [{ id: 'in', label: '输入', type: 'bytes', internalNodeId: 'ext', internalHandle: 'data' }],
      [{ id: 'out', label: '输出', type: 'bytes', internalNodeId: 'ext', internalHandle: 'out' }],
    );
    const nodes3 = [
      n('src', 'text-input', { mode: 'hex', value: '1234' }, 0, 0),
      { id: 'sub', type: 'forge' as const, position: { x: 200, y: 0 }, data: { typeId: 'subflow:sf-broken', params: {} } },
    ];
    const r3 = await executeGraph(nodes3, [e('e1', 'src', 'out', 'sub', 'in')], { subflows: [sfBroken] });
    expect(r3.runtime.sub.status).toBe('error');
    expect(r3.runtime.sub.error).toContain('内部执行失败');
    expect(r3.runtime.sub.error).toContain('起始位');

    // 缺少子工作流定义
    const r4 = await executeGraph(
      [{ id: 'sub', type: 'forge', position: { x: 0, y: 0 }, data: { typeId: 'subflow:not-imported', params: {} } }],
      [],
    );
    expect(r4.runtime.sub.status).toBe('error');
    expect(r4.runtime.sub.error).toContain('未知节点类型');
    expect(r4.runtime.sub.error).toContain('子工作流未定义或未导入');
  });

  it('子工作流内部断点会以错误提示（暂不支持子工作流内断点继续）', async () => {
    const sfBp = sf(
      'sf-bp',
      '含断点',
      [n('bp', 'breakpoint', { enabled: true })],
      [],
      [{ id: 'in', label: '输入', type: 'any', internalNodeId: 'bp', internalHandle: 'in' }],
      [{ id: 'out', label: '输出', type: 'any', internalNodeId: 'bp', internalHandle: 'out' }],
    );
    const nodes = [
      n('src', 'text-input', { mode: 'hex', value: 'AA' }, 0, 0),
      { id: 'sub', type: 'forge' as const, position: { x: 200, y: 0 }, data: { typeId: 'subflow:sf-bp', params: {} } },
    ];
    const res = await executeGraph(nodes, [e('e1', 'src', 'out', 'sub', 'in')], { subflows: [sfBp] });
    expect(res.runtime.sub.status).toBe('error');
    expect(res.runtime.sub.error).toContain('断点');
    expect(res.runtime.sub.error).toContain('暂不支持');
  });
});

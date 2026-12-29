import { describe, expect, it } from 'vitest';
import type { FlowEdge, FlowNode, Params, SubflowDef } from '../src/types';
import { getNodeDef } from '../src/nodes/registry';
import { executeGraph } from '../src/lib/engine';
import { arrayValue, booleanValue, bytesValue, numberValue, stringValue } from '../src/lib/values';
import { hx, hex, runDirect } from './new-helpers';

const outBytes = (v: any): Uint8Array => {
  if (!v || v.kind !== 'bytes') throw new Error('expected bytes, got ' + JSON.stringify(v?.kind));
  return v.bytes;
};
const snap = (v: any): any => {
  if (!v) return v;
  if (v.kind === 'bytes') return { kind: 'bytes', hex: hex(v.bytes) };
  if (v.kind === 'string') return { kind: 'string', text: v.text };
  if (v.kind === 'number') return { kind: 'number', value: v.value };
  if (v.kind === 'boolean') return { kind: 'boolean', value: v.value };
  if (v.kind === 'array') return { kind: 'array', items: v.items.map(snap) };
  return v;
};

describe('数组取值节点', () => {
  it('字节数组按索引取值：默认索引、索引端口覆盖、负索引与元素数值', async () => {
    const data = { array: bytesValue(hx('DE AD BE EF')) };
    const r1 = await runDirect('array-get', { indexDefault: 1 }, data);
    expect(snap(r1.out.element)).toEqual({ kind: 'bytes', hex: 'AD' });
    expect(snap(r1.out.value)).toEqual({ kind: 'number', value: 173n });
    expect(r1.logs[0]).toContain('索引 1');
    expect(r1.logs[0]).toContain('0xAD');
    const r2 = await runDirect('array-get', { indexDefault: 0 }, { ...data, index: numberValue(3n) });
    expect(snap(r2.out.element)).toEqual({ kind: 'bytes', hex: 'EF' });
    const r3 = await runDirect('array-get', { indexDefault: -1 }, data);
    expect(snap(r3.out.element)).toEqual({ kind: 'bytes', hex: 'EF' });
    expect(r3.logs[0]).toContain('规范化后 3');
    const r4 = await runDirect('array-get', { indexDefault: -4 }, data);
    expect(snap(r4.out.element)).toEqual({ kind: 'bytes', hex: 'DE' });
    await expect(runDirect('array-get', { indexDefault: 4 }, data)).rejects.toThrow(/索引越界：索引 4，当前数组长度 4/);
    await expect(runDirect('array-get', { indexDefault: -5 }, data)).rejects.toThrow(/索引越界：索引 -5（规范化后为 -1）/);
    await expect(runDirect('array-get', { indexDefault: 0 }, { array: bytesValue(new Uint8Array(0)) })).rejects.toThrow(/当前为空数组/);
  });

  it('数组类型按索引取值，并尝试给出元素数值；非数组 / 字符串输入报错', async () => {
    const arr = arrayValue([stringValue('alpha'), bytesValue(hx('0102')), numberValue(42n), booleanValue(true)]);
    const r0 = await runDirect('array-get', { indexDefault: 0 }, { array: arr });
    expect(snap(r0.out.element)).toEqual({ kind: 'string', text: 'alpha' });
    expect(r0.out.value).toBeUndefined();
    expect(r0.logs[0]).toContain('无法解析为数值');
    const r1 = await runDirect('array-get', { indexDefault: 1 }, { array: arr });
    expect(snap(r1.out.element)).toEqual({ kind: 'bytes', hex: '0102' });
    expect(snap(r1.out.value)).toEqual({ kind: 'number', value: 258n });
    const r2 = await runDirect('array-get', { indexDefault: 2 }, { array: arr });
    expect(snap(r2.out.element)).toEqual({ kind: 'number', value: 42n });
    const r3 = await runDirect('array-get', { indexDefault: 3 }, { array: arr });
    expect(snap(r3.out.value)).toEqual({ kind: 'number', value: 1n });
    await expect(runDirect('array-get', { indexDefault: 4 }, { array: arr })).rejects.toThrow(/索引越界/);
    await expect(runDirect('array-get', { indexDefault: 0 }, { array: stringValue('abc') })).rejects.toThrow(/需要字节数组或数组类型，实际为字符串/);
    await expect(runDirect('array-get', { indexDefault: 0 }, { array: arr, index: bytesValue(hx('01')) })).resolves.toBeDefined();
    await expect(runDirect('array-get', { indexDefault: 'abc' }, { array: arr })).rejects.toThrow(/索引默认值/);
  });
});

describe('数组写入节点', () => {
  it('字节数组写入：替换、索引端口覆盖、负索引、追加与多种写入值类型', async () => {
    const data = { array: bytesValue(hx('DE AD BE EF')) };
    const r1 = await runDirect('array-set', { indexDefault: 1, valueType: 'number', writeValue: '0xAA' }, data);
    expect(snap(r1.out.out)).toEqual({ kind: 'bytes', hex: 'DEAABEEF' });
    expect(snap(r1.out.previous)).toEqual({ kind: 'bytes', hex: 'AD' });
    expect(r1.logs[0]).toContain('写入 0xAA');
    // 原数组不被修改
    expect(hex(outBytes(data.array))).toBe('DEADBEEF');

    const r2 = await runDirect('array-set', { indexDefault: 0, valueType: 'bytes', writeValue: '00' }, { ...data, index: numberValue(-1n) });
    expect(snap(r2.out.out)).toEqual({ kind: 'bytes', hex: 'DEADBE00' });
    expect(snap(r2.out.previous)).toEqual({ kind: 'bytes', hex: 'EF' });

    const r3 = await runDirect('array-set', { indexDefault: 4, valueType: 'number', writeValue: '0x55' }, data);
    expect(snap(r3.out.out)).toEqual({ kind: 'bytes', hex: 'DEADBEEF55' });
    expect(r3.out.previous).toBeUndefined();
    expect(r3.logs[0]).toContain('追加到末尾');

    const r4 = await runDirect('array-set', { indexDefault: 0, valueType: 'boolean', writeValue: 'true' }, data);
    expect(hex(outBytes(r4.out.out))).toBe('01ADBEEF');
    const r5 = await runDirect('array-set', { indexDefault: 0, valueType: 'string', writeValue: '255' }, data);
    expect(hex(outBytes(r5.out.out))).toBe('FFADBEEF');
    const r6 = await runDirect('array-set', { indexDefault: 0, valueType: 'number', writeValue: '1' }, { ...data, value: bytesValue(hx('7F')) });
    expect(hex(outBytes(r6.out.out))).toBe('7FADBEEF');
    // 空字节数组追加到索引 0
    const r7 = await runDirect('array-set', { indexDefault: 0, valueType: 'number', writeValue: '0x41' }, { array: bytesValue(new Uint8Array(0)) });
    expect(hex(outBytes(r7.out.out))).toBe('41');
    expect(r7.out.previous).toBeUndefined();
  });

  it('字节数组写入的错误：越界、非法写入值', async () => {
    const data = { array: bytesValue(hx('DE AD BE EF')) };
    await expect(runDirect('array-set', { indexDefault: 5, valueType: 'number', writeValue: '1' }, data)).rejects.toThrow(/索引越界：索引 5，当前数组长度 4，有效范围：0\.\.4/);
    await expect(runDirect('array-set', { indexDefault: -6, valueType: 'number', writeValue: '1' }, data)).rejects.toThrow(/索引越界/);
    await expect(runDirect('array-set', { indexDefault: 0, valueType: 'number', writeValue: '300' }, data)).rejects.toThrow(/超出单字节范围（0–255）/);
    await expect(runDirect('array-set', { indexDefault: 0, valueType: 'number', writeValue: '-1' }, data)).rejects.toThrow(/超出单字节范围/);
    await expect(runDirect('array-set', { indexDefault: 0, valueType: 'number', writeValue: '1.5' }, data)).rejects.toThrow(/0–255 的整数/);
    await expect(runDirect('array-set', { indexDefault: 0, valueType: 'bytes', writeValue: '0102' }, data)).rejects.toThrow(/字节数组长度必须为 1/);
    await expect(runDirect('array-set', { indexDefault: 0, valueType: 'string', writeValue: 'hello' }, data)).rejects.toThrow(/无法转换为单字节/);
    await expect(
      runDirect('array-set', { indexDefault: 0, valueType: 'number', writeValue: '1' }, { array: data.array, value: arrayValue([]) }),
    ).rejects.toThrow(/不能是数组类型/);
  });

  it('数组类型写入：替换任意类型元素、追加、错误与字符串输入拒绝', async () => {
    const arr = arrayValue([stringValue('A'), stringValue('B'), stringValue('C')]);
    const r1 = await runDirect('array-set', { indexDefault: 1, valueType: 'string', writeValue: 'X' }, { array: arr });
    expect(snap(r1.out.out)).toEqual({ kind: 'array', items: [{ kind: 'string', text: 'A' }, { kind: 'string', text: 'X' }, { kind: 'string', text: 'C' }] });
    expect(snap(r1.out.previous)).toEqual({ kind: 'string', text: 'B' });
    const r2 = await runDirect('array-set', { indexDefault: 3, valueType: 'number', writeValue: '9' }, { array: arr });
    expect((r2.out.out as any).items.length).toBe(4);
    expect(snap((r2.out.out as any).items[3])).toEqual({ kind: 'number', value: 9n });
    expect(r2.out.previous).toBeUndefined();
    const r3 = await runDirect('array-set', { indexDefault: 0, valueType: 'number', writeValue: '1' }, { array: arr, value: bytesValue(hx('AABB')) });
    expect(snap((r3.out.out as any).items[0])).toEqual({ kind: 'bytes', hex: 'AABB' });
    await expect(runDirect('array-set', { indexDefault: 4, valueType: 'string', writeValue: 'X' }, { array: arr })).rejects.toThrow(/索引越界/);
    await expect(runDirect('array-set', { indexDefault: 0, valueType: 'string', writeValue: 'X' }, { array: stringValue('abc') })).rejects.toThrow(/字符串不支持按元素写入/);
  });
});

describe('配合循环节点逐元素处理', () => {
  it('循环体子工作流用“数组取值 + NOT + 数组写入”对每个字节取反（For 循环 + 反馈）', async () => {
    const n = (id: string, typeId: string, params: Params = {}, x = 0, y = 0): FlowNode => {
      const def = getNodeDef(typeId)!;
      return { id, type: 'forge', position: { x, y }, data: { typeId, params: { ...def.defaultParams, ...params } } };
    };
    const e = (id: string, source: string, sourceHandle: string, target: string, targetHandle: string): FlowEdge => ({
      id, source, sourceHandle, target, targetHandle, type: 'data',
    });
    const sf: SubflowDef = {
      id: 'sf-not-each-byte',
      name: '逐字节取反',
      inputs: [{ id: 'in', label: '当前字节数组', type: 'bytes', internalNodeId: 'dbg', internalHandle: 'in' }],
      outputs: [{ id: 'out', label: '处理后的字节数组', type: 'bytes', internalNodeId: 'set', internalHandle: 'out' }],
      createdAt: 1,
      updatedAt: 1,
      nodes: [
        n('dbg', 'debug-print', { label: '当前字节数组透传' }, 0, 0),
        n('getI', 'var-get', { name: 'i', scope: 'local', defaultValue: '' }, 0, 150),
        n('get', 'array-get', { indexDefault: 0 }, 240, 40),
        n('not', 'bit-not', {}, 500, 40),
        n('set', 'array-set', { indexDefault: 0, valueType: 'number', writeValue: '0' }, 760, 40),
      ],
      edges: [
        e('e1', 'dbg', 'out', 'get', 'array'),
        e('e2', 'dbg', 'out', 'set', 'array'),
        e('e3', 'getI', 'value', 'get', 'index'),
        e('e4', 'getI', 'value', 'set', 'index'),
        e('e5', 'get', 'element', 'not', 'data'),
        e('e6', 'not', 'out', 'set', 'value'),
      ],
    };
    const nodes: FlowNode[] = [
      n('src', 'text-input', { mode: 'hex', value: '00 FF 0F F0' }, 0, 0),
      n('loop', 'loop', {
        loopType: 'for',
        count: 4,
        bodySource: 'subflow',
        bodySubflow: 'sf-not-each-byte',
        feedback: true,
        outputMode: 'last',
        logIterations: true,
      }, 200, 0),
    ];
    const edges: FlowEdge[] = [e('e1', 'src', 'out', 'loop', 'in')];
    const res = await executeGraph(nodes, edges, { subflows: [sf] });
    expect(res.runtime.loop.status, res.runtime.loop.error).toBe('ok');
    expect(hex(outBytes(res.runtime.loop.outputs?.result))).toBe('FF00F00F');
    const msgs = res.logs.find((l) => l.nodeId === 'loop')!.messages.join('\n');
    expect(msgs).toContain('第 4 次迭代 / 4');
    expect(msgs).toContain('数组取值：字节数组长度 4，索引 3');
    expect(msgs).toContain('数组写入：字节数组长度 4，索引 3');
    expect(msgs).toContain('逐字节取反');
  });

  it('循环中索引越界时给出明确错误（数组写入越界会终止循环体子工作流）', async () => {
    const def = getNodeDef('array-get')!;
    expect(def.title).toBe('数组取值');
    expect(getNodeDef('array-set')!.title).toBe('数组写入');
    const nodes: FlowNode[] = [
      { id: 'arr', type: 'forge', position: { x: 0, y: 0 }, data: { typeId: 'text-input', params: { mode: 'hex', value: '0102' } } },
      { id: 'get', type: 'forge', position: { x: 200, y: 0 }, data: { typeId: 'array-get', params: { indexDefault: 5 } } },
    ];
    const edges: FlowEdge[] = [{ id: 'e1', source: 'arr', sourceHandle: 'out', target: 'get', targetHandle: 'array', type: 'data' }];
    const res = await executeGraph(nodes, edges);
    expect(res.runtime.get.status).toBe('error');
    expect(res.runtime.get.error).toContain('索引越界：索引 5，当前数组长度 2');
  });
});

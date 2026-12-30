import { describe, it, expect, beforeEach } from 'vitest';
import { executeGraph, checkConnection } from '../src/lib/engine';
import { normalizeHex, bytesToHex, hexToBytes } from '../src/lib/bytes';
import { multiExtractBits } from '../src/lib/bits';
import { buildWorkflowFile, parseWorkflowData } from '../src/lib/workflowIO';
import { parseWorkflowYAML, workflowToYAML } from '../src/lib/yamlIO';
import { searchNodeDefs } from '../src/nodes/registry';
import { buildQuickAddCandidates } from '../src/lib/quickAdd';
import { EXAMPLE_WORKFLOWS } from '../src/examples';
import { useAppStore } from '../src/store';
import type { FlowEdge, FlowNode, Params, SubflowDef } from '../src/types';

const hex = (b: Uint8Array) => bytesToHex(b, true, '');

function makeNode(id: string, typeId: string, params: Params = {}, x = 0, y = 0): FlowNode {
  return { id, type: 'forge', position: { x, y }, data: { typeId, params } };
}

function makeEdge(id: string, source: string, sourceHandle: string, target: string, targetHandle: string): FlowEdge {
  return { id, source, sourceHandle, target, targetHandle };
}

describe('P1: 组合能力（扇入 / 多输入循环 / 类型转换 / 参数端口）', () => {
  it('variadic 扇入：byte-concat、array-build、hash 多段输入', async () => {
    const nodes: FlowNode[] = [
      makeNode('n1', 'text-input', { value: 'AA', mode: 'hex' }),
      makeNode('n2', 'text-input', { value: 'BB', mode: 'hex' }),
      makeNode('n3', 'text-input', { value: 'CC', mode: 'hex' }),
      makeNode('cat', 'byte-concat', {}),
      makeNode('arr', 'array-build', {}),
      makeNode('h', 'hash', { algorithm: 'SHA-256' }),
    ];
    const edges: FlowEdge[] = [
      makeEdge('e1', 'n1', 'out', 'cat', 'parts'),
      makeEdge('e2', 'n2', 'out', 'cat', 'parts'),
      makeEdge('e3', 'n3', 'out', 'cat', 'parts'),
      makeEdge('e4', 'n1', 'out', 'arr', 'items'),
      makeEdge('e5', 'n2', 'out', 'arr', 'items'),
      makeEdge('e6', 'n1', 'out', 'h', 'data'),
      makeEdge('e7', 'n2', 'out', 'h', 'data'),
      makeEdge('e8', 'n3', 'out', 'h', 'data'),
    ];
    expect(
      checkConnection(nodes, [edges[0]], {
        source: 'n2',
        sourceHandle: 'out',
        target: 'cat',
        targetHandle: 'parts',
      }).ok,
    ).toBe(true);

    const res = await executeGraph(nodes, edges);
    expect(res.summary.error, res.logs.filter((l) => l.status === 'error').map((l) => `${l.nodeId}:${l.error}`).join('; ')).toBe(0);
    const catOut = res.runtime['cat']?.outputs?.['out'];
    expect(catOut?.kind).toBe('bytes');
    if (catOut?.kind === 'bytes') expect(hex(catOut.bytes)).toBe('AABBCC');

    const arrOut = res.runtime['arr']?.outputs?.['out'];
    expect(arrOut?.kind).toBe('array');
    if (arrOut?.kind === 'array') expect(arrOut.items.length).toBe(2);

    const hSingle = await executeGraph(
      [makeNode('s1', 'text-input', { value: 'AABBCC', mode: 'hex' }), makeNode('hs', 'hash', { algorithm: 'SHA-256' })],
      [makeEdge('es', 's1', 'out', 'hs', 'data')],
    );
    expect(res.runtime['h']?.outputs?.['hex']).toEqual(hSingle.runtime['hs']?.outputs?.['hex']);
  });

  it('branch-merge 与 select-value 合并条件分支', async () => {
    const nodes: FlowNode[] = [
      makeNode('in', 'text-input', { value: '10', mode: 'text' }),
      makeNode('cond', 'condition', { mode: 'number', operator: 'gt', target: '5' }),
      makeNode('cmp', 'compare', { mode: 'strict' }),
      makeNode('tVal', 'text-input', { value: 'YES', mode: 'text' }),
      makeNode('fVal', 'text-input', { value: 'NO', mode: 'text' }),
      makeNode('merge', 'branch-merge', {}),
      makeNode('sel', 'select-value', {}),
    ];
    const edges: FlowEdge[] = [
      makeEdge('e1', 'in', 'out', 'cond', 'value'),
      makeEdge('e2', 'cond', 'true', 'merge', 'in'),
      makeEdge('e3', 'cond', 'false', 'merge', 'in'),
      makeEdge('e4', 'in', 'out', 'cmp', 'a'),
      makeEdge('e5', 'in', 'out', 'cmp', 'b'),
      makeEdge('e6', 'cmp', 'bool', 'sel', 'cond'),
      makeEdge('e7', 'tVal', 'out', 'sel', 'a'),
      makeEdge('e8', 'fVal', 'out', 'sel', 'b'),
    ];
    const res = await executeGraph(nodes, edges);
    expect(res.summary.error, res.logs.filter((l) => l.status === 'error').map((l) => `${l.nodeId}:${l.error}`).join('; ')).toBe(0);
    expect(res.runtime['merge']?.status).toBe('ok');
    expect(res.runtime['sel']?.status).toBe('ok');
    const selOut = res.runtime['sel']?.outputs?.['out'];
    expect(selOut?.kind).toBe('string');
    if (selOut?.kind === 'string') expect(selOut.text).toBe('YES');
  });

  it('number → bytes 安全隐式转换：数值运算输出直接连 XOR 并标记 coerced', async () => {
    const nodes: FlowNode[] = [
      makeNode('data', 'text-input', { value: '10', mode: 'hex' }),
      makeNode('num', 'numeric-calc', { op: 'add', a: '5', b: '3' }),
      makeNode('xor', 'bit-xor', {}),
    ];
    const conn = checkConnection(nodes, [], {
      source: 'num',
      sourceHandle: 'result',
      target: 'xor',
      targetHandle: 'b',
    });
    expect(conn.ok).toBe(true);
    expect(conn.coerced).toBe(true);

    const res = await executeGraph(nodes, [
      makeEdge('e1', 'data', 'out', 'xor', 'a'),
      makeEdge('e2', 'num', 'result', 'xor', 'b'),
    ]);
    expect(res.summary.error, res.logs.filter((l) => l.status === 'error').map((l) => `${l.nodeId}:${l.error}`).join('; ')).toBe(0);
    const out = res.runtime['xor']?.outputs?.['out'];
    expect(out?.kind).toBe('bytes');
    if (out?.kind === 'bytes') expect(hex(out.bytes)).toBe('18');
  });

  it('number → bytes 溢出时给出明确错误', async () => {
    const nodes: FlowNode[] = [
      makeNode('data', 'text-input', { value: '10', mode: 'hex' }),
      makeNode('num', 'numeric-calc', { op: 'add', a: '300', b: '0' }),
      makeNode('xor', 'bit-xor', {}),
    ];
    const res = await executeGraph(nodes, [
      makeEdge('e1', 'data', 'out', 'xor', 'a'),
      makeEdge('e2', 'num', 'result', 'xor', 'b'),
    ]);
    expect(res.summary.error).toBeGreaterThan(0);
    expect(res.runtime['xor']?.error).toContain('超出');
  });

  it('type-convert 节点：pack/unpack、json-get、slice-range', async () => {
    const nodes: FlowNode[] = [
      makeNode('num', 'numeric-calc', { op: 'add', a: '0x1234', b: '0' }),
      makeNode('pack', 'type-convert', { mode: 'num-to-bytes', width: '2', endian: 'little', signed: false }),
      makeNode('unpack', 'type-convert', { mode: 'bytes-to-num', width: '2', endian: 'little', signed: false }),
      makeNode('jsonStr', 'text-input', { value: '{"user":{"id":42,"tags":["ctf","crypto"]}}', mode: 'text' }),
      makeNode('jget', 'type-convert', { mode: 'json-get', path: 'user.tags[1]' }),
      makeNode('slice', 'slice-range', { offset: 1, length: 2 }),
    ];
    const edges: FlowEdge[] = [
      makeEdge('e1', 'num', 'result', 'pack', 'in'),
      makeEdge('e2', 'pack', 'out', 'unpack', 'in'),
      makeEdge('e3', 'jsonStr', 'out', 'jget', 'in'),
      makeEdge('e4', 'pack', 'out', 'slice', 'data'),
    ];
    const res = await executeGraph(nodes, edges);
    expect(res.summary.error, res.logs.filter((l) => l.status === 'error').map((l) => `${l.nodeId}:${l.error}`).join('; ')).toBe(0);
    const packOut = res.runtime['pack']?.outputs?.['out'];
    expect(packOut?.kind).toBe('bytes');
    if (packOut?.kind === 'bytes') expect(hex(packOut.bytes)).toBe('3412');
    const unpackOut = res.runtime['unpack']?.outputs?.['out'];
    expect(unpackOut?.kind).toBe('number');
    if (unpackOut?.kind === 'number') expect(unpackOut.value).toBe(0x1234n);
    const jOut = res.runtime['jget']?.outputs?.['out'];
    expect(jOut?.kind).toBe('string');
    if (jOut?.kind === 'string') expect(jOut.text).toBe('crypto');
    const sOut = res.runtime['slice']?.outputs?.['out'];
    expect(sOut?.kind).toBe('bytes');
    if (sOut?.kind === 'bytes') expect(hex(sOut.bytes)).toBe('12');
  });

  it('可连线参数端口：动态覆盖移位位数并记录 overriddenParams', async () => {
    const nodes: FlowNode[] = [
      makeNode('data', 'text-input', { value: '01', mode: 'hex' }),
      makeNode('amt', 'numeric-calc', { op: 'add', a: '3', b: '0' }),
      makeNode('shl', 'bit-shl', { amount: 1, padBit: '0' }),
    ];
    const res = await executeGraph(nodes, [
      makeEdge('e1', 'data', 'out', 'shl', 'data'),
      makeEdge('e2', 'amt', 'result', 'shl', 'param:amount'),
    ]);
    expect(res.summary.error, res.logs.filter((l) => l.status === 'error').map((l) => `${l.nodeId}:${l.error}`).join('; ')).toBe(0);
    expect(res.runtime['shl']?.overriddenParams).toContain('amount');
    const out = res.runtime['shl']?.outputs?.['out'];
    expect(out?.kind).toBe('bytes');
    if (out?.kind === 'bytes') expect(hex(out.bytes)).toBe('08');
  });

  it('旧版 loop 节点支持多输入子工作流', async () => {
    const subflow: SubflowDef = {
      id: 'sf_xor_multi',
      name: 'XOR-Multi',
      createdAt: 0,
      updatedAt: 0,
      nodes: [makeNode('x', 'bit-xor', {})],
      edges: [],
      inputs: [
        { id: 'in_data', label: '数据', type: 'bytes', internalNodeId: 'x', internalHandle: 'a' },
        { id: 'in_key', label: '密钥', type: 'bytes', internalNodeId: 'x', internalHandle: 'b' },
      ],
      outputs: [
        { id: 'out_res', label: '结果', type: 'bytes', internalNodeId: 'x', internalHandle: 'out' },
      ],
    };
    const nodes: FlowNode[] = [
      makeNode('d', 'text-input', { value: 'AA', mode: 'hex' }),
      makeNode('k', 'text-input', { value: '0F', mode: 'hex' }),
      makeNode('lp', 'loop', {
        loopType: 'for',
        count: 3,
        bodySource: 'subflow',
        bodySubflow: 'sf_xor_multi',
        extraInputs: 1,
        outputMode: 'last',
      }),
    ];
    const edges: FlowEdge[] = [
      makeEdge('e1', 'd', 'out', 'lp', 'in'),
      makeEdge('e2', 'k', 'out', 'lp', 'in2'),
    ];
    const res = await executeGraph(nodes, edges, { subflows: [subflow] });
    expect(res.summary.error, res.logs.filter((l) => l.status === 'error').map((l) => `${l.nodeId}:${l.error}`).join('; ')).toBe(0);
    const out = res.runtime['lp']?.outputs?.['result'];
    expect(out?.kind).toBe('bytes');
    if (out?.kind === 'bytes') expect(hex(out.bytes)).toBe('A5');
  });

  it('全部 7 个内置示例均可干净执行通过（含 While 多节点 + 数值转字节 → XOR）', async () => {
    for (const ex of EXAMPLE_WORKFLOWS) {
      const built = ex.build();
      const res = await executeGraph(built.nodes, built.edges);
      const errs = res.logs.filter((l) => l.status === 'error').map((l) => l.error);
      expect(res.summary.error, `示例 ${ex.id} 执行失败: ${errs.join('; ')}`).toBe(0);
    }
  });
});

describe('P2: 关键 Bug 修复回归测试', () => {
  beforeEach(() => {
    useAppStore.getState().clearCanvas();
  });

  it('导入校验：JSON 拒绝未知/非法枚举参数（如 AES direction=decypt）', () => {
    const wf = buildWorkflowFile([
      makeNode('a', 'aes-crypt', { mode: 'CBC', direction: 'encrypt', keyEncoding: 'hex', key: '00112233445566778899aabbccddeeff' }),
    ], []);
    (wf.nodes[0].params as Record<string, unknown>).direction = 'decypt';
    expect(() => parseWorkflowData(wf)).toThrow(/允许|不合法|可选/);
  });

  it('YAML 重复键检测与边缘 id 去重', () => {
    const dupYaml = `
version: 1
nodes:
  - id: n1
    type: text-input
    params:
      value: "hello"
      value: "world"
edges: []
`;
    expect(() => parseWorkflowYAML(dupYaml)).toThrow(/unique|重复|duplicate/i);

    const wf = buildWorkflowFile(
      [
        makeNode('n1', 'text-input', { value: 'AA', mode: 'hex' }),
        makeNode('n2', 'text-input', { value: 'BB', mode: 'hex' }),
        makeNode('n3', 'text-input', { value: 'CC', mode: 'hex' }),
        makeNode('cat', 'byte-concat', {}),
      ],
      [
        makeEdge('x', 'n1', 'out', 'cat', 'parts'),
        makeEdge('x-2', 'n2', 'out', 'cat', 'parts'),
        makeEdge('x', 'n3', 'out', 'cat', 'parts'),
      ],
    );
    const imported = parseWorkflowData(wf);
    const ids = imported.edges.map((e) => e.id);
    expect(new Set(ids).size).toBe(3);
  });

  it('导出剥离敏感密钥选项 stripKeys', () => {
    const wf = buildWorkflowFile(
      [makeNode('a', 'aes-crypt', { mode: 'GCM', direction: 'encrypt', keyEncoding: 'hex', key: '00112233445566778899aabbccddeeff', iv: '00112233445566778899aabb' })],
      [],
      [],
      [],
      { stripKeys: true },
    );
    expect(wf.nodes[0].params.key).toBe('');
    expect(wf.nodes[0].params.iv).toBe('');
  });

  it('Hex 逐 token 解析："0x1 0x2" -> "0102"', () => {
    expect(normalizeHex('0x1 0x2')).toBe('0102');
    expect(normalizeHex('\\x1 \\x2')).toBe('0102');
  });

  it('multiExtractBits 右补零与文档一致', () => {
    const res = multiExtractBits(hexToBytes('FF'), [{ start: 0, length: 2 }]);
    expect(hex(res.bytes)).toBe('C0');
  });

  it('解析节点修复：负偏移报错、重复结构体字段报错、fixed-slice 输出 remainder', async () => {
    const negRes = await executeGraph(
      [makeNode('in', 'text-input', { value: '01020304', mode: 'hex' }), makeNode('vp', 'var-parse', { offset: -1 })],
      [makeEdge('e1', 'in', 'out', 'vp', 'data')],
    );
    expect(negRes.summary.error).toBeGreaterThan(0);

    const dupStruct = await executeGraph(
      [
        makeNode('in', 'text-input', { value: '01020304', mode: 'hex' }),
        makeNode('sm', 'struct-map', {
          schema: JSON.stringify([
            { name: 'a', offset: 0, length: 1, type: 'uint' },
            { name: 'a', offset: 1, length: 1, type: 'uint' },
          ]),
        }),
      ],
      [makeEdge('e1', 'in', 'out', 'sm', 'data')],
    );
    expect(dupStruct.summary.error).toBeGreaterThan(0);
    expect(dupStruct.runtime['sm']?.error).toContain('重复');

    const sliceRes = await executeGraph(
      [
        makeNode('in', 'text-input', { value: '0102030405', mode: 'hex' }),
        makeNode('fs', 'fixed-slice', { unit: 2, count: 2 }),
      ],
      [makeEdge('e1', 'in', 'out', 'fs', 'data')],
    );
    expect(sliceRes.summary.error).toBe(0);
    const rem = sliceRes.runtime['fs']?.outputs?.['remainder'];
    expect(rem?.kind).toBe('bytes');
    if (rem?.kind === 'bytes') expect(hex(rem.bytes)).toBe('05');
  });

  it('Base64 二进制模式无损编解码 0xFF 0xFE 0xFF', async () => {
    const nodes: FlowNode[] = [
      makeNode('in', 'text-input', { value: 'FFFEFF', mode: 'hex' }),
      makeNode('enc', 'base64-codec', { mode: 'encode', dataMode: 'bytes' }),
      makeNode('dec', 'base64-codec', { mode: 'decode', dataMode: 'bytes' }),
    ];
    const res = await executeGraph(nodes, [
      makeEdge('e1', 'in', 'out', 'enc', 'in'),
      makeEdge('e2', 'enc', 'out', 'dec', 'in'),
    ]);
    expect(res.summary.error, res.logs.filter((l) => l.status === 'error').map((l) => `${l.nodeId}:${l.error}`).join('; ')).toBe(0);
    const decOut = res.runtime['dec']?.outputs?.['out'];
    expect(decOut?.kind).toBe('bytes');
    if (decOut?.kind === 'bytes') expect(hex(decOut.bytes)).toBe('FFFEFF');
  });

  it('AES-GCM 加解密回环与 TEA 小端模式', async () => {
    const nodes: FlowNode[] = [
      makeNode('pt', 'text-input', { value: '48656C6C6F2047434D21', mode: 'hex' }),
      makeNode('enc', 'aes-crypt', {
        mode: 'GCM',
        direction: 'encrypt',
        keyEncoding: 'hex',
        key: '00112233445566778899aabbccddeeff',
        iv: '00112233445566778899aabb',
      }),
      makeNode('dec', 'aes-crypt', {
        mode: 'GCM',
        direction: 'decrypt',
        keyEncoding: 'hex',
        key: '00112233445566778899aabbccddeeff',
        iv: '00112233445566778899aabb',
      }),
    ];
    const res = await executeGraph(nodes, [
      makeEdge('e1', 'pt', 'out', 'enc', 'data'),
      makeEdge('e2', 'enc', 'out', 'dec', 'data'),
    ]);
    expect(res.summary.error, res.logs.filter((l) => l.status === 'error').map((l) => `${l.nodeId}:${l.error}`).join('; ')).toBe(0);
    const decOut = res.runtime['dec']?.outputs?.['out'];
    expect(decOut?.kind).toBe('bytes');
    if (decOut?.kind === 'bytes') expect(new TextDecoder().decode(decOut.bytes)).toBe('Hello GCM!');

    const teaNodes: FlowNode[] = [
      makeNode('t0', 'text-input', { value: '0123456789ABCDEF', mode: 'hex' }),
      makeNode('te', 'tea-family', {
        mode: 'TEA',
        direction: 'encrypt',
        endian: 'little',
        keyEncoding: 'hex',
        key: '00112233445566778899aabbccddeeff',
        padding: false,
      }),
      makeNode('td', 'tea-family', {
        mode: 'TEA',
        direction: 'decrypt',
        endian: 'little',
        keyEncoding: 'hex',
        key: '00112233445566778899aabbccddeeff',
        padding: false,
      }),
    ];
    const teaRes = await executeGraph(teaNodes, [
      makeEdge('te1', 't0', 'out', 'te', 'data'),
      makeEdge('te2', 'te', 'out', 'td', 'data'),
    ]);
    expect(teaRes.summary.error, teaRes.logs.filter((l) => l.status === 'error').map((l) => `${l.nodeId}:${l.error}`).join('; ')).toBe(0);
    const tdOut = teaRes.runtime['td']?.outputs?.['out'];
    expect(tdOut?.kind).toBe('bytes');
    if (tdOut?.kind === 'bytes') expect(hex(tdOut.bytes)).toBe('0123456789ABCDEF');
  });

  it('失效连线检测、局部变量遮蔽全局变量报错、可选端口未命中回退', async () => {
    const staleRes = await executeGraph(
      [
        makeNode('a', 'text-input', { value: 'AA', mode: 'hex' }),
        makeNode('b', 'bit-concat', { count: 2 }),
      ],
      [makeEdge('e1', 'a', 'out', 'b', 's3')],
    );
    expect(staleRes.summary.error).toBeGreaterThan(0);
    expect(staleRes.logs.map((l) => l.error ?? l.messages.join(' ')).join(' ')).toContain('s3');

    const varRes = await executeGraph(
      [makeNode('op', 'var-op', { name: 'counter', scope: 'local', op: 'inc' })],
      [],
      { variables: [{ name: 'counter', type: 'number', scope: 'global', value: '0' }] },
    );
    expect(varRes.summary.error).toBeGreaterThan(0);
    expect(varRes.runtime['op']?.error).toContain('全局');

    const optRes = await executeGraph(
      [
        makeNode('in', 'text-input', { value: 'AA', mode: 'hex' }),
        makeNode('num', 'text-input', { value: '1', mode: 'text' }),
        makeNode('cond', 'condition', { mode: 'number', operator: 'gt', target: '100' }),
        makeNode('xor', 'xor-stream', { keyEncoding: 'hex', key: '0F' }),
      ],
      [
        makeEdge('e1', 'num', 'out', 'cond', 'value'),
        makeEdge('e2', 'in', 'out', 'xor', 'data'),
        makeEdge('e3', 'cond', 'true', 'xor', 'key'),
      ],
    );
    expect(optRes.summary.error, optRes.logs.filter((l) => l.status === 'error').map((l) => `${l.nodeId}:${l.error}`).join('; ')).toBe(0);
    expect(optRes.runtime['xor']?.status).toBe('ok');
    const xorOut = optRes.runtime['xor']?.outputs?.['out'];
    if (xorOut?.kind === 'bytes') expect(hex(xorOut.bytes)).toBe('A5');
  });

  it('子工作流退出后撤销主画布不丢失子工作流修改', () => {
    const sf: SubflowDef = {
      id: 'sf_undo_test',
      name: 'TestSF',
      createdAt: 0,
      updatedAt: 0,
      nodes: [makeNode('inner1', 'text-input', { value: '01', mode: 'hex' })],
      edges: [],
      inputs: [],
      outputs: [{ id: 'o1', label: '输出', type: 'bytes', internalNodeId: 'inner1', internalHandle: 'out' }],
    };
    const wf = buildWorkflowFile([makeNode('m1', 'text-input', { value: 'v1', mode: 'text' })], [], [], [sf]);
    expect(useAppStore.getState().importWorkflow(JSON.stringify(wf))).toBe(true);
    useAppStore.getState().updateParam('m1', 'value', 'v2');

    useAppStore.getState().enterSubflowEditor('sf_undo_test');
    useAppStore.getState().updateParam('inner1', 'value', '02');
    useAppStore.getState().exitSubflowEditor();

    useAppStore.getState().undo();
    const sfAfter = useAppStore.getState().subflows.find((x) => x.id === 'sf_undo_test');
    expect(sfAfter?.nodes.some((n) => n.data.params.value === '02')).toBe(true);
  });

  it('搜索相关性排序与快速添加可切换编解码节点', () => {
    const ifRes = searchNodeDefs('if');
    expect(ifRes[0].type).toBe('condition');
    expect(searchNodeDefs('合并').some((d) => d.type === 'branch-merge')).toBe(true);
    expect(searchNodeDefs('截取').some((d) => d.type === 'slice-range')).toBe(true);
    expect(searchNodeDefs('文件').some((d) => d.type === 'file-input')).toBe(true);

    const cands = buildQuickAddCandidates('downstream', 'bytes');
    expect(cands.some((c) => c.def.type === 'hex-codec')).toBe(true);
    expect(cands.some((c) => c.def.type === 'utf8-codec')).toBe(true);
  });

  it('YAML 导出与自动识别重新导入保持完整', () => {
    const built = EXAMPLE_WORKFLOWS[0].build();
    const yaml = workflowToYAML(built.nodes, built.edges);
    const parsed = parseWorkflowYAML(yaml);
    expect(parsed.nodes.length).toBe(built.nodes.length);
  });
});

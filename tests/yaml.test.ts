import { describe, expect, it } from 'vitest';
import type { FlowEdge, FlowNode, SubflowDef, VariableDef } from '../src/types';
import { buildWorkflowFile, parseWorkflowJSON, parseWorkflowData, workflowToJSON } from '../src/lib/workflowIO';
import { parseWorkflowYAML, workflowToYAML } from '../src/lib/yamlIO';
import { getNodeDef } from '../src/nodes/registry';

function n(id: string, typeId: string, params: Record<string, string | number | boolean> = {}, x = 0, y = 0, label?: string): FlowNode {
  const def = getNodeDef(typeId)!;
  return { id, type: 'forge', position: { x, y }, data: { typeId, params: { ...def.defaultParams, ...params }, ...(label ? { label } : {}) } };
}
function e(id: string, source: string, sourceHandle: string, target: string, targetHandle: string): FlowEdge {
  return { id, source, sourceHandle, target, targetHandle, type: 'data' };
}

describe('YAML 导入导出', () => {
  const sf: SubflowDef = {
    id: 'sf-shift',
    name: '左移一位',
    description: '把输入左移 1 位',
    inputs: [{ id: 'in', label: '字节输入', type: 'bytes', internalNodeId: 'shl', internalHandle: 'data' }],
    outputs: [{ id: 'out', label: '移位结果', type: 'bytes', internalNodeId: 'shl', internalHandle: 'out' }],
    nodes: [n('shl', 'bit-shl', { amount: 1 }, 40, 60)],
    edges: [],
    createdAt: 1000,
    updatedAt: 2000,
  };
  const variables: VariableDef[] = [
    { name: 'counter', type: 'number', scope: 'global', value: '0', description: '计数器' },
    { name: 'note', type: 'string', scope: 'local', value: 'hello: yaml' },
  ];
  const nodes: FlowNode[] = [
    n('src', 'text-input', { mode: 'hex', value: 'DE AD BE EF' }, 100, 80, '原始数据'),
    { id: 'sub', type: 'forge', position: { x: 420, y: 60 }, data: { typeId: 'subflow:sf-shift', params: {} } },
    n('rule', 'round-fn', { rule: 'xor key\nsbox\nrol 3', rounds: 4 }, 100, 360),
  ];
  const edges: FlowEdge[] = [e('e1', 'src', 'out', 'sub', 'in')];

  it('导出 YAML 包含节点类型、参数、位置、连线、变量定义与子工作流引用，并可无损导入', () => {
    const yaml = workflowToYAML(nodes, edges, variables, [sf]);
    expect(yaml).toContain('app: BitForge Crypto');
    expect(yaml).toContain('version: 1');
    expect(yaml).toContain('variables:');
    expect(yaml).toContain('subflows:');
    expect(yaml).toContain('typeId: subflow:sf-shift');
    expect(yaml).toContain('internalNodeId: shl');
    expect(yaml).toContain('position:');
    expect(yaml).toContain('edges:');
    expect(yaml).toContain('counter');
    const parsed = parseWorkflowYAML(yaml);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.nodes.length).toBe(3);
    expect(parsed.edges.length).toBe(1);
    expect(parsed.variables).toEqual(variables);
    expect(parsed.subflows.length).toBe(1);
    expect(parsed.subflows[0].id).toBe('sf-shift');
    expect(parsed.subflows[0].name).toBe('左移一位');
    expect(parsed.subflows[0].inputs[0]).toMatchObject({ id: 'in', internalNodeId: 'shl', internalHandle: 'data' });
    expect(parsed.subflows[0].nodes[0].data.params.amount).toBe(1);
    expect(parsed.nodes[0]).toMatchObject({ id: 'src', position: { x: 100, y: 80 } });
    expect(parsed.nodes[0].data.label).toBe('原始数据');
    expect(parsed.nodes[2].data.params.rule).toBe('xor key\nsbox\nrol 3');
    expect(parsed.edges[0]).toMatchObject({ id: 'e1', source: 'src', sourceHandle: 'out', target: 'sub', targetHandle: 'in' });
  });

  it('与 JSON 导出保持同一数据模型（互转一致）', () => {
    const file = buildWorkflowFile(nodes, edges, variables, [sf]);
    const jsonParsed = parseWorkflowJSON(workflowToJSON(nodes, edges, variables, [sf]));
    const yamlFromJson = parseWorkflowYAML(workflowToYAML(nodes, edges, variables, [sf]));
    expect(jsonParsed.variables).toEqual(variables);
    expect(file.subflows[0].nodes[0].typeId).toBe('bit-shl');
    expect(yamlFromJson.nodes.map((x) => x.id)).toEqual(jsonParsed.nodes.map((x) => x.id));
    expect(yamlFromJson.subflows[0].outputs).toEqual(jsonParsed.subflows[0].outputs);
  });

  it('容错导入：缺失 app / version / exportedAt / position / params / edges 时给出警告并自动补全', () => {
    const yaml = `
nodes:
  - type: text-input
    params:
      value: DE AD
  - typeId: output-display
  - type: bit-extract
edges:
  - source: node-1
    target: node-2
`;
    const parsed = parseWorkflowYAML(yaml);
    expect(parsed.nodes.length).toBe(3);
    expect(parsed.nodes[0].id).toBe('node-1');
    expect(parsed.nodes[1].id).toBe('node-2');
    expect(parsed.nodes[0].position).toBeDefined();
    expect(parsed.nodes[0].position.x).not.toBe(parsed.nodes[1].position.x);
    expect(parsed.nodes[1].data.params).toEqual({});
    expect(parsed.nodes[2].data.params).toEqual({ start: 4, length: 8 });
    expect(parsed.edges.length).toBe(1);
    // 文本输入与输出显示都只有 1 个输出 / 输入端口，端口可自动推断
    expect(parsed.edges[0]).toMatchObject({ source: 'node-1', sourceHandle: 'out', target: 'node-2', targetHandle: 'in' });
    const all = parsed.warnings.join('\n');
    expect(all).toContain('缺少 app 标识');
    expect(all).toContain('缺少 version 字段');
    expect(all).toContain('缺少 exportedAt');
    expect(all).toContain('缺少 id');
    expect(all).toContain('缺少 position');
    expect(all).toContain('缺少参数 params');
    expect(all).toContain('缺少 sourceHandle');
    expect(all).toContain('缺少 targetHandle');
  });

  it('缺失 edges：警告而非失败；缺失关键字段或 YAML 语法错误：明确报错', () => {
    const parsed = parseWorkflowYAML(`
app: BitForge Crypto
version: 1
nodes:
  - id: a
    typeId: text-input
`);
    expect(parsed.edges).toEqual([]);
    expect(parsed.warnings.join('\n')).toContain('缺少 edges 连线列表');
    expect(parsed.nodes.length).toBe(1);

    expect(() => parseWorkflowYAML('nodes:\n  - id: a\n    typeId: no-such-node\n')).toThrow(/未知类型/);
    expect(() =>
      parseWorkflowYAML(`
nodes:
  - id: a
    typeId: text-input
edges:
  - source: a
    target: missing
`),
    ).toThrow(/第 1 条连线的起点或终点节点不存在/);
    expect(() => parseWorkflowYAML('app: [unclosed\n')).toThrow(/YAML 语法错误/);
    expect(() => parseWorkflowYAML('# 只有注释\n')).toThrow(/YAML 内容为空/);
    expect(() => parseWorkflowYAML('')).toThrow(/YAML 内容为空/);
    expect(() => parseWorkflowYAML('- a\n- b\n')).toThrow(/根节点必须是键值映射/);
    // 多端口节点缺少端口时无法自动推断 → 明确错误
    expect(() =>
      parseWorkflowYAML(`
nodes:
  - id: a
    typeId: text-input
    params: { value: "01" }
  - id: b
    typeId: bit-and
edges:
  - source: a
    target: b
`),
    ).toThrow(/缺少目标端口 targetHandle/);
  });

  it('子工作流引用缺失、端口映射非法与类型不兼容会明确报错', () => {
    expect(() =>
      parseWorkflowYAML(`
nodes:
  - id: s
    typeId: subflow:not-defined
edges: []
`),
    ).toThrow(/未定义的子工作流/);
    expect(() =>
      parseWorkflowData(
        {
          nodes: [{ id: 's', typeId: 'subflow:sf-bad', position: { x: 0, y: 0 }, params: {} }],
          edges: [],
          subflows: [
            {
              id: 'sf-bad',
              name: '坏端口',
              inputs: [{ id: 'in', label: '输入', type: 'string', internalNodeId: 'no-node', internalHandle: 'data' }],
              outputs: [],
              nodes: [{ id: 'n', typeId: 'bit-shl', position: { x: 0, y: 0 }, params: {} }],
              edges: [],
            },
          ],
        },
        { lenient: true },
      ),
    ).toThrow(/映射的内部节点不存在/);
    expect(() =>
      parseWorkflowData(
        {
          nodes: [],
          edges: [],
          subflows: [
            {
              id: 'sf-bad2',
              name: '类型不兼容',
              inputs: [{ id: 'in', label: '输入', type: 'string', internalNodeId: 'n', internalHandle: 'data' }],
              outputs: [],
              nodes: [{ id: 'n', typeId: 'bit-shl', position: { x: 0, y: 0 }, params: {} }],
              edges: [],
            },
          ],
        },
        { lenient: false },
      ),
    ).toThrow(/类型不兼容/);
  });

  it('variables 缺失或非法的初始值：严格模式报错，YAML 容错模式回退默认值并警告', () => {
    const yaml = `
nodes: []
edges: []
variables:
  - name: count
    type: number
  - name: ratio
    type: number
    value: not-a-number
  - name: flag
    type: boolean
`;
    const parsed = parseWorkflowYAML(yaml);
    expect(parsed.variables).toEqual([
      { name: 'count', type: 'number', scope: 'global', value: '0' },
      { name: 'ratio', type: 'number', scope: 'global', value: '0' },
      { name: 'flag', type: 'boolean', scope: 'global', value: 'false' },
    ]);
    const w = parsed.warnings.join('\n');
    expect(w).toContain('缺少初始值 value');
    expect(w).toContain('回退为 “0”');
    expect(w).toContain('默认值 “false”');
    expect(() =>
      parseWorkflowJSON(JSON.stringify({ nodes: [], edges: [], variables: [{ name: 'x', type: 'number', scope: 'global', value: 'abc' }] })),
    ).toThrow(/无法解析为数字/);
  });

  it('容错处理 variables：类型缺失、重复定义与非法项给出警告并跳过', () => {
    const parsed = parseWorkflowYAML(`
nodes: []
edges: []
variables:
  - name: counter
    value: 0
  - name: counter
    type: number
    value: 5
  - name: badName!
    type: number
    value: 1
  - name: ok
    type: boolean
    value: true
    scope: local
`);
    expect(parsed.warnings.join('\n')).toContain('已按 string 处理');
    expect(parsed.warnings.join('\n')).toContain('变量定义重复');
    expect(parsed.warnings.join('\n')).toContain('已跳过该变量定义');
    expect(parsed.variables).toEqual([
      { name: 'counter', type: 'string', scope: 'global', value: '0' },
      { name: 'ok', type: 'boolean', scope: 'local', value: 'true' },
    ]);
  });
});

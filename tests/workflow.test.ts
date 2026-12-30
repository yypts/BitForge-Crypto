import { describe, expect, it } from 'vitest';
import { buildWorkflowFile, parseWorkflowJSON, workflowToJSON, WORKFLOW_APP, WORKFLOW_VERSION } from '../src/lib/workflowIO';
import { EXAMPLE_WORKFLOWS } from '../src/examples';

describe('工作流 JSON 导出 / 导入', () => {
  it('示例工作流导出后可无损导入', () => {
    for (const ex of EXAMPLE_WORKFLOWS) {
      const { nodes, edges } = ex.build();
      const file = buildWorkflowFile(nodes, edges);
      expect(file.app).toBe(WORKFLOW_APP);
      expect(file.version).toBe(WORKFLOW_VERSION);
      expect(file.nodes.length).toBe(nodes.length);
      expect(file.edges.length).toBe(edges.length);
      const parsed = parseWorkflowJSON(workflowToJSON(nodes, edges));
      expect(parsed.nodes.length).toBe(nodes.length);
      expect(parsed.edges.length).toBe(edges.length);
      for (const n of parsed.nodes) {
        const orig = nodes.find((x) => x.id === n.id)!;
        expect(n.position).toEqual(orig.position);
        expect(n.data.typeId).toBe(orig.data.typeId);
        expect(n.data.params).toEqual(orig.data.params);
        expect(n.data.label).toBe(orig.data.label);
        expect(n.type).toBe('forge');
      }
      for (const e of parsed.edges) {
        const orig = edges.find((x) => x.id === e.id)!;
        expect(e).toMatchObject({ source: orig.source, target: orig.target, sourceHandle: orig.sourceHandle, targetHandle: orig.targetHandle, type: 'data' });
      }
    }
  });

  it('缺省参数会与节点默认值合并，JSON 严格模式拒绝未知参数与非法枚举', () => {
    const text = JSON.stringify({
      app: 'BitForge Crypto',
      version: 1,
      nodes: [{ id: 'a', typeId: 'bit-extract', position: { x: 1, y: 2 }, params: { start: 8 } }],
      edges: [],
    });
    const { nodes } = parseWorkflowJSON(text);
    expect(nodes[0].data.params).toEqual({ start: 8, length: 8 });

    const withUnknown = JSON.stringify({
      app: 'BitForge Crypto',
      version: 1,
      nodes: [{ id: 'a', typeId: 'bit-extract', position: { x: 1, y: 2 }, params: { start: 8, legacy: 'x' } }],
      edges: [],
    });
    expect(() => parseWorkflowJSON(withUnknown)).toThrow(/未知参数/);

    const withBadEnum = JSON.stringify({
      app: 'BitForge Crypto',
      version: 1,
      nodes: [{ id: 'aes', typeId: 'aes-crypt', position: { x: 0, y: 0 }, params: { direction: 'decypt' } }],
      edges: [],
    });
    expect(() => parseWorkflowJSON(withBadEnum)).toThrow(/不在允许选项中/);
  });

  it('拒绝结构非法、未知类型与重复 id', () => {
    expect(() => parseWorkflowJSON('{')).toThrow(/JSON 解析失败/);
    expect(() => parseWorkflowJSON('[]')).toThrow(/根节点/);
    expect(() => parseWorkflowJSON('{"nodes":[],"edges":{}}')).toThrow(/edges 数组/);
    expect(() => parseWorkflowJSON(JSON.stringify({ version: 2, nodes: [], edges: [] }))).toThrow(/不支持的工作流版本/);
    expect(() =>
      parseWorkflowJSON(JSON.stringify({ nodes: [{ id: 'a', typeId: 'nope', position: { x: 0, y: 0 } }], edges: [] })),
    ).toThrow(/未知类型/);
    expect(() =>
      parseWorkflowJSON(
        JSON.stringify({
          nodes: [
            { id: 'a', typeId: 'text-input', position: { x: 0, y: 0 } },
            { id: 'a', typeId: 'text-input', position: { x: 0, y: 0 } },
          ],
          edges: [],
        }),
      ),
    ).toThrow(/id 重复/);
    expect(() =>
      parseWorkflowJSON(JSON.stringify({ nodes: [{ id: 'a', typeId: 'text-input', position: { x: 'bad', y: 0 } }], edges: [] })),
    ).toThrow(/position/);
    expect(() =>
      parseWorkflowJSON(JSON.stringify({ nodes: [{ id: 'a', typeId: 'text-input', position: { x: 0, y: 0 }, params: { value: ['x'] } }], edges: [] })),
    ).toThrow(/类型不受支持/);
  });

  it('校验连线：端口存在、类型兼容、不自连、不重复占用输入', () => {
    const baseNodes = [
      { id: 'in', typeId: 'text-input', position: { x: 0, y: 0 }, params: { mode: 'hex', value: 'DEAD' } },
      { id: 'u8', typeId: 'utf8-codec', position: { x: 200, y: 0 }, params: {} },
      { id: 'hex', typeId: 'hex-codec', position: { x: 200, y: 100 }, params: { mode: 'bytes-to-hex' } },
      { id: 'hex2', typeId: 'hex-codec', position: { x: 200, y: 200 }, params: { mode: 'bytes-to-hex' } },
    ];
    const mk = (edges: unknown[]) => JSON.stringify({ nodes: baseNodes, edges });
    // 字节 → 字符串类型不匹配
    expect(() => parseWorkflowJSON(mk([{ source: 'in', sourceHandle: 'out', target: 'u8', targetHandle: 'in' }]))).toThrow(/类型不匹配/);
    // 不存在的端口
    expect(() => parseWorkflowJSON(mk([{ source: 'in', sourceHandle: 'nope', target: 'hex', targetHandle: 'in' }]))).toThrow(/不存在的输出端口/);
    expect(() => parseWorkflowJSON(mk([{ source: 'in', sourceHandle: 'out', target: 'hex', targetHandle: 'nope' }]))).toThrow(/不存在的输入端口/);
    // 自连
    expect(() => parseWorkflowJSON(mk([{ source: 'hex', sourceHandle: 'out', target: 'hex', targetHandle: 'in' }]))).toThrow(/自身/);
    // 重复占用输入端口
    expect(() =>
      parseWorkflowJSON(
        mk([
          { source: 'in', sourceHandle: 'out', target: 'hex', targetHandle: 'in' },
          { source: 'in', sourceHandle: 'out', target: 'hex', targetHandle: 'in' },
        ]),
      ),
    ).toThrow(/占用/);
    // 合法连线 + 重复 edge id 自动改名
    const { edges } = parseWorkflowJSON(
      mk([
        { id: 'dup', source: 'in', sourceHandle: 'out', target: 'hex', targetHandle: 'in' },
        { id: 'dup', source: 'in', sourceHandle: 'out', target: 'hex2', targetHandle: 'in' },
      ]),
    );
    expect(edges.length).toBe(2);
    expect(edges[0]).toMatchObject({ id: 'dup', source: 'in', target: 'hex', sourceHandle: 'out', targetHandle: 'in', type: 'data' });
    expect(edges[1].id).toBe('dup-2');
    expect(edges[1].target).toBe('hex2');
  });

  it('节点数量超限时报错', () => {
    const nodes = Array.from({ length: 501 }, (_, i) => ({ id: `n${i}`, typeId: 'text-input', position: { x: 0, y: 0 }, params: {} }));
    expect(() => parseWorkflowJSON(JSON.stringify({ nodes, edges: [] }))).toThrow(/超过上限/);
  });

  it('拒绝不支持的未来版本号', () => {
    expect(() => parseWorkflowJSON(JSON.stringify({ app: 'BitForge Crypto', version: 99, nodes: [], edges: [] }))).toThrow(/不支持的工作流版本/);
    // 未提供 version 的旧格式仍可导入
    expect(parseWorkflowJSON(JSON.stringify({ nodes: [], edges: [] })).nodes).toEqual([]);
  });
});

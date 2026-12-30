import { beforeEach, describe, expect, it } from 'vitest';
import type { DataType, FlowNode } from '../src/types';
import { getNodeDef } from '../src/nodes/registry';
import { resolveInputs, resolveOutputs, typesCompatible } from '../src/nodes/types';
import { buildQuickAddCandidates } from '../src/lib/quickAdd';
import { useAppStore } from '../src/store';

function node(id: string, typeId: string): FlowNode {
  const def = getNodeDef(typeId)!;
  return { id, type: 'forge', position: { x: 0, y: 0 }, data: { typeId, params: { ...def.defaultParams } } };
}

const MATCH_ORDER = { exact: 0, specific: 1, any: 2 } as const;

describe('拖线到空白处快速添加节点', () => {
  it('下游候选：每个节点都拥有类型兼容的输入端口，且每个类型只出现一次', () => {
    for (const anchorType of ['bytes', 'string', 'number', 'boolean', 'array', 'any'] as DataType[]) {
      const candidates = buildQuickAddCandidates('downstream', anchorType);
      expect(candidates.length).toBeGreaterThan(0);
      const seen = new Set<string>();
      let lastRank = 0;
      for (const c of candidates) {
        expect(seen.has(c.def.type), `重复候选 ${c.def.type}`).toBe(false);
        seen.add(c.def.type);
        const ports = resolveInputs(c.def, { ...c.def.defaultParams, ...(c.initialParams ?? {}) });
        const port = ports.find((p) => p.id === c.portId);
        expect(port, `${c.def.type} 端口 ${c.portId}`).toBeTruthy();
        expect(port!.type).toBe(c.portType);
        expect(typesCompatible(anchorType, c.portType)).toBe(true);
        // 必须存在输入端口（text-input 等纯源节点不应出现在下游候选中）
        expect(ports.length).toBeGreaterThan(0);
        // 精确匹配排在前面
        const rank = MATCH_ORDER[c.match];
        expect(rank).toBeGreaterThanOrEqual(lastRank);
        lastRank = rank;
      }
    }
  });

  it('下游候选：字节输出优先精确匹配的字节输入节点，而不是任意类型端口', () => {
    const candidates = buildQuickAddCandidates('downstream', 'bytes');
    expect(candidates[0].match).toBe('exact');
    expect(candidates[0].portType).toBe('bytes');
    const display = candidates.find((c) => c.def.type === 'output-display');
    expect(display).toBeTruthy();
    expect(display!.match).toBe('any'); // 输出显示的输入端口是 any，排在精确匹配之后
    const rol = candidates.find((c) => c.def.type === 'bit-rol');
    expect(rol).toBeTruthy();
    expect(rol!.match).toBe('exact');
    expect(rol!.portId).toBe('data');
    // 纯源节点没有输入端口
    expect(candidates.some((c) => c.def.type === 'text-input')).toBe(false);
    // 字符串输出不能接到纯字节输入节点上，只能接 string / any
    const stringCandidates = buildQuickAddCandidates('downstream', 'string');
    expect(stringCandidates.some((c) => c.def.type === 'bit-rol')).toBe(false);
    expect(stringCandidates.every((c) => c.portType === 'string' || c.portType === 'any')).toBe(true);
  });

  it('上游候选：每个节点都拥有能输出兼容类型的端口（锚点输入为 bytes 时可找到文本输入）', () => {
    for (const anchorType of ['bytes', 'string', 'number', 'boolean', 'array', 'any'] as DataType[]) {
      const candidates = buildQuickAddCandidates('upstream', anchorType);
      expect(candidates.length).toBeGreaterThan(0);
      for (const c of candidates) {
        const ports = resolveOutputs(c.def, { ...c.def.defaultParams, ...(c.initialParams ?? {}) });
        const port = ports.find((p) => p.id === c.portId);
        expect(port, `${c.def.type} 端口 ${c.portId}`).toBeTruthy();
        expect(port!.type).toBe(c.portType);
        expect(typesCompatible(c.portType, anchorType)).toBe(true);
        expect(ports.length).toBeGreaterThan(0);
      }
    }
    const bytesUp = buildQuickAddCandidates('upstream', 'bytes');
    const src = bytesUp.find((c) => c.def.type === 'text-input');
    expect(src).toBeTruthy();
    expect(src!.match).toBe('exact');
    expect(src!.portId).toBe('out');
    // 纯输出节点（输出显示）不能出现在上游候选里
    expect(bytesUp.some((c) => c.def.type === 'output-display')).toBe(false);
    const numberUp = buildQuickAddCandidates('upstream', 'number');
    const calc = numberUp.find((c) => c.def.type === 'numeric-calc');
    expect(calc).toBeTruthy();
    expect(calc!.portType).toBe('number');
    expect(calc!.match).toBe('exact');
  });
});

describe('quickAddNode：原子创建节点并自动连线', () => {
  beforeEach(() => {
    useAppStore.setState({
      nodes: [],
      edges: [],
      past: [],
      future: [],
      runtime: {},
      logs: [],
      summary: null,
      autoRun: false,
      running: false,
      needsRun: false,
      toasts: [],
      variables: [],
      subflows: [],
      editingSubflowId: null,
      editorStack: [],
      modal: null,
      fitRequest: 0,
    });
  });

  it('从输出端口拉线到空白处：新增下游节点并连线，单步撤销同时移除两者', () => {
    useAppStore.setState({ nodes: [node('src', 'text-input')] });
    const ok = useAppStore.getState().quickAddNode('output-display', {
      direction: 'downstream',
      anchorNodeId: 'src',
      anchorHandleId: 'out',
      anchorType: 'bytes',
      newHandleId: 'in',
      flowX: 500,
      flowY: 200,
    });
    expect(ok).toBe(true);
    const st = useAppStore.getState();
    expect(st.nodes.length).toBe(2);
    const added = st.nodes.find((n) => n.id !== 'src')!;
    expect(added.data.typeId).toBe('output-display');
    expect(added.position).toEqual({ x: 524, y: 154 });
    expect(added.selected).toBe(true);
    expect(st.nodes.find((n) => n.id === 'src')!.selected).toBeFalsy();
    expect(st.edges.length).toBe(1);
    expect(st.edges[0]).toMatchObject({
      source: 'src',
      sourceHandle: 'out',
      target: added.id,
      targetHandle: 'in',
      type: 'data',
    });
    expect((st.edges[0].data as { dataType?: string }).dataType).toBe('bytes');
    expect(st.past.length).toBe(1);

    st.undo();
    const after = useAppStore.getState();
    expect(after.nodes.map((n) => n.id)).toEqual(['src']);
    expect(after.edges.length).toBe(0);
  });

  it('从输入端口反向拉线到空白处：新节点位于左侧并接到锚点输入（替换原有连线）', () => {
    const src = node('src', 'text-input');
    const display = node('outNode', 'output-display');
    useAppStore.setState({
      nodes: [src, display],
      edges: [{ id: 'old', source: 'src', sourceHandle: 'out', target: 'outNode', targetHandle: 'in', type: 'data' }],
    });
    const ok = useAppStore.getState().quickAddNode('bit-rol', {
      direction: 'upstream',
      anchorNodeId: 'outNode',
      anchorHandleId: 'in',
      anchorType: 'any',
      newHandleId: 'out',
      flowX: 300,
      flowY: 200,
    });
    expect(ok).toBe(true);
    const st = useAppStore.getState();
    expect(st.nodes.length).toBe(3);
    const added = st.nodes.find((n) => n.id !== 'src' && n.id !== 'outNode')!;
    expect(added.data.typeId).toBe('bit-rol');
    const width = getNodeDef('bit-rol')!.width ?? 288;
    expect(added.position).toEqual({ x: 300 - width - 24, y: 154 });
    // 原有输入连线被替换为新节点输出 → 锚点输入
    expect(st.edges.length).toBe(1);
    expect(st.edges[0]).toMatchObject({
      source: added.id,
      sourceHandle: 'out',
      target: 'outNode',
      targetHandle: 'in',
    });
    expect(st.edges.some((e) => e.id === 'old')).toBe(false);
  });

  it('端口不存在时拒绝添加且不产生历史记录', () => {
    useAppStore.setState({ nodes: [node('src', 'text-input')] });
    const ok = useAppStore.getState().quickAddNode('output-display', {
      direction: 'downstream',
      anchorNodeId: 'src',
      anchorHandleId: 'out',
      anchorType: 'bytes',
      newHandleId: 'not-exist',
      flowX: 500,
      flowY: 200,
    });
    expect(ok).toBe(false);
    const st = useAppStore.getState();
    expect(st.nodes.length).toBe(1);
    expect(st.edges.length).toBe(0);
    expect(st.past.length).toBe(0);
    expect(st.toasts.some((t) => t.kind === 'error')).toBe(true);
  });
});

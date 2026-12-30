import { create } from 'zustand';
import {
  applyEdgeChanges,
  applyNodeChanges,
  type Connection,
  type EdgeChange,
  type NodeChange,
} from '@xyflow/react';
import type {
  DataType,
  FlowEdge,
  FlowNode,
  LogEntry,
  NodeProgress,
  NodeRuntime,
  Params,
  PortValue,
  RunSummary,
  RuntimeStatus,
  SubflowDef,
  SubflowPort,
  ToastItem,
  VariableDef,
} from './types';
import { checkConnection,
  edgeDataForConnection, executeGraph, mergedParams, portTypeLabel } from './lib/engine';
import { getNodeDef } from './nodes/registry';
import { findPort, resolveInputs, resolveOutputs } from './nodes/types';
import { parseWorkflowJSON } from './lib/workflowIO';
import { workflowToJSON } from './lib/workflowIO';
import { parseWorkflowYAML } from './lib/yamlIO';
import { syncSubflowRegistry, subflowTypeId } from './lib/subflowRuntime';
import { isValidVariableName, parseTypedValue } from './lib/variables';
import { DEFAULT_EXAMPLE_ID, EXAMPLE_WORKFLOWS, getExampleWorkflow } from './examples';

/* ------------------------------------------------------------------ */
/* 快照、克隆与辅助类型                                                 */
/* ------------------------------------------------------------------ */

export interface GraphSnapshot {
  nodes: FlowNode[];
  edges: FlowEdge[];
  variables: VariableDef[];
  subflows: SubflowDef[];
}

export interface ClipboardData {
  nodes: FlowNode[];
  edges: FlowEdge[];
}

export interface FocusRequest {
  nodeId: string;
  n: number;
}

/** 拖拽连线释放到空白处后，快速添加节点并自动连线的请求 */
export interface QuickAddLink {
  initialParams?: Params;
  /** downstream：新节点接在锚点输出之后；upstream：新节点接在锚点输入之前 */
  direction: 'downstream' | 'upstream';
  anchorNodeId: string;
  anchorHandleId: string;
  anchorType: DataType;
  /** 新节点上用于连接的端口 id */
  newHandleId: string;
  /** 释放位置的画布坐标（新节点据此摆放） */
  flowX: number;
  flowY: number;
}

export interface RuntimeVariables {
  global: Record<string, PortValue>;
  local: Record<string, PortValue>;
}

export interface RunProgress extends NodeProgress {
  nodeId: string;
}

export type ActiveModal =
  | { type: 'variables' }
  | { type: 'subflows' }
  | { type: 'encapsulate' }
  | { type: 'importReport'; title: string; summary?: string; warnings: string[] }
  | null;

interface EditorFrame {
  nodes: FlowNode[];
  edges: FlowEdge[];
  past: GraphSnapshot[];
  future: GraphSnapshot[];
  editingSubflowId: string | null;
  runtime: Record<string, NodeRuntime>;
  logs: LogEntry[];
  summary: RunSummary | null;
  runtimeVariables: RuntimeVariables;
}

const MAX_HISTORY = 80;
const PARAM_COALESCE_MS = 800;

let idCounter = 0;
function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

let subflowCounter = 0;

function cloneNode(n: FlowNode): FlowNode {
  return {
    id: n.id,
    type: 'forge',
    position: { x: n.position.x, y: n.position.y },
    data: {
      typeId: n.data.typeId,
      params: { ...n.data.params },
      ...(n.data.label ? { label: n.data.label } : {}),
    },
  };
}

function cloneEdge(e: FlowEdge): FlowEdge {
  return {
    id: e.id,
    source: e.source,
    target: e.target,
    sourceHandle: e.sourceHandle ?? null,
    targetHandle: e.targetHandle ?? null,
    type: 'data',
    data: e.data ? { ...e.data } : { dataType: undefined },
  };
}

function cloneVariables(vars: VariableDef[]): VariableDef[] {
  return vars.map((v) => ({ ...v }));
}

function cloneSubflow(sf: SubflowDef): SubflowDef {
  return {
    ...sf,
    inputs: sf.inputs.map((p) => ({ ...p })),
    outputs: sf.outputs.map((p) => ({ ...p })),
    nodes: sf.nodes.map(cloneNode),
    edges: sf.edges.map(cloneEdge),
  };
}

function cloneSubflows(list: SubflowDef[]): SubflowDef[] {
  return list.map(cloneSubflow);
}

function makeSnapshot(nodes: FlowNode[], edges: FlowEdge[], variables: VariableDef[], subflows: SubflowDef[]): GraphSnapshot {
  return { nodes: nodes.map(cloneNode), edges: edges.map(cloneEdge), variables: cloneVariables(variables), subflows: cloneSubflows(subflows) };
}

function cloneSnapshot(s: GraphSnapshot): GraphSnapshot {
  return makeSnapshot(s.nodes, s.edges, s.variables, s.subflows);
}

function snapshotKey(s: GraphSnapshot): string {
  return JSON.stringify({
    n: s.nodes.map((n) => [n.id, n.position.x, n.position.y, n.data.typeId, n.data.params, n.data.label ?? '']),
    e: s.edges.map((e) => [e.id, e.source, e.sourceHandle, e.target, e.targetHandle]),
  });
}

function trimHistory(list: GraphSnapshot[]): GraphSnapshot[] {
  return list.length > MAX_HISTORY ? list.slice(list.length - MAX_HISTORY) : list;
}

/** 取消所有连线选中态（React Flow 框选节点时会联动选中相邻连线，编程式改变选中节点前先清理，避免误删） */
function clearSelectedEdges(edges: FlowEdge[]): FlowEdge[] {
  return edges.some((e) => e.selected) ? edges.map((e) => (e.selected ? { ...e, selected: false } : e)) : edges;
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function persistSubflowGraph(subflows: SubflowDef[], id: string, nodes: FlowNode[], edges: FlowEdge[]): SubflowDef[] {
  return subflows.map((sf) =>
    sf.id === id ? { ...sf, nodes: nodes.map(cloneNode), edges: edges.map(cloneEdge), updatedAt: Date.now() } : sf,
  );
}

function shortLabel(text: string, max = 24): string {
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : text;
}

interface DerivedPorts {
  inputs: SubflowPort[];
  outputs: SubflowPort[];
  inputByTarget: Map<string, string>;
  outputBySource: Map<string, string>;
}

/** 根据选中的节点自动推导子工作流对外端口：边界输入 + 未连接的必填输入；边界输出 + 未连接的输出 */
function deriveSubflowPorts(selectedIds: Set<string>, nodes: FlowNode[], edges: FlowEdge[]): DerivedPorts {
  const inputs: SubflowPort[] = [];
  const outputs: SubflowPort[] = [];
  const inputByTarget = new Map<string, string>();
  const outputBySource = new Map<string, string>();
  let inIdx = 0;
  let outIdx = 0;
  const inputByExternalSource = new Map<string, SubflowPort>();
  for (const node of nodes) {
    if (!selectedIds.has(node.id)) continue;
    const def = getNodeDef(node.data.typeId);
    if (!def) throw new Error(`选中节点包含未知类型：${node.data.typeId}`);
    const p = mergedParams(def, node.data.params);
    const nodeTitle = node.data.label?.trim() || def.title;
    for (const port of resolveInputs(def, p)) {
      const incoming = edges.find((e) => e.target === node.id && (e.targetHandle ?? null) === port.id);
      const externalIncoming = Boolean(incoming && !selectedIds.has(incoming.source));
      const unconnectedRequired = !incoming && !port.optional;
      if (externalIncoming && incoming) {
        const srcKey = `${incoming.source}\u0000${incoming.sourceHandle ?? 'out'}\u0000${port.type}`;
        const existing = inputByExternalSource.get(srcKey);
        if (existing) {
          existing.internalTargets = existing.internalTargets ?? [
            { nodeId: existing.internalNodeId, handle: existing.internalHandle },
          ];
          existing.internalTargets.push({ nodeId: node.id, handle: port.id });
          inputByTarget.set(`${node.id}\u0000${port.id}`, existing.id);
          continue;
        }
        inIdx++;
        const id = `in${inIdx}`;
        const sp: SubflowPort = {
          id,
          label: shortLabel(`${nodeTitle}·${port.label}`),
          type: port.type,
          internalNodeId: node.id,
          internalHandle: port.id,
        };
        inputs.push(sp);
        inputByExternalSource.set(srcKey, sp);
        inputByTarget.set(`${node.id}\u0000${port.id}`, id);
      } else if (unconnectedRequired) {
        inIdx++;
        const id = `in${inIdx}`;
        inputs.push({ id, label: shortLabel(`${nodeTitle}·${port.label}`), type: port.type, internalNodeId: node.id, internalHandle: port.id });
        inputByTarget.set(`${node.id}\u0000${port.id}`, id);
      }
    }
    for (const port of resolveOutputs(def, p)) {
      const outgoing = edges.filter((e) => e.source === node.id && (e.sourceHandle ?? null) === port.id);
      const externalOutgoing = outgoing.some((e) => !selectedIds.has(e.target));
      const unconnected = outgoing.length === 0;
      if (externalOutgoing || unconnected) {
        outIdx++;
        const id = `out${outIdx}`;
        outputs.push({ id, label: shortLabel(`${nodeTitle}·${port.label}`), type: port.type, internalNodeId: node.id, internalHandle: port.id });
        outputBySource.set(`${node.id}\u0000${port.id}`, id);
      }
    }
  }
  return { inputs, outputs, inputByTarget, outputBySource };
}

function countSubflowRefs(id: string, nodes: FlowNode[], subflows: SubflowDef[]): number {
  const typeId = subflowTypeId(id);
  let count = nodes.filter((n) => n.data.typeId === typeId).length;
  for (const sf of subflows) {
    if (sf.id === id) continue;
    count += sf.nodes.filter((n) => n.data.typeId === typeId).length;
  }
  return count;
}

/* ------------------------------------------------------------------ */
/* Store 接口                                                           */
/* ------------------------------------------------------------------ */

export interface AppState {
  nodes: FlowNode[];
  edges: FlowEdge[];
  runtime: Record<string, NodeRuntime>;
  logs: LogEntry[];
  summary: RunSummary | null;
  autoRun: boolean;
  autosaveEnabled: boolean;
  hasUnsavedChanges: boolean;
  running: boolean;
  needsRun: boolean;
  past: GraphSnapshot[];
  future: GraphSnapshot[];
  clipboard: ClipboardData | null;
  toasts: ToastItem[];
  /** 本轮参数/连线状态下已放行的断点节点 id */
  resumed: string[];
  fitRequest: number;
  focusRequest: FocusRequest | null;
  /** 工作流变量定义（全局 / 顶层局部初始值） */
  variables: VariableDef[];
  /** 最近一次运行结束后的变量值快照 */
  runtimeVariables: RuntimeVariables;
  /** 已封装的子工作流定义 */
  subflows: SubflowDef[];
  /** 子工作流定义变更计数，用于驱动界面重新解析注册表 */
  subflowRevision: number;
  /** 当前正在独立编辑的子工作流 id（null 表示主画布） */
  editingSubflowId: string | null;
  editorStack: EditorFrame[];
  /** 运行期间的实时进度（循环迭代 / 密钥爆破进度） */
  runProgress: RunProgress | null;
  modal: ActiveModal;

  notify: (kind: ToastItem['kind'], text: string) => void;
  dismissToast: (id: number) => void;
  runNow: () => Promise<void>;
  cancelRun: () => void;
  toggleAutoRun: () => void;
  toggleAutosave: () => void;
  markSaved: () => void;

  addNode: (typeId: string, position: { x: number; y: number }) => void;
  /** 拖线到空白处后：原子地创建节点并连接到锚点端口（单步可撤销） */
  quickAddNode: (typeId: string, link: QuickAddLink) => boolean;
  updateParam: (nodeId: string, key: string, value: string | number | boolean) => void;
  updateNodeLabel: (nodeId: string, label: string) => void;
  applyNodesChange: (changes: NodeChange<FlowNode>[]) => void;
  applyEdgesChange: (changes: EdgeChange<FlowEdge>[]) => void;
  connect: (connection: Connection) => boolean;
  deleteSelected: () => void;
  deleteNode: (nodeId: string) => void;
  copySelected: () => void;
  pasteClipboard: () => void;
  undo: () => void;
  redo: () => void;
  clearCanvas: () => void;
  loadExample: (id: string) => void;
  importWorkflow: (text: string) => boolean;
  importWorkflowYAML: (text: string) => boolean;
  resumeBreakpoint: (nodeId: string) => void;
  beginDrag: () => void;
  endDrag: () => void;
  focusNode: (nodeId: string) => void;

  openModal: (modal: ActiveModal) => void;
  closeModal: () => void;
  setVariables: (defs: VariableDef[]) => boolean;

  createSubflowFromSelection: (name: string, description: string) => string | null;
  updateSubflow: (
    id: string,
    patch: { name?: string; description?: string; inputs?: SubflowPort[]; outputs?: SubflowPort[] },
  ) => boolean;
  deleteSubflow: (id: string) => boolean;
  enterSubflowEditor: (id: string) => void;
  exitSubflowEditor: () => void;
  flushCurrentSubflow: () => void;
}

// 非响应式的模块级调度状态
let runTimer: ReturnType<typeof setTimeout> | null = null;
let runSeq = 0;
let activeAbort: AbortController | null = null;
let lastParamEdit: { key: string; at: number } | null = null;
let dragBaseline: GraphSnapshot | null = null;
let toastSeq = 0;
let pasteCount = 0;
let focusSeq = 0;

const initialGraph = getExampleWorkflow(DEFAULT_EXAMPLE_ID).build();

export const useAppStore = create<AppState>((set, get) => {
  const snapshotNow = (): GraphSnapshot => makeSnapshot(get().nodes, get().edges, get().variables, get().subflows);

  let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleAutosave = () => {
    if (!get().autosaveEnabled) return;
    if (autosaveTimer) clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(() => {
      autosaveTimer = null;
      const s = get();
      if (!s.autosaveEnabled || s.editingSubflowId !== null) return;
      try {
        localStorage.setItem(
          'bitforge:autosave-workflow',
          workflowToJSON(s.nodes, s.edges, s.variables, s.subflows, { validate: false }),
        );
      } catch {
        /* ignore */
      }
    }, 600);
  };

  const clearRunTimer = () => {
    if (runTimer) {
      clearTimeout(runTimer);
      runTimer = null;
    }
  };

  const abortActive = () => {
    if (activeAbort) {
      activeAbort.abort();
      activeAbort = null;
    }
  };

  const scheduleRun = (delay = 120) => {
    clearRunTimer();
    runTimer = setTimeout(() => {
      runTimer = null;
      void get().runNow();
    }, delay);
  };

  /** 图结构 / 参数 / 变量 / 子工作流定义发生变化：中止在途运行、标记待运行，并在自动运行模式下防抖重跑 */
  const invalidate = (delay = 120) => {
    set({ hasUnsavedChanges: true });
    scheduleAutosave();
    runSeq += 1; // 让在途的旧运行结果失效
    abortActive();
    set({ needsRun: true, resumed: [], running: false, runProgress: null });
    if (get().autoRun) scheduleRun(delay);
  };

  /** 将 before 快照压入撤销栈并清空重做栈，同时应用 patch */
  const commitHistory = (before: GraphSnapshot, patch: Partial<AppState>) => {
    lastParamEdit = null;
    dragBaseline = null;
    const past = trimHistory([...get().past, before]);
    set({ ...patch, past, future: [] } as Partial<AppState>);
  };

  const removeNodeIds = (ids: Set<string>) => {
    if (ids.size === 0) return;
    const before = snapshotNow();
    const nodes = get().nodes.filter((n) => !ids.has(n.id));
    const edges = get().edges.filter((e) => !ids.has(e.source) && !ids.has(e.target));
    if (nodes.length === get().nodes.length) return;
    commitHistory(before, { nodes, edges });
    invalidate(120);
  };

  const restore = (snap: GraphSnapshot, past: GraphSnapshot[], future: GraphSnapshot[]) => {
    lastParamEdit = null;
    dragBaseline = null;
    const restored = cloneSnapshot(snap);
    const subflows = cloneSubflows(restored.subflows);
    syncSubflowRegistry(subflows);
    set({
      nodes: restored.nodes,
      edges: restored.edges,
      variables: restored.variables,
      subflows,
      subflowRevision: get().subflowRevision + 1,
      past,
      future,
      runtime: {},
      logs: [],
      summary: null,
      runtimeVariables: { global: {}, local: {} },
    });
    invalidate(80);
  };

  const applyImported = (
    parsed: { nodes: FlowNode[]; edges: FlowEdge[]; variables: VariableDef[]; subflows: SubflowDef[] },
    sourceLabel: string,
    warnings: string[],
  ) => {
    const before = snapshotNow();
    const newSubflows = cloneSubflows(parsed.subflows);
    syncSubflowRegistry(newSubflows);
    commitHistory(before, {
      nodes: parsed.nodes.map(cloneNode),
      edges: parsed.edges.map(cloneEdge),
      variables: cloneVariables(parsed.variables),
      subflows: newSubflows,
      subflowRevision: get().subflowRevision + 1,
      runtime: {},
      logs: [],
      summary: null,
      runtimeVariables: { global: {}, local: {} },
      editingSubflowId: null,
      editorStack: [],
      fitRequest: get().fitRequest + 1,
    });
    invalidate(50);
    const summary = `来源：${sourceLabel}；${parsed.nodes.length} 个节点、${parsed.edges.length} 条连线、${parsed.variables.length} 个变量定义、${parsed.subflows.length} 个子工作流`;
    if (warnings.length > 0) {
      set({ modal: { type: 'importReport', title: 'YAML 导入完成（含警告）', summary, warnings } });
      get().notify('warning', `YAML 导入完成，但有 ${warnings.length} 条警告，请查看提示窗口`);
    } else {
      get().notify('success', `导入成功（${sourceLabel}）：${parsed.nodes.length} 个节点、${parsed.edges.length} 条连线`);
    }
  };

  return {
    nodes: initialGraph.nodes,
    edges: initialGraph.edges,
    runtime: {},
    logs: [],
    summary: null,
    autoRun: true,
    autosaveEnabled: (() => {
      try { return typeof localStorage !== 'undefined' && localStorage.getItem('bitforge:autosave-enabled') === '1'; } catch { return false; }
    })(),
    hasUnsavedChanges: false,
    running: false,
    needsRun: true,
    past: [],
    future: [],
    clipboard: null,
    toasts: [],
    resumed: [],
    fitRequest: 0,
    focusRequest: null,
    variables: [],
    runtimeVariables: { global: {}, local: {} },
    subflows: [],
    subflowRevision: 0,
    editingSubflowId: null,
    editorStack: [],
    runProgress: null,
    modal: null,

    notify: (kind, text) => {
      toastSeq += 1;
      const id = toastSeq;
      set((s) => ({ toasts: [...s.toasts.slice(-3), { id, kind, text }] }));
      setTimeout(() => {
        set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
      }, 4800);
    },

    dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

    runNow: async () => {
      clearRunTimer();
      if (activeAbort) activeAbort.abort();
      const controller = new AbortController();
      activeAbort = controller;
      const seq = ++runSeq;
      set({ running: true, runProgress: null });
      const st = get();
      const nodes = st.nodes;
      const edges = st.edges;
      const variables = st.variables;
      const subflows = st.subflows;
      const resumed = new Set(st.resumed);
      try {
        const result = await executeGraph(nodes, edges, {
          resumed,
          variables,
          subflows,
          signal: controller.signal,
          onProgress: (nodeId, progress) => {
            if (seq === runSeq) set({ runProgress: { nodeId, ...progress } });
          },
        });
        if (activeAbort === controller) activeAbort = null;
        if (seq !== runSeq) return; // 已有更新的图变更或运行
        set({
          runtime: result.runtime,
          logs: result.logs,
          summary: result.summary,
          running: false,
          needsRun: false,
          runtimeVariables: result.variables,
          runProgress: null,
        });
      } catch (e) {
        if (activeAbort === controller) activeAbort = null;
        if (seq !== runSeq) return;
        set({ running: false, needsRun: false, runProgress: null });
        get().notify('error', `执行引擎异常：${errText(e)}`);
      }
    },

    cancelRun: () => {
      if (!get().running) return;
      if (activeAbort) {
        activeAbort.abort();
        get().notify('info', '已请求中断，正在停止当前节点并保留已产生的部分结果…');
      }
    },

    toggleAutoRun: () => {
      const next = !get().autoRun;
      if (!next) clearRunTimer();
      set({ autoRun: next });
      if (next && get().needsRun) scheduleRun(60);
    },

    toggleAutosave: () => {
      const next = !get().autosaveEnabled;
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('bitforge:autosave-enabled', next ? '1' : '0');
          if (!next) localStorage.removeItem('bitforge:autosave-workflow');
        }
      } catch {
        /* ignore storage quota/privacy errors */
      }
      set({ autosaveEnabled: next });
      if (next) {
        try {
          const s = get();
          localStorage.setItem(
            'bitforge:autosave-workflow',
            workflowToJSON(s.nodes, s.edges, s.variables, s.subflows, { validate: false }),
          );
        } catch {
          /* ignore */
        }
        get().notify('warning', '已开启本地自动保存（注意：节点中的密钥/口令会以明文保存在浏览器 localStorage，请勿在公共设备上开启）');
      } else {
        get().notify('info', '已关闭本地自动保存并清除本地缓存');
      }
    },

    markSaved: () => set({ hasUnsavedChanges: false }),

    addNode: (typeId, position) => {
      const def = getNodeDef(typeId);
      if (!def) {
        get().notify('error', `未知节点类型：${typeId}`);
        return;
      }
      const before = snapshotNow();
      const node: FlowNode = {
        id: nextId(typeId.replace(/[^a-zA-Z0-9_-]/g, '-')),
        type: 'forge',
        position: { x: position.x, y: position.y },
        data: { typeId, params: { ...def.defaultParams } },
        selected: true,
      };
      const nodes = [...get().nodes.map((n) => (n.selected ? { ...n, selected: false } : n)), node];
      commitHistory(before, { nodes, edges: clearSelectedEdges(get().edges) });
      invalidate(120);
    },

    quickAddNode: (typeId, link) => {
      const def = getNodeDef(typeId);
      if (!def) {
        get().notify('error', `未知节点类型：${typeId}`);
        return false;
      }
      const state = get();
      const anchorNode = state.nodes.find((n) => n.id === link.anchorNodeId);
      if (!anchorNode) {
        get().notify('error', '原节点已不存在，无法快速添加');
        return false;
      }
      const width = def.width ?? 288;
      const position =
        link.direction === 'downstream'
          ? { x: link.flowX + 24, y: link.flowY - 46 }
          : { x: link.flowX - width - 24, y: link.flowY - 46 };
      const before = snapshotNow();
      const newId = nextId(typeId.replace(/[^a-zA-Z0-9_-]/g, '-'));
      const node: FlowNode = {
        id: newId,
        type: 'forge',
        position,
        data: { typeId, params: { ...def.defaultParams, ...(link.initialParams ?? {}) } },
        selected: true,
      };
      const nodes = [...state.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)), node];
      const connection: Connection =
        link.direction === 'downstream'
          ? { source: link.anchorNodeId, sourceHandle: link.anchorHandleId, target: newId, targetHandle: link.newHandleId }
          : { source: newId, sourceHandle: link.newHandleId, target: link.anchorNodeId, targetHandle: link.anchorHandleId };
      // 反向快速添加时，若锚点输入已有连线，则替换原有连线
      const baseEdges =
        link.direction === 'upstream'
          ? state.edges.filter(
              (e) => !(e.target === link.anchorNodeId && (e.targetHandle ?? null) === link.anchorHandleId),
            )
          : state.edges;
      const check = checkConnection(nodes, baseEdges, connection);
      if (!check.ok) {
        get().notify('error', check.reason ?? '无法连接');
        return false;
      }
      const edge: FlowEdge = {
        id: nextId('edge'),
        source: connection.source!,
        target: connection.target!,
        sourceHandle: connection.sourceHandle ?? null,
        targetHandle: connection.targetHandle ?? null,
        type: 'data',
        data: edgeDataForConnection(check),
      };
      commitHistory(before, { nodes, edges: [...clearSelectedEdges(baseEdges), edge] });
      invalidate(90);
      get().notify(
        'success',
        `已添加并连接：${check.sourceLabel} → ${check.targetLabel}（${portTypeLabel(check.sourceType ?? 'any')}）`,
      );
      return true;
    },

    updateParam: (nodeId, key, value) => {
      const nodesNow = get().nodes;
      const target = nodesNow.find((n) => n.id === nodeId);
      if (!target) return;
      if (target.data.params[key] === value) return;
      const now = Date.now();
      const editKey = `${nodeId}:${key}`;
      if (!lastParamEdit || lastParamEdit.key !== editKey || now - lastParamEdit.at > PARAM_COALESCE_MS) {
        const before = snapshotNow();
        const past = trimHistory([...get().past, before]);
        lastParamEdit = { key: editKey, at: now };
        set({ past, future: [] });
      } else {
        lastParamEdit.at = now;
      }
      const nextParams = { ...target.data.params, [key]: value } as Params;
      const nodes = nodesNow.map((n) =>
        n.id === nodeId ? { ...n, data: { ...n.data, params: nextParams } } : n,
      );
      const def = getNodeDef(target.data.typeId);
      let nextEdges = get().edges;
      if (def) {
        const merged = mergedParams(def, nextParams);
        const validIn = new Set(resolveInputs(def, merged).map((p) => p.id));
        const validOut = new Set(resolveOutputs(def, merged).map((p) => p.id));
        const removed: string[] = [];
        nextEdges = nextEdges.filter((e) => {
          if (e.target === nodeId && e.targetHandle && !validIn.has(e.targetHandle)) {
            removed.push(`输入端口 “${e.targetHandle}”`);
            return false;
          }
          if (e.source === nodeId && e.sourceHandle && !validOut.has(e.sourceHandle)) {
            removed.push(`输出端口 “${e.sourceHandle}”`);
            return false;
          }
          return true;
        });
        if (removed.length > 0) {
          get().notify('warning', `参数变更移除了 ${removed.join('、')}，已自动断开 ${removed.length} 条失效连线`);
        }
      }
      set({ nodes, edges: nextEdges });
      invalidate(140);
    },

    updateNodeLabel: (nodeId, label) => {
      const nodesNow = get().nodes;
      const target = nodesNow.find((n) => n.id === nodeId);
      if (!target) return;
      const trimmed = label.trim();
      const current = target.data.label ?? '';
      if (trimmed === current) return;
      const before = snapshotNow();
      const nodes = nodesNow.map((n) =>
        n.id === nodeId
          ? { ...n, data: { ...n.data, label: trimmed || undefined } }
          : n,
      );
      commitHistory(before, { nodes });
      set({ hasUnsavedChanges: true });
      scheduleAutosave();
    },

    applyNodesChange: (changes) => {
      if (changes.length === 0) return;
      const removals = changes.filter((c) => c.type === 'remove');
      if (removals.length > 0) {
        const removedIds = new Set(removals.map((c) => (c as { id: string }).id));
        const before = snapshotNow();
        const nodes = applyNodeChanges(changes, get().nodes);
        const edges = get().edges.filter((e) => !removedIds.has(e.source) && !removedIds.has(e.target));
        commitHistory(before, { nodes, edges });
        invalidate(120);
        return;
      }
      const nodes = applyNodeChanges(changes, get().nodes);
      set({ nodes });
      const dragFinished = changes.some((c) => c.type === 'position' && c.dragging === false);
      if (dragFinished) {
        const hasVarWriters = nodes.some((n) => {
          const d = getNodeDef(n.data.typeId);
          return Boolean(d?.varWrites && d.varWrites(mergedParams(d, n.data.params)).length > 0);
        });
        if (hasVarWriters) {
          set({ needsRun: true, hasUnsavedChanges: true });
          scheduleAutosave();
        }
      }
    },

    applyEdgesChange: (changes) => {
      if (changes.length === 0) return;
      const removals = changes.filter((c) => c.type === 'remove');
      const edges = applyEdgeChanges(changes, get().edges);
      if (removals.length > 0) {
        const before = snapshotNow();
        commitHistory(before, { edges });
        invalidate(120);
        return;
      }
      set({ edges });
    },

    connect: (connection) => {
      const check = checkConnection(get().nodes, get().edges, connection);
      if (!check.ok) {
        get().notify('error', check.reason ?? '无法连接');
        return false;
      }
      const before = snapshotNow();
      const edge: FlowEdge = {
        id: nextId('edge'),
        source: connection.source,
        target: connection.target,
        sourceHandle: connection.sourceHandle ?? null,
        targetHandle: connection.targetHandle ?? null,
        type: 'data',
        data: { dataType: check.sourceType },
      };
      commitHistory(before, { edges: [...get().edges, edge] });
      invalidate(90);
      get().notify('success', `已连接：${check.sourceLabel} → ${check.targetLabel}（${portTypeLabel(check.sourceType ?? 'any')}）`);
      return true;
    },

    deleteSelected: () => {
      const selectedNodes = get().nodes.filter((n) => n.selected);
      const selectedEdges = get().edges.filter((e) => e.selected);
      if (selectedNodes.length === 0 && selectedEdges.length === 0) {
        get().notify('info', '请先选中要删除的节点或连线（按住 Shift 可框选 / 多选）');
        return;
      }
      const ids = new Set(selectedNodes.map((n) => n.id));
      const before = snapshotNow();
      const nodes = get().nodes.filter((n) => !ids.has(n.id));
      const edges = get().edges.filter((e) => !ids.has(e.source) && !ids.has(e.target) && !e.selected);
      commitHistory(before, { nodes, edges });
      invalidate(120);
    },

    deleteNode: (nodeId) => removeNodeIds(new Set([nodeId])),

    copySelected: () => {
      const selected = get().nodes.filter((n) => n.selected);
      if (selected.length === 0) {
        get().notify('info', '请先选中要复制的节点（按住 Shift 可多选）');
        return;
      }
      const ids = new Set(selected.map((n) => n.id));
      const edges = get().edges.filter((e) => ids.has(e.source) && ids.has(e.target));
      set({ clipboard: { nodes: selected.map(cloneNode), edges: edges.map(cloneEdge) } });
      pasteCount = 0;
      get().notify('info', `已复制 ${selected.length} 个节点，按 Ctrl+V 粘贴`);
    },

    pasteClipboard: () => {
      const clip = get().clipboard;
      if (!clip || clip.nodes.length === 0) {
        get().notify('info', '剪贴板为空，请先选中节点并按 Ctrl+C');
        return;
      }
      const missingType = clip.nodes.find((n) => !getNodeDef(n.data.typeId));
      if (missingType) {
        get().notify('error', `无法粘贴：剪贴板中的节点类型 ${missingType.data.typeId} 已不存在（可能对应的子工作流已被删除或撤销）`);
        return;
      }
      pasteCount += 1;
      const offset = 36 * pasteCount;
      const before = snapshotNow();
      const idMap = new Map<string, string>();
      const newNodes: FlowNode[] = clip.nodes.map((n) => {
        const newId = nextId(n.data.typeId.replace(/[^a-zA-Z0-9_-]/g, '-'));
        idMap.set(n.id, newId);
        return {
          id: newId,
          type: 'forge',
          position: { x: n.position.x + offset, y: n.position.y + offset },
          data: {
            typeId: n.data.typeId,
            params: { ...n.data.params },
            ...(n.data.label ? { label: n.data.label } : {}),
          },
          selected: true,
        };
      });
      const newEdges: FlowEdge[] = clip.edges
        .filter((e) => idMap.has(e.source) && idMap.has(e.target))
        .map((e) => ({
          id: nextId('edge'),
          source: idMap.get(e.source)!,
          target: idMap.get(e.target)!,
          sourceHandle: e.sourceHandle ?? null,
          targetHandle: e.targetHandle ?? null,
          type: 'data',
          data: e.data ? { ...e.data } : {},
        }));
      const nodes = [...get().nodes.map((n) => (n.selected ? { ...n, selected: false } : n)), ...newNodes];
      commitHistory(before, { nodes, edges: [...clearSelectedEdges(get().edges), ...newEdges] });
      invalidate(120);
      get().notify('success', `已粘贴 ${newNodes.length} 个节点和 ${newEdges.length} 条连线`);
    },

    undo: () => {
      const past = get().past;
      if (past.length === 0) {
        get().notify('info', '没有可撤销的操作');
        return;
      }
      const current = snapshotNow();
      const prev = past[past.length - 1];
      restore(prev, past.slice(0, -1), [current, ...get().future].slice(0, MAX_HISTORY));
    },

    redo: () => {
      const future = get().future;
      if (future.length === 0) {
        get().notify('info', '没有可重做的操作');
        return;
      }
      const current = snapshotNow();
      const next = future[0];
      restore(next, trimHistory([...get().past, current]), future.slice(1));
    },

    clearCanvas: () => {
      const before = snapshotNow();
      commitHistory(before, { nodes: [], edges: [], runtime: {}, logs: [], summary: null, runtimeVariables: { global: {}, local: {} } });
      invalidate(100);
      get().notify('info', '画布已清空，可通过“撤销”恢复');
    },

    loadExample: (id) => {
      if (get().editingSubflowId) {
        get().notify('error', '正在编辑子工作流，请先点击顶部“返回主画布”后再加载示例');
        return;
      }
      const ex = getExampleWorkflow(id);
      const built = ex.build();
      const before = snapshotNow();
      const newSubflows: SubflowDef[] = [];
      syncSubflowRegistry(newSubflows);
      commitHistory(before, {
        nodes: built.nodes.map(cloneNode),
        edges: built.edges.map(cloneEdge),
        variables: [],
        subflows: newSubflows,
        subflowRevision: get().subflowRevision + 1,
        runtime: {},
        logs: [],
        summary: null,
        runtimeVariables: { global: {}, local: {} },
        editingSubflowId: null,
        editorStack: [],
        fitRequest: get().fitRequest + 1,
      });
      invalidate(50);
      get().notify('info', `已加载示例：${ex.name}（可撤销）`);
    },

    importWorkflow: (text) => {
      if (get().editingSubflowId) {
        get().notify('error', '正在编辑子工作流，请先点击顶部“返回主画布”后再导入');
        return false;
      }
      try {
        const parsed = parseWorkflowJSON(text);
        applyImported(parsed, 'JSON', []);
        return true;
      } catch (e) {
        get().notify('error', `导入失败（JSON）：${errText(e)}`);
        return false;
      }
    },

    importWorkflowYAML: (text) => {
      if (get().editingSubflowId) {
        get().notify('error', '正在编辑子工作流，请先点击顶部“返回主画布”后再导入');
        return false;
      }
      try {
        const parsed = parseWorkflowYAML(text);
        applyImported(parsed, 'YAML', parsed.warnings);
        return true;
      } catch (e) {
        get().notify('error', `YAML 导入失败：${errText(e)}`);
        return false;
      }
    },

    resumeBreakpoint: (nodeId) => {
      if (!get().resumed.includes(nodeId)) set({ resumed: [...get().resumed, nodeId] });
      clearRunTimer();
      void get().runNow();
    },

    beginDrag: () => {
      if (!dragBaseline) dragBaseline = snapshotNow();
    },

    endDrag: () => {
      if (!dragBaseline) return;
      const before = dragBaseline;
      dragBaseline = null;
      const after = snapshotNow();
      if (snapshotKey(before) !== snapshotKey(after)) {
        lastParamEdit = null;
        set({ past: trimHistory([...get().past, before]), future: [] });
      }
    },

    focusNode: (nodeId) => {
      focusSeq += 1;
      set((s) => ({
        focusRequest: { nodeId, n: focusSeq },
        nodes: s.nodes.map((n) => (n.selected ? { ...n, selected: n.id === nodeId } : n.id === nodeId ? { ...n, selected: true } : n)),
        edges: clearSelectedEdges(s.edges),
      }));
    },

    openModal: (modal) => {
      if (modal?.type === 'subflows' && get().editingSubflowId) get().flushCurrentSubflow();
      set({ modal });
    },

    closeModal: () => set({ modal: null }),

    setVariables: (defs) => {
      try {
        const cleaned: VariableDef[] = [];
        const seen = new Set<string>();
        for (const def of defs) {
          const name = (def.name ?? '').trim();
          if (!name) throw new Error('变量名不能为空');
          if (!isValidVariableName(name)) throw new Error(`变量名 “${name}” 不合法：需以字母、下划线或中文开头，只能包含字母、数字、下划线与中文`);
          const scope = def.scope === 'local' ? 'local' : 'global';
          const key = `${scope}\u0000${name}`;
          if (seen.has(key)) throw new Error(`变量定义重复：${scope === 'global' ? '全局' : '局部'}变量 “${name}”`);
          seen.add(key);
          if (!['string', 'number', 'bytes', 'boolean'].includes(def.type)) throw new Error(`变量 “${name}” 的类型不受支持`);
          parseTypedValue(def.type, def.value, `变量“${name}”的初始值`);
          cleaned.push({ name, type: def.type, scope, value: def.value, ...(def.description?.trim() ? { description: def.description.trim() } : {}) });
        }
        const before = snapshotNow();
        commitHistory(before, { variables: cleaned });
        invalidate(120);
        get().notify('success', `已保存 ${cleaned.length} 个变量定义，工作流将按新初始值重新计算`);
        return true;
      } catch (e) {
        get().notify('error', `变量定义错误：${errText(e)}`);
        return false;
      }
    },

    createSubflowFromSelection: (name, description) => {
      const state = get();
      const selected = state.nodes.filter((n) => n.selected);
      if (selected.length === 0) {
        get().notify('error', '请先在画布上选中至少一个节点，再封装为子工作流');
        return null;
      }
      let derived: DerivedPorts;
      try {
        derived = deriveSubflowPorts(new Set(selected.map((n) => n.id)), state.nodes, state.edges);
      } catch (e) {
        get().notify('error', `无法封装：${errText(e)}`);
        return null;
      }
      const before = snapshotNow();
      const ids = new Set(selected.map((n) => n.id));
      subflowCounter += 1;
      const sfId = `sf-${Date.now().toString(36)}-${subflowCounter.toString(36)}`;
      const now = Date.now();
      const selectedDef = [...selected].sort(
        (a, b) => a.position.y - b.position.y || a.position.x - b.position.x,
      );
      const newSf: SubflowDef = {
        id: sfId,
        name: name.trim() || '自定义子工作流',
        ...(description.trim() ? { description: description.trim() } : {}),
        inputs: derived.inputs,
        outputs: derived.outputs,
        nodes: selectedDef.map(cloneNode),
        edges: state.edges.filter((e) => ids.has(e.source) && ids.has(e.target)).map(cloneEdge),
        createdAt: now,
        updatedAt: now,
      };
      const subNode: FlowNode = {
        id: nextId('subflow'),
        type: 'forge',
        position: {
          x: Math.min(...selected.map((n) => n.position.x)),
          y: Math.min(...selected.map((n) => n.position.y)),
        },
        data: { typeId: subflowTypeId(sfId), params: {} },
        selected: true,
      };
      const keptNodes = state.nodes.filter((n) => !ids.has(n.id)).map((n) => (n.selected ? { ...n, selected: false } : n));
      const nodes = [...keptNodes, subNode];
      const edges: FlowEdge[] = [];
      for (const edge of state.edges) {
        const srcIn = ids.has(edge.source);
        const tgtIn = ids.has(edge.target);
        if (srcIn && tgtIn) continue; // 内部连线进入子工作流
        if (!srcIn && tgtIn) {
          const portId = derived.inputByTarget.get(`${edge.target}\u0000${edge.targetHandle ?? ''}`);
          if (!portId) continue;
          edges.push({ ...cloneEdge(edge), target: subNode.id, targetHandle: portId });
        } else if (srcIn && !tgtIn) {
          const portId = derived.outputBySource.get(`${edge.source}\u0000${edge.sourceHandle ?? ''}`);
          if (!portId) continue;
          edges.push({ ...cloneEdge(edge), source: subNode.id, sourceHandle: portId });
        } else {
          edges.push(cloneEdge(edge));
        }
      }
      const newSubflows = [...cloneSubflows(state.subflows), newSf];
      syncSubflowRegistry(newSubflows);
      commitHistory(before, {
        nodes,
        edges: clearSelectedEdges(edges),
        subflows: newSubflows,
        subflowRevision: state.subflowRevision + 1,
      });
      invalidate(120);
      get().notify(
        'success',
        `已封装为子工作流「${newSf.name}」：${newSf.nodes.length} 个内部节点，暴露 ${newSf.inputs.length} 个输入端口、${newSf.outputs.length} 个输出端口；可在“子工作流”面板中编辑端口或双击节点进入内部编辑`,
      );
      return sfId;
    },

    updateSubflow: (id, patch) => {
      const state = get();
      const existing = state.subflows.find((s) => s.id === id);
      if (!existing) {
        get().notify('error', `找不到子工作流：${id}`);
        return false;
      }
      // 若正在独立编辑该子工作流，先以当前画布内容作为内部节点与连线
      const base = state.editingSubflowId === id ? { ...existing, nodes: state.nodes.map(cloneNode), edges: state.edges.map(cloneEdge) } : existing;
      const inputs = (patch.inputs ?? base.inputs).map((p) => ({ ...p }));
      const outputs = (patch.outputs ?? base.outputs).map((p) => ({ ...p }));
      const idSeen = new Set<string>();
      for (const p of [...inputs, ...outputs]) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(p.id)) {
          get().notify('error', `端口 id “${p.id}” 不合法：需以字母或下划线开头，仅包含字母、数字与下划线`);
          return false;
        }
        if (idSeen.has(p.id)) {
          get().notify('error', `端口 id 重复：${p.id}（输入与输出端口共用同一命名空间）`);
          return false;
        }
        idSeen.add(p.id);
      }
      // 校验端口映射：内部节点与对应方向的端口必须存在，且声明类型与内部端口类型兼容
      const nodeById = new Map(base.nodes.map((n) => [n.id, n]));
      for (const [kind, ports] of [['输入', inputs], ['输出', outputs]] as const) {
        const seenTargets = new Map<string, string>();
        for (const p of ports) {
          const mapKey = `${p.internalNodeId}\u0000${p.internalHandle}`;
          const prev = seenTargets.get(mapKey);
          if (prev) {
            get().notify('error', `${kind}端口 “${p.id}” 与 “${prev}” 映射到同一个内部端口（${p.internalNodeId}.${p.internalHandle}），请避免重复映射`);
            return false;
          }
          seenTargets.set(mapKey, p.id);
          const node = nodeById.get(p.internalNodeId);
          if (!node) {
            get().notify('error', `${kind}端口 “${p.id}” 映射的内部节点不存在：${p.internalNodeId || '(空)'}`);
            return false;
          }
          const nodeDef = getNodeDef(node.data.typeId);
          if (!nodeDef) {
            get().notify('error', `${kind}端口 “${p.id}” 映射的节点类型未注册：${node.data.typeId}`);
            return false;
          }
          const nodeParams = mergedParams(nodeDef, node.data.params);
          const internalPorts = kind === '输入' ? resolveInputs(nodeDef, nodeParams) : resolveOutputs(nodeDef, nodeParams);
          const internal = findPort(internalPorts, p.internalHandle);
          if (!internal) {
            get().notify('error', `${kind}端口 “${p.id}” 映射到不存在的${kind}端口：${nodeDef.title}.${p.internalHandle || '(空)'}`);
            return false;
          }
          if (!(p.type === 'any' || internal.type === 'any' || p.type === internal.type)) {
            get().notify('error', `${kind}端口 “${p.id}” 类型不兼容：端口声明为 ${p.type}，内部端口 ${nodeDef.title}.${internal.label} 为 ${internal.type}`);
            return false;
          }
        }
      }
      const name = (patch.name ?? base.name).trim() || base.name;
      const description = patch.description !== undefined ? patch.description.trim() : base.description;
      const updated: SubflowDef = {
        ...base,
        name,
        ...(description ? { description } : {}),
        inputs,
        outputs,
        updatedAt: Date.now(),
      };
      if (description === '') delete updated.description;
      const before = snapshotNow();
      const newSubflows = state.subflows.map((s) => (s.id === id ? updated : s));
      syncSubflowRegistry(newSubflows);
      commitHistory(before, { subflows: newSubflows, subflowRevision: state.subflowRevision + 1 });
      invalidate(120);
      get().notify('success', `已更新子工作流「${name}」`);
      return true;
    },

    deleteSubflow: (id) => {
      const state = get();
      const target = state.subflows.find((s) => s.id === id);
      if (!target) return false;
      if (state.editingSubflowId === id) {
        get().notify('error', '正在编辑该子工作流，请先返回主画布后再删除');
        return false;
      }
      let refs = countSubflowRefs(id, state.nodes, state.subflows);
      for (const frame of state.editorStack) refs += countSubflowRefs(id, frame.nodes, []);
      if (refs > 0) {
        get().notify('error', `无法删除子工作流「${target.name}」：仍被 ${refs} 个节点引用（包括当前画布、上层画布或其他子工作流）`);
        return false;
      }
      const before = snapshotNow();
      const newSubflows = state.subflows.filter((s) => s.id !== id);
      syncSubflowRegistry(newSubflows);
      commitHistory(before, { subflows: newSubflows, subflowRevision: state.subflowRevision + 1 });
      invalidate(80);
      get().notify('info', `已删除子工作流「${target.name}」（可撤销）`);
      return true;
    },

    flushCurrentSubflow: () => {
      const state = get();
      if (!state.editingSubflowId) return;
      const newSubflows = persistSubflowGraph(state.subflows, state.editingSubflowId, state.nodes, state.edges);
      syncSubflowRegistry(newSubflows);
      set({ subflows: newSubflows, subflowRevision: state.subflowRevision + 1 });
    },

    enterSubflowEditor: (id) => {
      const state = get();
      if (state.editingSubflowId === id) return;
      let workingSubflows = state.subflows;
      if (state.editingSubflowId) {
        workingSubflows = persistSubflowGraph(workingSubflows, state.editingSubflowId, state.nodes, state.edges);
      }
      const target = workingSubflows.find((s) => s.id === id);
      if (!target) {
        get().notify('error', `找不到子工作流：${id}`);
        return;
      }
      const frame: EditorFrame = {
        nodes: state.nodes.map(cloneNode),
        edges: state.edges.map(cloneEdge),
        past: state.past,
        future: state.future,
        editingSubflowId: state.editingSubflowId,
        runtime: state.runtime,
        logs: state.logs,
        summary: state.summary,
        runtimeVariables: state.runtimeVariables,
      };
      const newSubflows = cloneSubflows(workingSubflows);
      syncSubflowRegistry(newSubflows);
      set({
        editorStack: [...state.editorStack, frame],
        editingSubflowId: id,
        nodes: target.nodes.map(cloneNode),
        edges: target.edges.map(cloneEdge),
        past: [],
        future: [],
        runtime: {},
        logs: [],
        summary: null,
        runtimeVariables: { global: {}, local: {} },
        subflows: newSubflows,
        subflowRevision: state.subflowRevision + 1,
        fitRequest: state.fitRequest + 1,
        modal: null,
      });
      invalidate(70);
      get().notify('info', `已进入子工作流「${target.name}」内部编辑；修改会自动保存到子工作流定义，点击顶部“返回”可回到上一层`);
    },

    exitSubflowEditor: () => {
      const state = get();
      if (!state.editingSubflowId) return;
      const currentId = state.editingSubflowId;
      const currentName = state.subflows.find((s) => s.id === currentId)?.name ?? currentId;
      let newSubflows = persistSubflowGraph(state.subflows, currentId, state.nodes, state.edges);
      const stack = [...state.editorStack];
      const frame = stack.pop();
      let patch: Partial<AppState>;
      const syncedSubflows = cloneSubflows(newSubflows);
      const syncHistory = (snaps: typeof state.past) =>
        snaps.map((snap) => ({ ...snap, subflows: cloneSubflows(syncedSubflows) }));
      const syncedStack = stack.map((f) => ({
        ...f,
        past: syncHistory(f.past),
        future: syncHistory(f.future),
      }));
      if (frame) {
        patch = {
          editorStack: syncedStack,
          editingSubflowId: frame.editingSubflowId,
          nodes: frame.nodes.map(cloneNode),
          edges: frame.edges.map(cloneEdge),
          past: syncHistory(frame.past),
          future: syncHistory(frame.future),
          runtime: frame.runtime,
          logs: frame.logs,
          summary: frame.summary,
          runtimeVariables: frame.runtimeVariables,
        };
      } else {
        patch = { editorStack: [], editingSubflowId: null, nodes: [], edges: [], past: [], future: [], runtime: {}, logs: [], summary: null, runtimeVariables: { global: {}, local: {} } };
      }
      // 返回上层子工作流时，同步更新上层子工作流定义中的内部节点（上层画布中可能包含刚编辑的子工作流节点，无需改动）
      newSubflows = cloneSubflows(newSubflows);
      syncSubflowRegistry(newSubflows);
      set({
        ...patch,
        subflows: newSubflows,
        subflowRevision: state.subflowRevision + 1,
        fitRequest: state.fitRequest + 1,
        modal: null,
      } as Partial<AppState>);
      invalidate(80);
      get().notify('success', `已保存子工作流「${currentName}」并返回${frame?.editingSubflowId ? '上层子工作流' : '主画布'}`);
    },
  };
});

/* ------------------------------------------------------------------ */
/* 选择器与导出辅助                                                     */
/* ------------------------------------------------------------------ */

export function getSelectedNode(state: AppState): FlowNode | undefined {
  return state.nodes.find((n) => n.selected);
}

export function getSelectedCount(state: AppState): number {
  return state.nodes.filter((n) => n.selected).length;
}

/** 获取主画布（根工作流）的节点与连线；在子工作流内部编辑时取编辑栈底部的根画布帧 */
export function getRootGraph(state: AppState): { nodes: FlowNode[]; edges: FlowEdge[] } {
  if (state.editingSubflowId && state.editorStack.length > 0) {
    return { nodes: state.editorStack[0].nodes, edges: state.editorStack[0].edges };
  }
  return { nodes: state.nodes, edges: state.edges };
}

export function summaryStatusText(s: RunSummary | null, needsRun: boolean, running: boolean): string {
  if (running) return '正在执行…';
  if (!s) return needsRun ? '等待运行' : '暂无运行结果';
  const parts = [`成功 ${s.ok}`];
  if (s.error > 0) parts.push(`错误 ${s.error}`);
  if (s.paused > 0) parts.push(`暂停 ${s.paused}`);
  if (s.cancelled > 0) parts.push(`中断 ${s.cancelled}`);
  if (s.skipped > 0) parts.push(`跳过 ${s.skipped}`);
  return parts.join(' · ');
}

export const RUNTIME_STATUS_LABEL: Record<RuntimeStatus, string> = {
  idle: '未运行',
  ok: '成功',
  error: '错误',
  skipped: '已跳过',
  paused: '已暂停',
  cancelled: '已中断',
};

export { EXAMPLE_WORKFLOWS };

export type { DerivedPorts };
export type { DataType };

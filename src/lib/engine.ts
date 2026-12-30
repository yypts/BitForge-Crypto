/** 基于拓扑排序的工作流执行引擎（纯前端、异步、支持变量/循环/子工作流/中断与进度） */
import type { Connection } from '@xyflow/react';
import type {
  BytesValue,
  CoercionConfig,
  FlowEdge,
  FlowNode,
  LogEntry,
  NodeProgress,
  NodeRuntime,
  Params,
  PortValue,
  RunSummary,
  SubflowDef,
  VariableDef,
  VariableScope,
  VariableType,
} from '../types';
import {
  findPort,
  getConnectableFields,
  needsCoercion,
  resolveInputs,
  resolveOutputs,
  typesCompatible,
  type FieldDef,
  type NodeDefinition,
  type RunContext,
  type SubflowRunOptions,
  type SubflowRunResult,
  type VariableAccessor,
  type NodeRunResult,
  fieldBool,
  fieldString,
  requireInt,
} from '../nodes/types';
import { getNodeDef } from '../nodes/registry';
import { buildSubflowNodeDef, parseSubflowTypeId } from './subflowRuntime';
import { UserError, bytesToHex, concatBytes, parseBigIntFlexible, utf8Decode } from './bytes';
import {
  arrayValue,
  bytesValue,
  coercePortValue,
  compareNumbers,
  formatNumber,
  formatValueShort,
  numberValue,
  tryNumeric,
  valueTypeName,
} from './values';
import { parseVariableDef, variableTypeLabel } from './variables';

const MAX_SUBGRAPH_DEPTH = 20;

export interface ExecutionOptions {
  /** 本轮运行中已经点击“继续”的断点节点 id 集合（仅在内存中生效，不写入历史） */
  resumed?: Set<string>;
  /** 工作流变量定义（作为全局 / 顶层局部变量的初始值） */
  variables?: VariableDef[];
  /** 可用的子工作流定义（含嵌套引用） */
  subflows?: SubflowDef[];
  /** 中断信号：abort 后尽快停止执行并保留已完成 / 已产生的部分结果 */
  signal?: AbortSignal;
  /** 实时进度回调（顶层节点 id, 进度） */
  onProgress?: (nodeId: string, progress: NodeProgress) => void;
}

export interface VariableSnapshot {
  global: Record<string, PortValue>;
  local: Record<string, PortValue>;
}

export interface ExecutionResult {
  runtime: Record<string, NodeRuntime>;
  logs: LogEntry[];
  summary: RunSummary;
  variables: VariableSnapshot;
  cancelled: boolean;
}

export class CancelledError extends Error {
  constructor() {
    super('执行已被用户中断');
    this.name = 'CancelledError';
  }
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
}

function errMessage(e: unknown): string {
  if (e && typeof e === 'object' && 'message' in e) return String((e as { message: unknown }).message);
  return String(e);
}

export function mergedParams(def: NodeDefinition, params: Params | undefined): Params {
  return { ...def.defaultParams, ...(params ?? {}) };
}

export function portTypeLabel(t: string): string {
  return t === 'bytes'
    ? '字节数组'
    : t === 'string'
      ? '字符串'
      : t === 'number'
        ? '数值'
        : t === 'boolean'
          ? '布尔值'
          : t === 'array'
            ? '数组'
            : '任意';
}

/* ------------------------------------------------------------------ */
/* 变量作用域                                                           */
/* ------------------------------------------------------------------ */

interface VarStore {
  global: Map<string, PortValue>;
  /** 局部作用域栈；索引 0 为运行顶层局部作用域，循环迭代 / 子工作流调用会压入新的帧 */
  locals: Map<string, PortValue>[];
  /** 已声明变量的类型约束（key: scope + "\0" + name） */
  declaredTypes: Map<string, VariableType>;
}

function createVarStore(defs: VariableDef[]): VarStore {
  const store: VarStore = { global: new Map(), locals: [new Map()], declaredTypes: new Map() };
  const seen = new Set<string>();
  for (const def of defs) {
    const name = (def.name ?? '').trim();
    if (!name) throw new UserError('变量定义中存在空变量名');
    const scope: VariableScope = def.scope === 'local' ? 'local' : 'global';
    const key = `${scope}\u0000${name}`;
    if (seen.has(key)) throw new UserError(`变量定义重复：${scope === 'global' ? '全局' : '局部'}变量 “${name}” 出现了多次`);
    seen.add(key);
    store.declaredTypes.set(key, def.type);
    const value = parseVariableDef({ ...def, name, scope });
    if (scope === 'global') store.global.set(name, value);
    else store.locals[0].set(name, value);
  }
  return store;
}

function hasLocalVariable(store: VarStore, name: string): boolean {
  for (let i = store.locals.length - 1; i >= 0; i--) {
    if (store.locals[i].has(name)) return true;
  }
  return false;
}

function readVariable(store: VarStore, name: string, scope: VariableScope = 'local'): PortValue | undefined {
  if (scope === 'global') return store.global.get(name);
  for (let i = store.locals.length - 1; i >= 0; i--) {
    if (store.locals[i].has(name)) return store.locals[i].get(name);
  }
  return store.global.get(name);
}

function writeVariable(store: VarStore, name: string, value: PortValue, scope: VariableScope = 'local'): void {
  const declared = store.declaredTypes.get(`${scope}\u0000${name}`);
  if (declared && value.kind !== declared) {
    throw new UserError(
      `${scope === 'global' ? '全局' : '局部'}变量 “${name}” 已声明为${variableTypeLabel(declared)}，无法写入${valueTypeName(value)}`,
    );
  }
  if (scope === 'global') {
    store.global.set(name, value);
  } else {
    // 若外层局部帧已存在同名局部变量，直接写回该帧，保证循环内对局部变量的累加/更新生效
    for (let i = store.locals.length - 1; i >= 0; i--) {
      if (store.locals[i].has(name)) {
        store.locals[i].set(name, value);
        return;
      }
    }
    store.locals[store.locals.length - 1].set(name, value);
  }
}

function makeVarAccessor(store: VarStore): VariableAccessor {
  return {
    get: (name, scope = 'local') => readVariable(store, name, scope),
    set: (name, value, scope = 'local') => {
      const key = name.trim();
      if (!key) throw new UserError('变量名不能为空');
      writeVariable(store, key, value, scope);
    },
    has: (name, scope = 'local') => readVariable(store, name, scope) !== undefined,
    hasOwn: (name, scope = 'local') =>
      scope === 'global' ? store.global.has(name) : hasLocalVariable(store, name),
    all: (scope = 'local') => mapToRecord(scope === 'global' ? store.global : store.locals[store.locals.length - 1]),
  };
}

function mapToRecord(map: Map<string, PortValue>): Record<string, PortValue> {
  const out: Record<string, PortValue> = {};
  for (const [k, v] of map.entries()) out[k] = v;
  return out;
}

/* ------------------------------------------------------------------ */
/* 拓扑排序与变量依赖                                                   */
/* ------------------------------------------------------------------ */

export interface VirtualEdge {
  source: string;
  target: string;
}

export function topoOrder(
  nodes: FlowNode[],
  edges: FlowEdge[],
  extraEdges: VirtualEdge[] = [],
): { order: string[]; cyclic: string[] } {
  const ids = new Set(nodes.map((n) => n.id));
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const indeg = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const n of nodes) {
    indeg.set(n.id, 0);
    adj.set(n.id, []);
  }
  const seenPairs = new Set<string>();
  const addEdge = (source: string, target: string) => {
    if (!ids.has(source) || !ids.has(target)) return;
    const key = `${source}\u0000${target}`;
    if (seenPairs.has(key)) return;
    seenPairs.add(key);
    adj.get(source)!.push(target);
    indeg.set(target, (indeg.get(target) ?? 0) + 1);
  };
  for (const e of edges) addEdge(e.source, e.target);
  for (const e of extraEdges) addEdge(e.source, e.target);

  const comparePos = (a: string, b: string): number => {
    const na = nodeById.get(a)!;
    const nb = nodeById.get(b)!;
    return na.position.y - nb.position.y || na.position.x - nb.position.x || a.localeCompare(b);
  };
  const ready: string[] = nodes.filter((n) => (indeg.get(n.id) ?? 0) === 0).map((n) => n.id);
  const order: string[] = [];
  while (ready.length > 0) {
    ready.sort(comparePos);
    const id = ready.shift()!;
    order.push(id);
    for (const next of adj.get(id) ?? []) {
      const d = (indeg.get(next) ?? 0) - 1;
      indeg.set(next, d);
      if (d === 0) ready.push(next);
    }
  }
  const inOrder = new Set(order);
  const cyclic = nodes.filter((n) => !inOrder.has(n.id)).map((n) => n.id);
  return { order, cyclic };
}

export interface DefResolver {
  resolve: (typeId: string) => NodeDefinition | undefined;
}

function makeDefResolver(subflows: Map<string, SubflowDef>, cache: Map<string, NodeDefinition>): DefResolver {
  return {
    resolve(typeId: string) {
      const existing = getNodeDef(typeId);
      if (existing) return existing;
      const sfId = parseSubflowTypeId(typeId);
      if (sfId) {
        const cached = cache.get(typeId);
        if (cached) return cached;
        const def = subflows.get(sfId);
        if (def) {
          const built = buildSubflowNodeDef(def);
          cache.set(typeId, built);
          return built;
        }
      }
      return undefined;
    },
  };
}

/**
 * 依据节点声明的变量读写关系补充执行顺序依赖：
 *  - 同一变量的多个写者按“直接赋值优先、其余按画布位置”排序并依次连接，保证累加 / 拼接等读改写顺序稳定；
 *  - 纯读者（只读不写该变量）依赖该变量的所有写者；读取通配符的节点依赖所有写者；
 *  - 循环 / 子工作流等通配写者（"*"）会排在纯读者之前；
 *  - 所有虚拟边都会避开与真实连线形成环路。
 */
export function variableDependencyEdges(nodes: FlowNode[], defs: DefResolver, realEdges: FlowEdge[] = []): VirtualEdge[] {
  const adj = new Map<string, Set<string>>();
  for (const n of nodes) adj.set(n.id, new Set());
  for (const e of realEdges) {
    if (adj.has(e.source) && adj.has(e.target)) adj.get(e.source)!.add(e.target);
  }
  const posSorted = [...nodes].sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x || a.id.localeCompare(b.id));
  const posIndex = new Map(posSorted.map((n, i) => [n.id, i]));
  const edges: VirtualEdge[] = [];
  const canReach = (from: string, to: string): boolean => {
    if (from === to) return true;
    const seen = new Set<string>([from]);
    const stack = [from];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      for (const next of adj.get(cur) ?? []) {
        if (next === to) return true;
        if (!seen.has(next)) {
          seen.add(next);
          stack.push(next);
        }
      }
    }
    return false;
  };
  const tryAdd = (source: string, target: string) => {
    if (source === target || !adj.has(source) || !adj.has(target)) return;
    if (canReach(target, source)) return; // 加边会形成环，忽略该虚拟依赖
    adj.get(source)!.add(target);
    edges.push({ source, target });
  };

  const writersByName = new Map<string, Map<string, boolean>>(); // name -> (nodeId -> isReadModifyWrite)
  const wildcardWriters: string[] = [];
  const reads = new Map<string, string[]>();
  const rawWritesMap = new Map<string, string[]>();
  const rawReadsMap = new Map<string, string[]>();
  for (const node of nodes) {
    const def = defs.resolve(node.data.typeId);
    if (!def) continue;
    const p = mergedParams(def, node.data.params);
    const wr = Array.from(new Set(def.varWrites?.(p) ?? []));
    const rd = Array.from(new Set(def.varReads?.(p) ?? []));
    rawWritesMap.set(node.id, wr);
    rawReadsMap.set(node.id, rd);
    if (wr.includes('*')) wildcardWriters.push(node.id);
    reads.set(node.id, rd.filter((n) => n !== '*'));
    for (const name of wr) {
      if (name === '*') continue;
      const m = writersByName.get(name) ?? new Map<string, boolean>();
      m.set(node.id, rd.includes(name));
      writersByName.set(name, m);
    }
  }

  // 1) 写者排序：直接赋值（非读改写）优先，其次按画布位置
  for (const [, writers] of writersByName) {
    const sorted = Array.from(writers.entries())
      .sort((a, b) => Number(a[1]) - Number(b[1]) || (posIndex.get(a[0]) ?? 0) - (posIndex.get(b[0]) ?? 0))
      .map(([id]) => id);
    for (let i = 0; i + 1 < sorted.length; i++) tryAdd(sorted[i], sorted[i + 1]);
  }

  // 2) 纯读者依赖对应变量的所有写者（以及通配写者）
  for (const node of nodes) {
    const rawWrites = rawWritesMap.get(node.id) ?? [];
    const rawReads = rawReadsMap.get(node.id) ?? [];
    const readNames = reads.get(node.id) ?? [];
    const readsWildcard = rawReads.includes('*');
    if (readsWildcard) {
      for (const w of writersByName.values()) for (const id of w.keys()) tryAdd(id, node.id);
      for (const id of wildcardWriters) tryAdd(id, node.id);
      continue;
    }
    const wildcardWrite = rawWrites.includes('*');
    for (const name of readNames) {
      if (wildcardWrite) {
        // 循环 / 子工作流等通配写者：仍应排在显式写者之后（例如 While 条件变量由顶层变量节点初始化）
        for (const writer of writersByName.get(name)?.keys() ?? []) {
          if (writer !== node.id) tryAdd(writer, node.id);
        }
        continue;
      }
      if (rawWrites.includes(name)) continue; // 读改写节点已由写者链排序
      for (const writer of writersByName.get(name)?.keys() ?? []) tryAdd(writer, node.id);
      for (const writer of wildcardWriters) tryAdd(writer, node.id);
    }
  }
  return edges;
}

/* ------------------------------------------------------------------ */
/* 内部执行环境与子图执行                                               */
/* ------------------------------------------------------------------ */

interface EngineEnv {
  subflows: Map<string, SubflowDef>;
  varStore: VarStore;
  resumed: Set<string>;
  signal?: AbortSignal;
  onProgress?: (nodeId: string, progress: NodeProgress) => void;
  /** 顶层节点 id：嵌套子图内的进度上报都归属到该顶层节点（循环 / 子工作流节点） */
  progressNodeId?: string;
  depth: number;
  callStack: Set<string>;
  defCache: Map<string, NodeDefinition>;
}

interface GraphInput {
  nodes: FlowNode[];
  edges: FlowEdge[];
  /** 子工作流注入到内部目标节点端口的取值（key = `${nodeId}\0${handleId}`） */
  injections: Map<string, PortValue>;
  /** 注入来源描述（默认“子工作流输入端口”，循环批次传入“循环输入”） */
  injectionLabel?: string;
}

function coerceParamFromPortValue(field: FieldDef, value: PortValue): string | number | boolean {
  const label = `参数端口「${field.label}」`;
  if (field.kind === 'number') {
    const n = tryNumeric(value);
    if (n === null) throw new UserError(`${label}需要数值，实际收到${valueTypeName(value)}`);
    const num = typeof n === 'bigint' ? Number(n) : n;
    if (!Number.isFinite(num)) throw new UserError(`${label}数值无效`);
    if (field.min !== undefined && num < field.min) {
      throw new UserError(`${label}值 ${num} 小于最小值 ${field.min}`);
    }
    if (field.max !== undefined && num > field.max) {
      throw new UserError(`${label}值 ${num} 大于最大值 ${field.max}`);
    }
    return num;
  }
  if (field.kind === 'toggle') {
    if (value.kind === 'boolean') return value.value;
    if (value.kind === 'number') return value.value !== 0 && value.value !== 0n;
    if (value.kind === 'string') {
      const s = value.text.trim().toLowerCase();
      if (['true', '1', 'yes', 'on'].includes(s)) return true;
      if (['false', '0', 'no', 'off', ''].includes(s)) return false;
      throw new UserError(`${label}无法将字符串 “${value.text}” 解析为布尔值`);
    }
    throw new UserError(`${label}需要布尔值，实际收到${valueTypeName(value)}`);
  }
  let text: string;
  if (value.kind === 'string') text = value.text;
  else if (value.kind === 'number') text = formatNumber(value.value);
  else if (value.kind === 'boolean') text = value.value ? 'true' : 'false';
  else if (value.kind === 'bytes') {
    text = bytesToHex(value.bytes, false, '');
  } else {
    throw new UserError(`${label}不支持数组输入`);
  }
  if (field.kind === 'select' && field.options && field.options.length > 0) {
    const valid = field.options.some((o) => o.value === text);
    if (!valid) {
      throw new UserError(
        `${label}值 “${text}” 不在允许的选项中（允许：${field.options.map((o) => o.value).join(' / ')}）`,
      );
    }
  }
  return text;
}

interface GraphOutcome {
  runtime: Record<string, NodeRuntime>;
  logs: LogEntry[];
  outputsByNode: Map<string, Record<string, PortValue | undefined>>;
  cancelled: boolean;
  summary: RunSummary;
}

function portKey(nodeId: string, handleId: string): string {
  return `${nodeId}\u0000${handleId}`;
}

async function invokeSubflow(
  env: EngineEnv,
  subflowId: string,
  inputs: Record<string, PortValue | undefined>,
  options?: SubflowRunOptions,
): Promise<SubflowRunResult> {
  const def = env.subflows.get(subflowId);
  if (!def) throw new UserError(`找不到子工作流（ID：${subflowId}），可能已被删除或未随工作流导入`);
  if (env.callStack.has(subflowId)) {
    throw new UserError(`检测到子工作流循环引用：${[...Array.from(env.callStack), subflowId].join(' → ')}`);
  }
  if (env.depth >= MAX_SUBGRAPH_DEPTH) {
    throw new UserError(`子工作流嵌套层级过深（上限 ${MAX_SUBGRAPH_DEPTH} 层），可能存在无限递归`);
  }
  const injections = new Map<string, PortValue>();
  for (const port of def.inputs) {
    const v = inputs[port.id];
    if (v === undefined) continue;
    let resolved = v;
    if (port.type !== 'any' && v.kind !== port.type) {
      const coerced = coercePortValue(v, port.type, undefined, `子工作流「${def.name}」输入端口“${port.label || port.id}”`);
      if (!coerced) {
        throw new UserError(
          `子工作流「${def.name}」的输入端口“${port.label || port.id}”需要${portTypeLabel(port.type)}，实际收到${portTypeLabel(v.kind)}`,
        );
      }
      resolved = coerced;
    }
    const targets =
      port.internalTargets && port.internalTargets.length > 0
        ? port.internalTargets
        : [{ nodeId: port.internalNodeId, handle: port.internalHandle }];
    for (const t of targets) {
      injections.set(portKey(t.nodeId, t.handle), resolved);
    }
  }
  const localFrame = new Map<string, PortValue>(Object.entries(options?.locals ?? {}));
  env.varStore.locals.push(localFrame);
  const childEnv: EngineEnv = {
    ...env,
    depth: env.depth + 1,
    callStack: new Set([...Array.from(env.callStack), subflowId]),
  };
  try {
    const inner = await runGraphInternal({ nodes: def.nodes, edges: def.edges, injections }, childEnv);
    const outputs: Record<string, PortValue | undefined> = {};
    for (const p of def.outputs) {
      outputs[p.id] = inner.outputsByNode.get(p.internalNodeId)?.[p.internalHandle];
    }
    const bad = inner.logs.find((l) => l.status === 'error' || l.status === 'cancelled' || l.status === 'paused');
    let ok = true;
    let error: string | undefined;
    if (bad) {
      ok = false;
      if (bad.status === 'paused') {
        error = `内部节点「${bad.title}」是断点并已暂停（子工作流内暂不支持断点继续，请先禁用该断点）`;
      } else if (bad.status === 'cancelled') {
        error = `内部节点「${bad.title}」执行被中断`;
      } else {
        error = `内部节点「${bad.title}」：${bad.error ?? '执行失败'}`;
      }
    }
    if (inner.cancelled) ok = false;
    return { outputs, logs: inner.logs, ok, error };
  } finally {
    env.varStore.locals.pop();
  }
}


/* ------------------------------------------------------------------ */
/* n8n 风格主画布循环（loop-batch）：循环体直接在主画布连线上，不封装子工作流 */
/* ------------------------------------------------------------------ */

interface BatchLoopPlan {
  loopId: string;
  bodyNodeIds: Set<string>;
  bodyNodes: FlowNode[];
  bodyEdges: FlowEdge[];
  launchEdges: FlowEdge[];
  /** 循环体外预计算节点/共享常量连入循环体的只读捕获边 */
  externalEdges: FlowEdge[];
  backEdge?: FlowEdge;
}

interface BatchPlanResult {
  nodes: FlowNode[];
  edges: FlowEdge[];
  plans: Map<string, BatchLoopPlan>;
  errors: Map<string, string>;
}

interface BatchLoopOutcome {
  outputs: Record<string, PortValue | undefined>;
  notes: string[];
  error?: string;
  bodyRuntime?: Record<string, NodeRuntime>;
  bodyLogs?: LogEntry[];
}

class LoopBatchFailure extends Error {
  constructor(
    message: string,
    public readonly outcome: BatchLoopOutcome,
  ) {
    super(message);
    this.name = 'LoopBatchFailure';
  }
}

function applyBatchCompareOp(cmp: -1 | 0 | 1, op: string): boolean {
  switch (op) {
    case 'eq':
      return cmp === 0;
    case 'ne':
      return cmp !== 0;
    case 'gt':
      return cmp > 0;
    case 'gte':
      return cmp >= 0;
    case 'lt':
      return cmp < 0;
    case 'lte':
      return cmp <= 0;
    default:
      throw new UserError(`未知的比较运算符：${op}`);
  }
}

function batchCompareLabel(op: string): string {
  return { eq: '==', ne: '!=', gt: '>', gte: '≥', lt: '<', lte: '≤' }[op] ?? op;
}

function parseBatchTarget(text: string): number | bigint {
  try {
    return parseBigIntFlexible(text);
  } catch {
    const n = Number(text.trim());
    if (text.trim() !== '' && Number.isFinite(n)) return n;
    throw new UserError(`比较目标 “${text}” 不是有效的数值`);
  }
}

/**
 * 从当前图提取 n8n 风格循环结构：
 *  - 循环节点的“循环输出 / 当前索引”出边为发射边；
 *  - 从发射边目标可达、且不穿过循环节点自身的所有节点构成循环体；
 *  - 循环体节点接回循环节点“回环输入”的边为回环边；
 *  - 嵌套在其他循环体内部的循环节点交给内层 runGraphInternal 递归处理。
 * 主图仅保留循环节点本身、其“输入 / 启动数据”上游与“完成输出 / 实际迭代次数”下游。
 */
function extractBatchPlans(nodes: FlowNode[], edges: FlowEdge[], defs: DefResolver): BatchPlanResult {
  const loopIds = new Set(
    nodes.filter((n) => defs.resolve(n.data.typeId)?.type === 'loop-batch').map((n) => n.id),
  );
  if (loopIds.size === 0) {
    return { nodes, edges, plans: new Map(), errors: new Map() };
  }
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const titleOf = (id: string) => {
    const n = nodeById.get(id);
    if (!n) return id;
    return n.data.label?.trim() || defs.resolve(n.data.typeId)?.title || id;
  };
  const outgoing = new Map<string, FlowEdge[]>();
  for (const e of edges) {
    if (!nodeById.has(e.source) || !nodeById.has(e.target)) continue;
    const arr = outgoing.get(e.source) ?? [];
    arr.push(e);
    outgoing.set(e.source, arr);
  }
  const reachCache = new Map<string, Set<string>>();
  const rawReach = (loopId: string): Set<string> => {
    const cached = reachCache.get(loopId);
    if (cached) return cached;
    const result = new Set<string>();
    const stack: string[] = [];
    for (const e of outgoing.get(loopId) ?? []) {
      if (e.sourceHandle === 'loop' || e.sourceHandle === 'index') {
        if (e.target !== loopId && nodeById.has(e.target)) stack.push(e.target);
      }
    }
    while (stack.length > 0) {
      const cur = stack.pop()!;
      if (cur === loopId || result.has(cur) || !nodeById.has(cur)) continue;
      result.add(cur);
      for (const e of outgoing.get(cur) ?? []) {
        if (e.target === loopId) continue;
        if (!result.has(e.target)) stack.push(e.target);
      }
    }
    reachCache.set(loopId, result);
    return result;
  };
  for (const id of loopIds) rawReach(id);
  for (const a of loopIds) {
    for (const b of loopIds) {
      if (a !== b && reachCache.get(a)!.has(b) && reachCache.get(b)!.has(a)) {
        throw new UserError(`循环节点「${titleOf(a)}」与「${titleOf(b)}」相互嵌套形成无法解析的循环结构，请调整连线`);
      }
    }
  }
  // 最外层循环节点：不在其他任何循环节点循环体内的节点
  const topLoops = [...loopIds].filter((id) => ![...loopIds].some((other) => other !== id && reachCache.get(other)!.has(id)));
  const bodyOwner = new Map<string, string>();
  const plans = new Map<string, BatchLoopPlan>();
  const errors = new Map<string, string>();
  for (const loopId of topLoops) {
    const body = new Set(reachCache.get(loopId)!);
    // 自动纳入仅服务于循环体的“无输入源节点”（如循环体内专用的变量读取/常量节点）；
    // 若同一常量节点同时连接到循环体外，则保留在外部并作为只读外部输入注入，避免冲突。
    const hasIncoming = new Set(edges.map((e) => e.target));
    let expanded = true;
    while (expanded) {
      expanded = false;
      for (const e of edges) {
        if (e.source === loopId || !body.has(e.target) || body.has(e.source) || !nodeById.has(e.source)) continue;
        if (!hasIncoming.has(e.source)) {
          const usedOutside = edges.some(
            (out) => out.source === e.source && !body.has(out.target) && out.target !== loopId,
          );
          if (!usedOutside) {
            body.add(e.source);
            expanded = true;
          }
        }
      }
    }
    for (const id of body) {
      const prev = bodyOwner.get(id);
      if (prev) {
        throw new UserError(`节点「${titleOf(id)}」同时位于循环节点「${titleOf(prev)}」与「${titleOf(loopId)}」的循环体内，请拆分节点`);
      }
      bodyOwner.set(id, loopId);
    }
    const launchEdges = edges.filter(
      (e) => e.source === loopId && (e.sourceHandle === 'loop' || e.sourceHandle === 'index') && body.has(e.target),
    );
    const backEdge = edges.filter(
      (e) => e.target === loopId && (e.targetHandle ?? null) === 'loop' && body.has(e.source),
    ).pop();
    // 校验循环体与外部之间的连线：允许外部节点以只读方式连入循环体（捕获预计算值或共享常量）
    const externalEdges: FlowEdge[] = [];
    for (const e of edges) {
      if (!nodeById.has(e.source) || !nodeById.has(e.target)) continue;
      const sIn = body.has(e.source);
      const tIn = body.has(e.target);
      if (sIn && !tIn) {
        if (e.target === loopId && (e.targetHandle ?? null) === 'loop') continue;
        if (e.target === loopId) {
          throw new UserError(
            `循环体节点「${titleOf(e.source)}」不能连接到循环节点「${titleOf(loopId)}」的输入端口“${e.targetHandle ?? '默认'}”；循环体只能连接回“回环输入”端口`,
          );
        }
        throw new UserError(
          `循环体节点「${titleOf(e.source)}」不能直接连接到循环体外节点「${titleOf(e.target)}」；请在循环结束后从循环节点的“完成输出”端口继续连接`,
        );
      }
      if (!sIn && tIn) {
        const isLaunch = e.source === loopId && (e.sourceHandle === 'loop' || e.sourceHandle === 'index');
        if (!isLaunch) {
          externalEdges.push(e);
        }
      }
    }
    plans.set(loopId, {
      loopId,
      bodyNodeIds: body,
      bodyNodes: nodes.filter((n) => body.has(n.id)),
      bodyEdges: edges.filter((e) => body.has(e.source) && body.has(e.target)),
      launchEdges,
      externalEdges,
      backEdge,
    });
    if (body.size === 0) {
      errors.set(loopId, '循环体为空：请把循环节点的“循环输出”端口连接到循环体节点，并把循环体末尾连接回“回环输入”端口');
    } else if (!backEdge) {
      errors.set(loopId, '缺少回环输入：请把循环体末尾节点的输出连接回本循环节点的“回环输入”端口');
    }
  }
  const mainNodes = nodes.filter((n) => !bodyOwner.has(n.id));
  const mainNodeIds = new Set(mainNodes.map((n) => n.id));
  const mainEdges = edges.filter((e) => {
    if (!mainNodeIds.has(e.source) || !mainNodeIds.has(e.target)) return false;
    if (plans.has(e.source) && (e.sourceHandle === 'loop' || e.sourceHandle === 'index')) return false;
    if (plans.has(e.target) && (e.targetHandle ?? null) === 'loop') return false;
    return true;
  });
  return { nodes: mainNodes, edges: mainEdges, plans, errors };
}

/**
 * 执行 n8n 风格主画布循环：把循环体节点作为内层子图反复执行，每轮将“循环输出 / 当前索引”注入循环体入口，
 * 从回环输入收集本轮结果，结束后按完成输出方式生成 done / count 输出，并把最后一轮循环体的运行态与日志合并回主图。
 */
async function executeBatchLoopNode(
  loopId: string,
  params: Params,
  inputs: Record<string, PortValue | undefined>,
  env: EngineEnv,
  plan: BatchLoopPlan | undefined,
  planError: string | undefined,
  report: (p: NodeProgress) => void,
  messages: string[],
  outerOutputsMap: Map<string, Record<string, PortValue | undefined>>,
): Promise<BatchLoopOutcome> {
  if (planError) return { outputs: {}, notes: [], error: planError };
  if (!plan) return { outputs: {}, notes: [], error: '循环节点未生成执行计划：请检查循环连线' };
  if (env.depth >= MAX_SUBGRAPH_DEPTH) {
    return { outputs: {}, notes: [], error: `循环 / 子工作流嵌套层级过深（上限 ${MAX_SUBGRAPH_DEPTH} 层），可能存在无限递归` };
  }
  const backEdge = plan.backEdge;
  if (!backEdge) {
    return { outputs: {}, notes: [], error: '缺少回环输入：请把循环体末尾节点的输出连接回本循环节点的“回环输入”端口' };
  }
  const titleOfNode = (id: string) => {
    const n = plan.bodyNodes.find((x) => x.id === id);
    return n?.data.label?.trim() || (n ? env.defCache.get(n.data.typeId)?.title : '') || id;
  };
  const loopModeRaw = fieldString(params, 'loopMode', 'items');
  const loopMode: 'items' | 'for' | 'while' = loopModeRaw === 'for' ? 'for' : loopModeRaw === 'while' ? 'while' : 'items';
  const maxIter = requireInt(params, 'maxIterations', '最大迭代次数上限');
  if (maxIter < 1 || maxIter > 1_000_000) throw new UserError('最大迭代次数上限必须在 1–1000000 之间');
  const doneModeRaw = fieldString(params, 'doneMode', 'all');
  const doneMode: 'all' | 'concat' | 'last' = doneModeRaw === 'concat' ? 'concat' : doneModeRaw === 'last' ? 'last' : 'all';
  const doneLabel = doneMode === 'concat' ? '字节拼接' : doneMode === 'last' ? '最后一次迭代结果' : '全部迭代结果数组';
  const feedback = fieldBool(params, 'feedback', true);
  const logIterations = fieldBool(params, 'logIterations', true);
  const initialInput = inputs.in;
  if (initialInput === undefined) {
    return { outputs: {}, notes: [], error: '缺少启动输入“输入 / 启动数据”' };
  }

  let elements: PortValue[] | null = null;
  let countFor = 0;
  if (loopMode === 'items') {
    if (initialInput.kind === 'bytes') {
      elements = Array.from(initialInput.bytes, (b, i) =>
        bytesValue(new Uint8Array([b]), { note: `循环批次遍历：第 ${i} 个字节（共 ${initialInput.bytes.length} 字节）` }),
      );
    } else if (initialInput.kind === 'array') {
      elements = initialInput.items.slice();
    } else {
      return {
        outputs: {},
        notes: [],
        error: `遍历模式需要“输入 / 启动数据”为字节数组或数组类型，实际为${valueTypeName(initialInput)}`,
      };
    }
    countFor = elements.length;
    if (countFor > maxIter) {
      return { outputs: {}, notes: [], error: `遍历元素个数（${countFor}）超过最大迭代上限（${maxIter}），请提高上限或减少元素` };
    }
  } else if (loopMode === 'for') {
    countFor = requireInt(params, 'count', 'For 循环次数');
    if (countFor < 0) return { outputs: {}, notes: [], error: 'For 循环次数不能为负数' };
    if (countFor > maxIter) {
      return { outputs: {}, notes: [], error: `For 循环次数（${countFor}）超过最大迭代上限（${maxIter}），已被保护性拒绝，请提高上限或减少次数` };
    }
  }
  const whileSubject = fieldString(params, 'whileSubject', 'index') === 'variable' ? 'variable' : 'index';
  const whileVariable = fieldString(params, 'whileVariable', 'bits').trim();
  const whileOperator = fieldString(params, 'whileOperator', 'gt');
  const whileTargetText = fieldString(params, 'whileTarget', '0');
  const condDesc = loopMode === 'while' ? `${whileSubject === 'variable' ? whileVariable : 'index'} ${batchCompareLabel(whileOperator)} ${whileTargetText}` : '';
  const modeLabel =
    loopMode === 'items'
      ? `遍历数组 / 字节元素（共 ${countFor} 个元素）`
      : loopMode === 'for'
        ? `For 循环（计划 ${countFor} 次）`
        : `While 循环（条件 ${condDesc}）`;

  const accessor = makeVarAccessor(env.varStore);
  const signal = env.signal;
  const isAborted = () => Boolean(signal?.aborted);
  const yieldToUI = async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  };

  let current: PortValue | undefined = initialInput;
  const results: PortValue[] = [];
  let iteration = 0;
  let protectedStop = false;
  let lastLoopValue: PortValue | undefined;
  let lastBodyRuntime: Record<string, NodeRuntime> | undefined;
  let lastBodyLogs: LogEntry[] | undefined;

  messages.push(
    `循环批次开始：${modeLabel}，最大迭代上限 ${maxIter}；完成输出：${doneLabel}；${loopMode === 'items' ? '每轮自动遍历下一个元素' : feedback ? '开启结果反馈' : '关闭结果反馈'}；初始输入 ${formatValueShort(initialInput, 10)}`,
  );

  while (true) {
    if (isAborted()) break;
    let currentForIter: PortValue;
    let totalLabel: number | undefined;
    if (loopMode === 'items') {
      if (iteration >= elements!.length) break;
      currentForIter = elements![iteration];
      totalLabel = elements!.length;
    } else if (loopMode === 'for') {
      if (iteration >= countFor) break;
      if (current === undefined) return { outputs: {}, notes: [], error: 'For 循环缺少初始循环值', bodyRuntime: lastBodyRuntime, bodyLogs: lastBodyLogs };
      currentForIter = current;
      totalLabel = countFor;
    } else {
      if (iteration >= maxIter) {
        protectedStop = true;
        break;
      }
      let subject: number | bigint;
      let subjLabel: string;
      if (whileSubject === 'variable') {
        if (!whileVariable) return { outputs: {}, notes: [], error: 'While 条件变量名不能为空', bodyRuntime: lastBodyRuntime, bodyLogs: lastBodyLogs };
        const v = accessor.get(whileVariable, 'local');
        if (v === undefined) {
          return {
            outputs: {},
            notes: [],
            error: `While 条件变量 “${whileVariable}” 未定义，请先用变量节点设置或在工作流变量定义中初始化`,
            bodyRuntime: lastBodyRuntime,
            bodyLogs: lastBodyLogs,
          };
        }
        const n = tryNumeric(v);
        if (n === null) {
          return {
            outputs: {},
            notes: [],
            error: `While 条件变量 “${whileVariable}” 不是数值（当前为${valueTypeName(v)}），无法比较`,
            bodyRuntime: lastBodyRuntime,
            bodyLogs: lastBodyLogs,
          };
        }
        subject = n;
        subjLabel = `${whileVariable}=${formatNumber(n)}`;
      } else {
        subject = BigInt(iteration);
        subjLabel = `下一轮索引 ${iteration}`;
      }
      const target = parseBatchTarget(whileTargetText);
      const shouldRun = applyBatchCompareOp(compareNumbers(subject, target), whileOperator);
      if (logIterations) {
        messages.push(`While 条件判断（第 ${iteration + 1} 轮之前）：${subjLabel} ${batchCompareLabel(whileOperator)} ${formatNumber(target)} → ${shouldRun ? '真，继续循环' : '假，结束循环'}`);
      }
      if (!shouldRun) break;
      if (current === undefined) return { outputs: {}, notes: [], error: 'While 循环缺少初始循环值', bodyRuntime: lastBodyRuntime, bodyLogs: lastBodyLogs };
      currentForIter = current;
      totalLabel = maxIter;
    }

    const idx = iteration;
    report({
      text: `第 ${idx + 1}${loopMode === 'for' ? ` / ${countFor}` : ''} 次循环 · 当前循环值 ${formatValueShort(currentForIter, 6)}`,
      iteration: idx + 1,
      total: totalLabel,
      ratio: totalLabel && totalLabel > 0 ? idx / totalLabel : undefined,
    });

    // 每轮推入新的局部变量帧；循环体节点可用 变量读取（局部）访问 i / index / iteration / item / value / loop_input
    const localFrame = new Map<string, PortValue>([
      ['i', numberValue(BigInt(idx))],
      ['index', numberValue(BigInt(idx))],
      ['iteration', numberValue(BigInt(idx + 1))],
      ['item', currentForIter],
      ['value', currentForIter],
      ['loop_input', currentForIter],
    ]);
    const bodyInjections = new Map<string, PortValue>();
    for (const ext of plan.externalEdges) {
      const extVal = outerOutputsMap.get(ext.source)?.[ext.sourceHandle ?? 'out'];
      if (extVal !== undefined) {
        bodyInjections.set(portKey(ext.target, ext.targetHandle ?? ''), extVal);
      }
    }
    for (const le of plan.launchEdges) {
      const v = le.sourceHandle === 'index' ? numberValue(BigInt(idx)) : currentForIter;
      bodyInjections.set(portKey(le.target, le.targetHandle ?? ''), v);
    }
    env.varStore.locals.push(localFrame);
    let inner: GraphOutcome;
    try {
      inner = await runGraphInternal(
        { nodes: plan.bodyNodes, edges: plan.bodyEdges, injections: bodyInjections, injectionLabel: '循环输入' },
        { ...env, depth: env.depth + 1, progressNodeId: env.progressNodeId ?? loopId },
      );
    } finally {
      env.varStore.locals.pop();
    }
    lastBodyRuntime = inner.runtime;
    lastBodyLogs = inner.logs;
    // 去重：部分节点会同时通过 log 与 notes 记录相同说明
    const innerMessages = Array.from(new Set(inner.logs.flatMap((l) => l.messages.map((m) => `${l.title}：${m}`))));

    if (inner.cancelled || isAborted()) {
      if (logIterations) messages.push(`第 ${idx + 1} 次循环被中断（保留之前已完成的 ${iteration} 次结果）`);
      break;
    }
    const badLog = inner.logs.find((l) => l.status === 'error' || l.status === 'cancelled' || l.status === 'paused');
    if (badLog) {
      const reason =
        badLog.status === 'paused'
          ? `循环体节点「${badLog.title}」是断点并已暂停（循环批次内暂不支持断点暂停继续，请先禁用该断点）`
          : badLog.status === 'cancelled'
            ? `循环体节点「${badLog.title}」执行被中断`
            : `第 ${idx + 1} 次循环的循环体节点「${badLog.title}」执行失败：${badLog.error ?? '未知错误'}`;
      return { outputs: {}, notes: [], error: reason, bodyRuntime: lastBodyRuntime, bodyLogs: lastBodyLogs };
    }
    const backValue = inner.outputsByNode.get(backEdge.source)?.[backEdge.sourceHandle ?? 'out'];
    if (backValue === undefined) {
      return {
        outputs: {},
        notes: [],
        error: `第 ${idx + 1} 次循环未在回环输入端口产生数据：节点「${titleOfNode(backEdge.source)}」被跳过或没有输出`,
        bodyRuntime: lastBodyRuntime,
        bodyLogs: lastBodyLogs,
      };
    }

    results.push(backValue);
    lastLoopValue = currentForIter;
    if (logIterations) {
      messages.push(
        `第 ${idx + 1} 次循环${loopMode === 'for' ? ` / ${countFor}` : ''}：循环输出 ${formatValueShort(currentForIter, 8)} → 回环结果 ${formatValueShort(backValue, 12)}`,
      );
      for (const m of innerMessages.slice(0, 8)) messages.push(`  ↳ ${m}`);
      if (innerMessages.length > 8) messages.push(`  ↳ … 其余 ${innerMessages.length - 8} 条循环体内部日志已省略`);
    }
    if (loopMode !== 'items' && feedback) current = backValue;
    iteration++;
    await yieldToUI();
  }

  let done: PortValue | undefined;
  if (doneMode === 'concat') {
    const badIndex = results.findIndex((r) => r.kind !== 'bytes');
    if (badIndex >= 0) {
      return {
        outputs: { count: numberValue(BigInt(iteration)) },
        notes: [],
        error: `完成输出方式为“字节拼接”，但第 ${badIndex + 1} 次循环的回环结果不是字节数组（实际为${valueTypeName(results[badIndex])}），请改用“全部迭代结果数组”或调整循环体输出`,
        bodyRuntime: lastBodyRuntime,
        bodyLogs: lastBodyLogs,
      };
    }
    done = bytesValue(concatBytes(...results.map((r) => (r as BytesValue).bytes)));
  } else if (doneMode === 'last') {
    done = results.length > 0 ? results[results.length - 1] : initialInput;
  } else {
    done = arrayValue(results);
  }
  const cancelled = isAborted();
  const outputs: Record<string, PortValue | undefined> = {
    done,
    count: numberValue(BigInt(iteration)),
    loop: lastLoopValue,
    index: iteration > 0 ? numberValue(BigInt(iteration - 1)) : undefined,
  };
  const summary = `循环批次结束：${modeLabel}，实际执行 ${iteration} 次循环${protectedStop ? `；已达到最大迭代次数上限 ${maxIter} 并保护性终止` : ''}${cancelled ? `；已被用户中断（显示已完成的 ${iteration} 次循环结果）` : ''}；完成输出：${doneLabel}（${formatValueShort(done, 14)}）`;
  if (protectedStop) {
    messages.push(`保护提示：循环在达到最大迭代上限 ${maxIter} 后停止，请检查 While 条件变量是否在循环体内被正确修改。`);
  }
  report({
    text: `循环批次结束：共 ${iteration} 次循环${protectedStop ? '（达到最大迭代上限保护）' : ''}${cancelled ? '（已中断）' : ''}`,
    iteration,
    total: loopMode === 'for' ? countFor : loopMode === 'items' ? elements!.length : maxIter,
    ratio: 1,
  });
  return { outputs, notes: [summary], bodyRuntime: lastBodyRuntime, bodyLogs: lastBodyLogs };
}

async function runGraphInternal(input: GraphInput, env: EngineEnv): Promise<GraphOutcome> {
  const { nodes: allNodes, edges: allEdges, injections } = input;
  const startedAll = nowMs();
  const defs = makeDefResolver(env.subflows, env.defCache);
  const runtime: Record<string, NodeRuntime> = {};
  const logs: LogEntry[] = [];
  const outputsMap = new Map<string, Record<string, PortValue | undefined>>();
  // 提取 n8n 风格主画布循环：循环体节点从主拓扑中移出，由循环节点按轮调度
  const batchPlans = extractBatchPlans(allNodes, allEdges, defs);
  const nodes = batchPlans.nodes;
  const edges = batchPlans.edges;
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const incoming = new Map<string, FlowEdge[]>();
  for (const e of edges) {
    if (!nodeById.has(e.source) || !nodeById.has(e.target)) continue;
    const arr = incoming.get(e.target) ?? [];
    arr.push(e);
    incoming.set(e.target, arr);
  }

  const virtualEdges = variableDependencyEdges(nodes, defs, edges);
  // 外部只读捕获边需要先于循环节点执行
  for (const [loopId, plan] of batchPlans.plans.entries()) {
    for (const ext of plan.externalEdges) {
      if (nodeById.has(ext.source) && ext.source !== loopId) {
        virtualEdges.push({ source: ext.source, target: loopId });
      }
    }
  }
  const { order, cyclic } = topoOrder(nodes, edges, virtualEdges);
  const signal = env.signal;
  const isAborted = () => Boolean(signal?.aborted);

  for (const nodeId of order) {
    const node = nodeById.get(nodeId)!;
    const def = defs.resolve(node.data.typeId);
    const title = node.data.label?.trim() || def?.title || node.data.typeId;

    if (isAborted()) {
      const reason = '执行已中断，该节点未运行';
      runtime[nodeId] = { status: 'skipped', skipReason: reason, inputs: {}, outputs: {}, durationMs: 0 };
      logs.push({ nodeId, nodeTypeId: node.data.typeId, title, status: 'skipped', inputs: {}, outputs: {}, skipReason: reason, messages: [], durationMs: 0 });
      continue;
    }

    if (!def) {
      const err = `未知节点类型：${node.data.typeId}${parseSubflowTypeId(node.data.typeId) ? '（对应的子工作流未定义或未导入）' : ''}`;
      runtime[nodeId] = { status: 'error', error: err, inputs: {}, outputs: {}, durationMs: 0 };
      logs.push({ nodeId, nodeTypeId: node.data.typeId, title, status: 'error', inputs: {}, outputs: {}, error: err, messages: [], durationMs: 0 });
      continue;
    }
    const baseParams = mergedParams(def, node.data.params);
    const inputPorts = resolveInputs(def, baseParams);
    const validPortIds = new Set(inputPorts.map((p) => p.id));
    const edgeList = incoming.get(nodeId) ?? [];
    const inputs: Record<string, PortValue | undefined> = {};
    const missingRequired: string[] = [];
    const missingConnected: string[] = [];
    const typeErrors: string[] = [];
    const staleEdges: string[] = [];
    const injLabel = input.injectionLabel ?? '子工作流输入端口';

    // 检测失效连线（目标端口已因参数修改被移除）
    for (const e of edgeList) {
      const th = e.targetHandle ?? '';
      if (!validPortIds.has(th)) {
        const srcNode = nodeById.get(e.source);
        const srcDef = srcNode ? defs.resolve(srcNode.data.typeId) : undefined;
        const srcTitle = srcNode?.data.label?.trim() || srcDef?.title || e.source;
        staleEdges.push(`来自「${srcTitle}」的连线指向不存在的端口 “${th || '默认'}”`);
      }
    }

    if (staleEdges.length > 0) {
      const err = `存在失效连线（节点「${title}」）：${staleEdges.join('；')}，请删除或重新连线`;
      runtime[nodeId] = { status: 'error', error: err, inputs, outputs: {}, durationMs: 0 };
      logs.push({ nodeId, nodeTypeId: def.type, title, status: 'error', inputs, outputs: {}, error: err, messages: [], durationMs: 0 });
      continue;
    }

    for (const port of inputPorts) {
      const portEdges = edgeList.filter((e) => (e.targetHandle ?? null) === port.id);

      if (port.variadic) {
        if (portEdges.length === 0) {
          const injected = injections.get(portKey(nodeId, port.id));
          if (injected !== undefined) {
            inputs[port.id] = injected;
          } else {
            inputs[port.id] = undefined;
            if (!port.optional) missingRequired.push(port.label);
          }
          continue;
        }
        const collected: PortValue[] = [];
        const skippedUpstreams: string[] = [];
        for (const edge of portEdges) {
          const srcNode = nodeById.get(edge.source)!;
          const srcDef = defs.resolve(srcNode.data.typeId);
          const srcTitle = srcNode.data.label?.trim() || srcDef?.title || edge.source;
          const published = outputsMap.get(edge.source)?.[edge.sourceHandle ?? 'out'];
          if (!published) {
            skippedUpstreams.push(srcTitle);
            continue;
          }
          let val = published;
          if (port.type !== 'any' && published.kind !== port.type) {
            const edgeCoercion = (edge.data as { coercion?: CoercionConfig } | undefined)?.coercion;
            try {
              const coerced = coercePortValue(published, port.type, edgeCoercion, `输入“${port.label}”`);
              if (!coerced) {
                typeErrors.push(
                  `输入“${port.label}”需要${portTypeLabel(port.type)}，但上游（${srcTitle}）提供的是${portTypeLabel(published.kind)}`,
                );
                continue;
              }
              val = coerced;
            } catch (ce) {
              typeErrors.push(errMessage(ce));
              continue;
            }
          }
          collected.push(val);
        }
        if (collected.length > 0) {
          inputs[port.id] = arrayValue(collected);
        } else {
          inputs[port.id] = undefined;
          if (!port.optional) {
            missingConnected.push(`${port.label}（上游 ${skippedUpstreams.join('、')} 均未产生数据）`);
          }
        }
        continue;
      }

      const edge = portEdges[portEdges.length - 1];
      if (!edge) {
        const injected = injections.get(portKey(nodeId, port.id));
        if (injected !== undefined) {
          let val = injected;
          if (port.type !== 'any' && injected.kind !== port.type) {
            try {
              const coerced = coercePortValue(injected, port.type, undefined, `输入“${port.label}”`);
              if (!coerced) {
                typeErrors.push(`输入“${port.label}”需要${portTypeLabel(port.type)}，但${injLabel}提供的是${portTypeLabel(injected.kind)}`);
              } else {
                val = coerced;
              }
            } catch (ce) {
              typeErrors.push(errMessage(ce));
            }
          }
          inputs[port.id] = val;
        } else {
          inputs[port.id] = undefined;
          if (!port.optional) missingRequired.push(port.label);
        }
        continue;
      }
      const srcRt = runtime[edge.source];
      const srcNode = nodeById.get(edge.source)!;
      const srcDef = defs.resolve(srcNode.data.typeId);
      const srcTitle = srcNode.data.label?.trim() || srcDef?.title || edge.source;
      const published = outputsMap.get(edge.source)?.[edge.sourceHandle ?? 'out'];
      const held = published ?? (srcRt?.status === 'paused' ? srcRt.pendingOutputs?.[edge.sourceHandle ?? 'out'] : undefined);
      if (held) inputs[port.id] = held;
      if (!published) {
        // 可选输入若来自未命中分支，不跳过整个节点，回退为未连接（使用默认值/面板值）
        if (port.optional) {
          inputs[port.id] = undefined;
        } else {
          missingConnected.push(`${port.label}（上游「${srcTitle}」）`);
        }
        continue;
      }
      if (port.type !== 'any' && published.kind !== port.type) {
        const edgeCoercion = (edge.data as { coercion?: CoercionConfig } | undefined)?.coercion;
        try {
          const coerced = coercePortValue(published, port.type, edgeCoercion, `输入“${port.label}”`);
          if (!coerced) {
            typeErrors.push(
              `输入“${port.label}”需要${portTypeLabel(port.type)}，但上游（${srcTitle}）提供的是${portTypeLabel(published.kind)}`,
            );
          } else {
            inputs[port.id] = coerced;
          }
        } catch (ce) {
          typeErrors.push(errMessage(ce));
        }
      }
    }

    // 处理可连接参数端口（连接的值覆盖面板参数并校验）
    const params: Params = { ...baseParams };
    const overriddenParams: string[] = [];
    for (const { field, port } of getConnectableFields(def, baseParams)) {
      const val = inputs[port.id];
      if (val === undefined) continue;
      try {
        params[field.key] = coerceParamFromPortValue(field, val);
        overriddenParams.push(field.key);
      } catch (pe) {
        typeErrors.push(errMessage(pe));
      }
    }

    if (typeErrors.length > 0) {
      const err = `类型不匹配：${typeErrors.join('；')}`;
      runtime[nodeId] = { status: 'error', error: err, inputs, outputs: {}, durationMs: 0, overriddenParams };
      logs.push({ nodeId, nodeTypeId: def.type, title, status: 'error', inputs, outputs: {}, error: err, messages: [], durationMs: 0 });
      continue;
    }
    if (missingRequired.length > 0) {
      const err = `缺少必填输入：${missingRequired.join('、')}`;
      runtime[nodeId] = { status: 'error', error: err, inputs, outputs: {}, durationMs: 0, overriddenParams };
      logs.push({ nodeId, nodeTypeId: def.type, title, status: 'error', inputs, outputs: {}, error: err, messages: [], durationMs: 0 });
      continue;
    }
    if (missingConnected.length > 0) {
      const reason = `上游未产生数据（分支未命中、上游被跳过、断点暂停或上游被中断）：${missingConnected.join('、')}`;
      runtime[nodeId] = { status: 'skipped', skipReason: reason, inputs, outputs: {}, durationMs: 0, overriddenParams };
      logs.push({ nodeId, nodeTypeId: def.type, title, status: 'skipped', inputs, outputs: {}, skipReason: reason, messages: [], durationMs: 0 });
      continue;
    }

    const runStart = nowMs();
    const messages: string[] = [];
    let lastProgress: NodeProgress | undefined;
    const reportProgress = (p: NodeProgress) => {
      lastProgress = p;
      env.onProgress?.(env.progressNodeId ?? nodeId, p);
    };
    const accessor = makeVarAccessor(env.varStore);
    let lastYieldMs = nowMs();
    const ctx: RunContext = {
      nodeId,
      params,
      inputs,
      log: (message: string) => {
        if (message) messages.push(message);
      },
      report: reportProgress,
      isCancelled: isAborted,
      throwIfCancelled: () => {
        if (isAborted()) throw new CancelledError();
      },
      yieldToUI: async () => {
        const t = nowMs();
        if (t - lastYieldMs >= 16) {
          lastYieldMs = t;
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      },
      vars: accessor,
      runSubflow: (subflowId, subInputs, options) =>
        invokeSubflow({ ...env, progressNodeId: env.progressNodeId ?? nodeId }, subflowId, subInputs, options),
      getSubflowDef: (subflowId) => env.subflows.get(subflowId),
    };

    const shouldPause = Boolean(def.isBreakpoint) && params.enabled !== false && !env.resumed.has(nodeId);

    let loopBodyRuntime: Record<string, NodeRuntime> | null = null;
    let loopBodyLogs: LogEntry[] | null = null;
    try {
      let res: NodeRunResult;
      if (def.type === 'loop-batch') {
        const loopOutcome = await executeBatchLoopNode(
          nodeId,
          params,
          inputs,
          env,
          batchPlans.plans.get(nodeId),
          batchPlans.errors.get(nodeId),
          reportProgress,
          messages,
          outputsMap,
        );
        loopBodyRuntime = loopOutcome.bodyRuntime ?? null;
        loopBodyLogs = loopOutcome.bodyLogs ?? null;
        if (loopOutcome.error) throw new LoopBatchFailure(loopOutcome.error, loopOutcome);
        res = { outputs: loopOutcome.outputs, notes: loopOutcome.notes };
      } else {
        res = await def.run(ctx);
      }
      const outputs = res.outputs ?? {};
      const durationMs = nowMs() - runStart;
      if (res.notes && res.notes.length > 0) messages.push(...res.notes);
      if (isAborted()) {
        runtime[nodeId] = {
          status: 'cancelled',
          inputs,
          outputs,
          durationMs,
          notes: res.notes,
          progress: lastProgress,
          error: '执行已被用户中断（显示中断前已返回的部分结果）',
        };
        messages.push('执行已被用户中断，以下为中断前返回的部分结果（如有）');
        logs.push({ nodeId, nodeTypeId: def.type, title, status: 'cancelled', inputs, outputs, messages, durationMs });
      } else if (shouldPause) {
        runtime[nodeId] = {
          status: 'paused',
          inputs,
          outputs,
          pendingOutputs: outputs,
          durationMs,
          notes: res.notes,
          progress: lastProgress,
        };
        messages.push('命中断点：执行已暂停，下游节点被阻断。点击“继续执行”放行。');
        logs.push({ nodeId, nodeTypeId: def.type, title, status: 'paused', inputs, outputs, messages, durationMs });
      } else {
        outputsMap.set(nodeId, outputs);
        runtime[nodeId] = {
          status: 'ok',
          inputs,
          outputs,
          durationMs,
          notes: res.notes,
          progress: lastProgress,
          ...(overriddenParams.length > 0 ? { overriddenParams } : {}),
        };
        logs.push({ nodeId, nodeTypeId: def.type, title, status: 'ok', inputs, outputs, messages, durationMs });
      }
      // 循环批次：把最后一轮循环体的运行态与日志合并到主图（画布上的循环体节点可查看最近一轮结果）
      if (loopBodyRuntime) Object.assign(runtime, loopBodyRuntime);
      if (loopBodyLogs) logs.push(...loopBodyLogs);
    } catch (e) {
      const durationMs = nowMs() - runStart;
      if (e instanceof LoopBatchFailure) {
        const outcome = e.outcome;
        runtime[nodeId] = { status: 'error', error: e.message, inputs, outputs: {}, durationMs, progress: lastProgress };
        logs.push({ nodeId, nodeTypeId: def.type, title, status: 'error', inputs, outputs: {}, error: e.message, messages, durationMs });
        if (outcome.bodyRuntime) Object.assign(runtime, outcome.bodyRuntime);
        if (outcome.bodyLogs) logs.push(...outcome.bodyLogs);
      } else if (e instanceof CancelledError || isAborted()) {
        runtime[nodeId] = { status: 'cancelled', inputs, outputs: {}, durationMs, error: '执行已被用户中断', progress: lastProgress };
        messages.push('执行已被用户中断');
        logs.push({ nodeId, nodeTypeId: def.type, title, status: 'cancelled', inputs, outputs: {}, messages, durationMs });
      } else {
        const err = errMessage(e);
        runtime[nodeId] = { status: 'error', error: err, inputs, outputs: {}, durationMs, progress: lastProgress };
        logs.push({ nodeId, nodeTypeId: def.type, title, status: 'error', inputs, outputs: {}, error: err, messages, durationMs });
      }
    }
  }

  for (const nodeId of cyclic) {
    const node = nodeById.get(nodeId)!;
    const def = defs.resolve(node.data.typeId);
    const title = node.data.label?.trim() || def?.title || node.data.typeId;
    if (isAborted()) {
      const reason = '执行已中断，该节点未运行';
      runtime[nodeId] = { status: 'skipped', skipReason: reason, inputs: {}, outputs: {}, durationMs: 0 };
      logs.push({ nodeId, nodeTypeId: node.data.typeId, title, status: 'skipped', inputs: {}, outputs: {}, skipReason: reason, messages: [], durationMs: 0 });
    } else {
      const err = '检测到循环依赖，无法执行该节点（请断开环路）';
      runtime[nodeId] = { status: 'error', error: err, inputs: {}, outputs: {}, durationMs: 0 };
      logs.push({ nodeId, nodeTypeId: node.data.typeId, title, status: 'error', inputs: {}, outputs: {}, error: err, messages: [], durationMs: 0 });
    }
  }

  for (const n of allNodes) {
    if (!runtime[n.id]) runtime[n.id] = { status: 'idle', inputs: {}, outputs: {} };
  }

  let ok = 0;
  let error = 0;
  let paused = 0;
  let skipped = 0;
  let cancelledCount = 0;
  for (const rt of Object.values(runtime)) {
    if (rt.status === 'ok') ok++;
    else if (rt.status === 'error') error++;
    else if (rt.status === 'paused') paused++;
    else if (rt.status === 'skipped') skipped++;
    else if (rt.status === 'cancelled') cancelledCount++;
  }
  const summary: RunSummary = {
    at: Date.now(),
    durationMs: nowMs() - startedAll,
    ok,
    error,
    paused,
    skipped,
    cancelled: cancelledCount,
    total: allNodes.length,
  };
  const cancelled = cancelledCount > 0 || logs.some((l) => l.status === 'cancelled');
  return { runtime, logs, outputsByNode: outputsMap, cancelled, summary };
}

export async function executeGraph(
  nodes: FlowNode[],
  edges: FlowEdge[],
  options: ExecutionOptions = {},
): Promise<ExecutionResult> {
  const varStore = createVarStore(options.variables ?? []);
  const subflows = new Map<string, SubflowDef>();
  for (const sf of options.subflows ?? []) subflows.set(sf.id, sf);
  const env: EngineEnv = {
    subflows,
    varStore,
    resumed: options.resumed ?? new Set<string>(),
    signal: options.signal,
    onProgress: options.onProgress,
    depth: 0,
    callStack: new Set(),
    defCache: new Map(),
  };
  const outcome = await runGraphInternal({ nodes, edges, injections: new Map() }, env);
  return {
    runtime: outcome.runtime,
    logs: outcome.logs,
    summary: outcome.summary,
    variables: { global: mapToRecord(varStore.global), local: mapToRecord(varStore.locals[0]) },
    cancelled: outcome.cancelled,
  };
}

/* ------------------------------------------------------------------ */
/* 连线合法性检查（类型匹配提示）                                       */
/* ------------------------------------------------------------------ */

export interface ConnectionCheck {
  ok: boolean;
  reason?: string;
  sourceType?: string;
  targetType?: string;
  sourceLabel?: string;
  targetLabel?: string;
  coerced?: boolean;
}

export function checkConnection(nodes: FlowNode[], edges: FlowEdge[], conn: Connection): ConnectionCheck {
  const { source, target, sourceHandle, targetHandle } = conn;
  if (!source || !target) return { ok: false, reason: '连线缺少起点或终点' };
  if (source === target) return { ok: false, reason: '不能把节点连接到它自己' };
  const sourceNode = nodes.find((n) => n.id === source);
  const targetNode = nodes.find((n) => n.id === target);
  if (!sourceNode || !targetNode) return { ok: false, reason: '连线端点节点不存在' };
  const srcDef = getNodeDef(sourceNode.data.typeId);
  const tgtDef = getNodeDef(targetNode.data.typeId);
  if (!srcDef || !tgtDef) return { ok: false, reason: '连线端点节点类型未注册（子工作流可能已被删除）' };
  const srcPort = findPort(resolveOutputs(srcDef, mergedParams(srcDef, sourceNode.data.params)), sourceHandle ?? null);
  const tgtPort = findPort(resolveInputs(tgtDef, mergedParams(tgtDef, targetNode.data.params)), targetHandle ?? null);
  if (!srcPort) return { ok: false, reason: `${srcDef.title} 上不存在输出端口“${sourceHandle ?? '默认'}”` };
  if (!tgtPort) return { ok: false, reason: `${tgtDef.title} 上不存在输入端口“${targetHandle ?? '默认'}”` };
  const coerced = needsCoercion(srcPort.type, tgtPort.type);
  const base = {
    sourceType: srcPort.type,
    targetType: tgtPort.type,
    sourceLabel: srcPort.label,
    targetLabel: tgtPort.label,
    coerced,
  };
  if (!typesCompatible(srcPort.type, tgtPort.type)) {
    return {
      ...base,
      ok: false,
      reason: `类型不匹配：${srcDef.title}「${srcPort.label}」输出${portTypeLabel(srcPort.type)}，但 ${tgtDef.title}「${tgtPort.label}」需要${portTypeLabel(tgtPort.type)}`,
    };
  }
  if (tgtPort.variadic) {
    const exactDup = edges.find(
      (e) =>
        e.source === source &&
        (e.sourceHandle ?? null) === (sourceHandle ?? null) &&
        e.target === target &&
        (e.targetHandle ?? null) === (targetHandle ?? null),
    );
    if (exactDup) {
      return { ...base, ok: false, reason: `相同的连线已存在` };
    }
  } else {
    const existing = edges.find((e) => e.target === target && (e.targetHandle ?? null) === (targetHandle ?? null));
    if (existing) {
      return { ...base, ok: false, reason: `输入端口「${tgtPort.label}」已经连接，请先删除原有连线` };
    }
  }
  return { ...base, ok: true };
}

export function edgeDataForConnection(check: ConnectionCheck): {
  dataType?: string;
  sourceType?: string;
  targetType?: string;
  coerced?: boolean;
  coercion?: CoercionConfig;
} {
  if (check.coerced) {
    return {
      dataType: check.sourceType,
      sourceType: check.sourceType,
      targetType: check.targetType,
      coerced: true,
      ...(check.sourceType === 'number' && check.targetType === 'bytes'
        ? { coercion: { width: 1, endian: 'big', signed: false } }
        : {}),
    };
  }
  return { dataType: check.sourceType };
}

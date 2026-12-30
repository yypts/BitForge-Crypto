/** 工作流 JSON / YAML 导入导出（带格式校验；YAML 支持容错与警告） */
import type {
  DataType,
  FlowEdge,
  FlowNode,
  NodeData,
  Params,
  ParamValue,
  SubflowDef,
  SubflowPort,
  VariableDef,
  VariableScope,
  VariableType,
} from '../types';
import { mergedParams } from './engine';
import { getNodeDef } from '../nodes/registry';
import { UserError } from './bytes';
import { findPort, needsCoercion, resolveInputs, resolveOutputs, typesCompatible, type NodeDefinition } from '../nodes/types';
import { buildSubflowNodeDef, parseSubflowTypeId } from './subflowRuntime';
import { isValidVariableName, parseTypedValue } from './variables';

export const WORKFLOW_APP = 'BitForge Crypto';
export const WORKFLOW_VERSION = 1;
export const MAX_IMPORT_NODES = 500;
export const MAX_IMPORT_EDGES = 2000;
export const MAX_IMPORT_SUBFLOWS = 100;

export interface WorkflowFileNode {
  id: string;
  typeId: string;
  position: { x: number; y: number };
  params: Params;
  label?: string;
}

export interface WorkflowFileEdge {
  id: string;
  source: string;
  sourceHandle: string;
  target: string;
  targetHandle: string;
}

export interface WorkflowFileSubflow {
  id: string;
  name: string;
  description?: string;
  inputs: SubflowPort[];
  outputs: SubflowPort[];
  createdAt?: number;
  updatedAt?: number;
  nodes: WorkflowFileNode[];
  edges: WorkflowFileEdge[];
}

export interface WorkflowFile {
  app: string;
  version: number;
  exportedAt: string;
  variables: VariableDef[];
  subflows: WorkflowFileSubflow[];
  nodes: WorkflowFileNode[];
  edges: WorkflowFileEdge[];
}

export interface ParsedWorkflow {
  nodes: FlowNode[];
  edges: FlowEdge[];
  variables: VariableDef[];
  subflows: SubflowDef[];
  warnings: string[];
}

function serializeNode(n: FlowNode): WorkflowFileNode {
  return {
    id: n.id,
    typeId: n.data.typeId,
    position: { x: Math.round(n.position.x), y: Math.round(n.position.y) },
    params: { ...n.data.params },
    ...(n.data.label ? { label: n.data.label } : {}),
  };
}

function serializeEdge(e: FlowEdge): WorkflowFileEdge {
  return {
    id: e.id,
    source: e.source,
    sourceHandle: e.sourceHandle ?? '',
    target: e.target,
    targetHandle: e.targetHandle ?? '',
  };
}

const SENSITIVE_PARAM_KEYS = new Set(['key', 'password', 'salt', 'iv']);

export interface ExportOptions {
  /** 导出时清空密钥、口令、盐值、IV 等敏感参数 */
  stripKeys?: boolean;
  /** 导出前校验是否超出导入上限及是否存在失效连线（默认 true） */
  validate?: boolean;
}

function stripNodeParams(params: Params): Params {
  const out: Params = { ...params };
  for (const k of Object.keys(out)) {
    if (SENSITIVE_PARAM_KEYS.has(k) && typeof out[k] === 'string') {
      out[k] = '';
    }
  }
  return out;
}

function validateGraphForExport(
  nodes: FlowNode[],
  edges: FlowEdge[],
  subflows: SubflowDef[],
  scopeLabel = '',
): void {
  if (nodes.length > MAX_IMPORT_NODES) {
    throw new UserError(`${scopeLabel}节点数量（${nodes.length}）超过导入上限（${MAX_IMPORT_NODES}），请拆分工作流后再导出`);
  }
  if (edges.length > MAX_IMPORT_EDGES) {
    throw new UserError(`${scopeLabel}连线数量（${edges.length}）超过导入上限（${MAX_IMPORT_EDGES}），请精简连线后再导出`);
  }
  const subMap = new Map(subflows.map((s) => [s.id, s]));
  const lookup = makeLookup(subMap);
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  for (const e of edges) {
    const src = nodeMap.get(e.source);
    const tgt = nodeMap.get(e.target);
    if (!src || !tgt) continue;
    const srcDef = lookup.resolve(src.data.typeId);
    const tgtDef = lookup.resolve(tgt.data.typeId);
    if (srcDef && e.sourceHandle) {
      const sp = findPort(resolveOutputs(srcDef, { ...srcDef.defaultParams, ...src.data.params }), e.sourceHandle);
      if (!sp) {
        throw new UserError(`${scopeLabel}存在失效连线：节点「${src.data.label || srcDef.title}」不存在输出端口 “${e.sourceHandle}”，请清理后再导出`);
      }
    }
    if (tgtDef && e.targetHandle) {
      const tp = findPort(resolveInputs(tgtDef, { ...tgtDef.defaultParams, ...tgt.data.params }), e.targetHandle);
      if (!tp) {
        throw new UserError(`${scopeLabel}存在失效连线：节点「${tgt.data.label || tgtDef.title}」不存在输入端口 “${e.targetHandle}”，请清理后再导出`);
      }
    }
  }
}

export function buildWorkflowFile(
  nodes: FlowNode[],
  edges: FlowEdge[],
  variables: VariableDef[] = [],
  subflows: SubflowDef[] = [],
  options: ExportOptions = {},
): WorkflowFile {
  if (options.validate !== false) {
    if (subflows.length > MAX_IMPORT_SUBFLOWS) {
      throw new UserError(`子工作流数量（${subflows.length}）超过导入上限（${MAX_IMPORT_SUBFLOWS}）`);
    }
    validateGraphForExport(nodes, edges, subflows);
    for (const s of subflows) {
      validateGraphForExport(s.nodes, s.edges, subflows, `子工作流「${s.name}」`);
    }
  }
  const mapNode = (n: FlowNode) => {
    const s = serializeNode(n);
    return options.stripKeys ? { ...s, params: stripNodeParams(s.params) } : s;
  };
  return {
    app: WORKFLOW_APP,
    version: WORKFLOW_VERSION,
    exportedAt: new Date().toISOString(),
    variables: variables.map((v) => ({ name: v.name, type: v.type, scope: v.scope, value: v.value, ...(v.description ? { description: v.description } : {}) })),
    subflows: subflows.map((s) => ({
      id: s.id,
      name: s.name,
      ...(s.description ? { description: s.description } : {}),
      inputs: s.inputs.map((p) => ({ ...p })),
      outputs: s.outputs.map((p) => ({ ...p })),
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      nodes: s.nodes.map(mapNode),
      edges: s.edges.map(serializeEdge),
    })),
    nodes: nodes.map(mapNode),
    edges: edges.map(serializeEdge),
  };
}

export function workflowToJSON(
  nodes: FlowNode[],
  edges: FlowEdge[],
  variables: VariableDef[] = [],
  subflows: SubflowDef[] = [],
  options: ExportOptions = {},
): string {
  return JSON.stringify(buildWorkflowFile(nodes, edges, variables, subflows, options), null, 2);
}

/* ------------------------------------------------------------------ */
/* 解析辅助                                                             */
/* ------------------------------------------------------------------ */

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

interface ParseCtx {
  lenient: boolean;
  warnings: string[];
  warn: (msg: string) => void;
  error: (msg: string) => never;
}

const DATA_TYPES: DataType[] = ['bytes', 'string', 'number', 'boolean', 'array', 'any'];
const VAR_TYPES: VariableType[] = ['string', 'number', 'bytes', 'boolean'];

function mergeAndValidateParams(def: NodeDefinition, raw: unknown, nodeId: string, ctx: ParseCtx): Params {
  const merged: Params = { ...def.defaultParams };
  if (raw === undefined || raw === null) {
    if (ctx.lenient && Object.keys(def.defaultParams).length > 0) ctx.warn(`节点 ${nodeId} 缺少参数 params，已使用默认参数`);
    return merged;
  }
  if (!isRecord(raw)) ctx.error(`节点 ${nodeId} 的 params 必须是对象`);
  const fieldByKey = new Map(def.fields.map((f) => [f.key, f]));
  for (const [k, v] of Object.entries(raw)) {
    if (!(k in def.defaultParams)) {
      if (ctx.lenient) {
        ctx.warn(`节点 ${nodeId} 包含未知参数 “${k}”，已忽略`);
        continue;
      }
      ctx.error(`节点 ${nodeId} 包含未知参数 “${k}”`);
    }
    if (typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean') {
      ctx.error(`节点 ${nodeId} 参数 ${k} 的类型不受支持（仅支持字符串 / 数值 / 布尔）`);
    }
    if (typeof v === 'number' && !Number.isFinite(v)) {
      ctx.error(`节点 ${nodeId} 参数 ${k} 不是有限数值`);
    }
    const field = fieldByKey.get(k);
    if (field) {
      if (field.kind === 'select' && field.options && field.options.length > 0) {
        const strVal = String(v);
        const allowed = field.options.map((o) => o.value);
        if (!allowed.includes(strVal)) {
          const msg = `节点 ${nodeId} 参数 “${field.label}” (${k}) 的值 “${strVal}” 不在允许选项中（允许：${allowed.join(' / ')}）`;
          if (ctx.lenient) {
            ctx.warn(`${msg}，已回退为默认值`);
            continue;
          }
          ctx.error(msg);
        }
        merged[k] = strVal;
        continue;
      }
      if (field.kind === 'number') {
        const num = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
        if (!Number.isFinite(num)) {
          const msg = `节点 ${nodeId} 参数 “${field.label}” (${k}) 必须是数值（当前：${String(v)}）`;
          if (ctx.lenient) {
            ctx.warn(`${msg}，已回退为默认值`);
            continue;
          }
          ctx.error(msg);
        }
        if (field.min !== undefined && num < field.min) {
          const msg = `节点 ${nodeId} 参数 “${field.label}” (${k}) 值 ${num} 小于最小值 ${field.min}`;
          if (ctx.lenient) {
            ctx.warn(`${msg}，已回退为默认值`);
            continue;
          }
          ctx.error(msg);
        }
        if (field.max !== undefined && num > field.max) {
          const msg = `节点 ${nodeId} 参数 “${field.label}” (${k}) 值 ${num} 大于最大值 ${field.max}`;
          if (ctx.lenient) {
            ctx.warn(`${msg}，已回退为默认值`);
            continue;
          }
          ctx.error(msg);
        }
        merged[k] = num;
        continue;
      }
      if (field.kind === 'toggle') {
        if (typeof v !== 'boolean') {
          const msg = `节点 ${nodeId} 参数 “${field.label}” (${k}) 必须是布尔值（当前：${String(v)}）`;
          if (ctx.lenient) {
            ctx.warn(`${msg}，已回退为默认值`);
            continue;
          }
          ctx.error(msg);
        }
        merged[k] = v;
        continue;
      }
    }
    merged[k] = v;
  }
  return merged;
}

interface DefLookup {
  resolve: (typeId: string) => NodeDefinition | undefined;
}

function makeLookup(tempSubflows: Map<string, SubflowDef>): DefLookup {
  return {
    resolve(typeId: string) {
      const sfId = parseSubflowTypeId(typeId);
      if (sfId) {
        const sf = tempSubflows.get(sfId);
        return sf ? buildSubflowNodeDef(sf) : undefined;
      }
      return getNodeDef(typeId);
    },
  };
}

function parseNodesArray(rawNodes: unknown, lookup: DefLookup, ctx: ParseCtx, scopeLabel = ''): FlowNode[] {
  if (!Array.isArray(rawNodes)) ctx.error(`${scopeLabel}缺少 nodes 数组`);
  if (rawNodes.length > MAX_IMPORT_NODES) ctx.error(`${scopeLabel}节点数量超过上限（最多 ${MAX_IMPORT_NODES} 个）`);
  const nodes: FlowNode[] = [];
  const seenIds = new Set<string>();
  let autoCount = 0;
  for (let i = 0; i < rawNodes.length; i++) {
    const raw = rawNodes[i];
    if (!isRecord(raw)) ctx.error(`${scopeLabel}第 ${i + 1} 个节点不是对象`);
    let id = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id.trim() : '';
    if (!id) {
      autoCount++;
      id = `node-${autoCount}`;
      while (seenIds.has(id)) {
        autoCount++;
        id = `node-${autoCount}`;
      }
      ctx.warn(`${scopeLabel}第 ${i + 1} 个节点缺少 id，已自动分配为 ${id}`);
    }
    if (seenIds.has(id)) ctx.error(`${scopeLabel}节点 id 重复：${id}`);
    seenIds.add(id);
    const typeIdRaw = raw.typeId ?? raw.type;
    const typeId = typeof typeIdRaw === 'string' ? typeIdRaw.trim() : '';
    if (!typeId) ctx.error(`${scopeLabel}节点 ${id} 缺少 typeId（节点类型）`);
    const def = lookup.resolve(typeId);
    if (!def) {
      if (parseSubflowTypeId(typeId)) ctx.error(`${scopeLabel}节点 ${id} 引用了未定义的子工作流：${typeId}（缺少子工作流定义）`);
      ctx.error(`${scopeLabel}节点 ${id} 使用了未知类型 “${typeId}”`);
    }
    let position: { x: number; y: number };
    const posRaw = raw.position;
    if (isRecord(posRaw) && typeof posRaw.x === 'number' && typeof posRaw.y === 'number' && Number.isFinite(posRaw.x) && Number.isFinite(posRaw.y) && Math.abs(posRaw.x) <= 1e7 && Math.abs(posRaw.y) <= 1e7) {
      position = { x: posRaw.x, y: posRaw.y };
    } else if (ctx.lenient) {
      position = { x: 80 + (i % 4) * 330, y: 60 + Math.floor(i / 4) * 300 };
      const reason = posRaw === undefined ? '缺少 position' : '的 position 格式非法';
      ctx.warn(`${scopeLabel}节点 ${id} ${reason}，已自动排布到 (${position.x}, ${position.y})`);
    } else {
      ctx.error(`${scopeLabel}节点 ${id} 的 position 必须包含有限数值 x、y`);
    }
    const params = mergeAndValidateParams(def, raw.params, id, ctx);
    const label = typeof raw.label === 'string' && raw.label.trim() !== '' ? raw.label.trim().slice(0, 60) : undefined;
    const nodeData: NodeData = { typeId, params, ...(label ? { label } : {}) };
    nodes.push({ id, type: 'forge', position, data: nodeData });
  }
  return nodes;
}

function parseEdgesArray(rawEdges: unknown, nodes: FlowNode[], lookup: DefLookup, ctx: ParseCtx, scopeLabel = ''): FlowEdge[] {
  if (!Array.isArray(rawEdges)) ctx.error(`${scopeLabel}缺少 edges 数组`);
  if (rawEdges.length > MAX_IMPORT_EDGES) ctx.error(`${scopeLabel}连线数量超过上限（最多 ${MAX_IMPORT_EDGES} 条）`);
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const edges: FlowEdge[] = [];
  const seenEdgeIds = new Set<string>();
  const usedInputs = new Set<string>();
  for (let i = 0; i < rawEdges.length; i++) {
    const raw = rawEdges[i];
    if (!isRecord(raw)) ctx.error(`${scopeLabel}第 ${i + 1} 条连线不是对象`);
    const source = typeof raw.source === 'string' ? raw.source : '';
    const target = typeof raw.target === 'string' ? raw.target : '';
    const srcNode = nodeById.get(source);
    const tgtNode = nodeById.get(target);
    if (!srcNode || !tgtNode) ctx.error(`${scopeLabel}第 ${i + 1} 条连线的起点或终点节点不存在（${source || '空'} → ${target || '空'}）`);
    if (source === target) ctx.error(`${scopeLabel}第 ${i + 1} 条连线连接了节点自身（${source}）`);
    const srcDef = lookup.resolve(srcNode.data.typeId)!;
    const tgtDef = lookup.resolve(tgtNode.data.typeId)!;
    const srcPorts = resolveOutputs(srcDef, mergedParams(srcDef, srcNode.data.params));
    const tgtPorts = resolveInputs(tgtDef, mergedParams(tgtDef, tgtNode.data.params));
    let sourceHandle = typeof raw.sourceHandle === 'string' ? raw.sourceHandle : raw.sourceHandle === undefined || raw.sourceHandle === null ? '' : String(raw.sourceHandle);
    let targetHandle = typeof raw.targetHandle === 'string' ? raw.targetHandle : raw.targetHandle === undefined || raw.targetHandle === null ? '' : String(raw.targetHandle);
    if (!sourceHandle) {
      if (ctx.lenient && srcPorts.length === 1) {
        sourceHandle = srcPorts[0].id;
        ctx.warn(`${scopeLabel}第 ${i + 1} 条连线缺少 sourceHandle，已根据唯一输出端口自动推断为 “${sourceHandle}”`);
      } else {
        ctx.error(`${scopeLabel}第 ${i + 1} 条连线缺少来源端口 sourceHandle${srcPorts.length !== 1 ? '（来源节点有多个输出端口，无法自动推断）' : ''}`);
      }
    }
    if (!targetHandle) {
      if (ctx.lenient && tgtPorts.length === 1) {
        targetHandle = tgtPorts[0].id;
        ctx.warn(`${scopeLabel}第 ${i + 1} 条连线缺少 targetHandle，已根据唯一输入端口自动推断为 “${targetHandle}”`);
      } else {
        ctx.error(`${scopeLabel}第 ${i + 1} 条连线缺少目标端口 targetHandle${tgtPorts.length !== 1 ? '（目标节点有多个输入端口，无法自动推断）' : ''}`);
      }
    }
    const srcPort = findPort(srcPorts, sourceHandle);
    const tgtPort = findPort(tgtPorts, targetHandle);
    if (!srcPort) ctx.error(`${scopeLabel}第 ${i + 1} 条连线引用了不存在的输出端口：${srcDef.title}.${sourceHandle}`);
    if (!tgtPort) ctx.error(`${scopeLabel}第 ${i + 1} 条连线引用了不存在的输入端口：${tgtDef.title}.${targetHandle}`);
    if (!typesCompatible(srcPort.type, tgtPort.type)) {
      ctx.error(`${scopeLabel}第 ${i + 1} 条连线类型不匹配（${srcDef.title}.${srcPort.label} → ${tgtDef.title}.${tgtPort.label}）`);
    }
    const inputKey = `${target}\u0000${targetHandle}`;
    if (!tgtPort.variadic) {
      if (usedInputs.has(inputKey)) ctx.error(`${scopeLabel}输入端口被多条连线占用：${tgtDef.title}「${tgtPort.label}」`);
      usedInputs.add(inputKey);
    }
    const baseEdgeId = typeof raw.id === 'string' && raw.id.trim() !== '' ? raw.id.trim() : `edge-${i + 1}`;
    let edgeId = baseEdgeId;
    let suffix = i + 1;
    while (seenEdgeIds.has(edgeId)) {
      edgeId = `${baseEdgeId}-${suffix}`;
      suffix++;
    }
    seenEdgeIds.add(edgeId);
    const coerced = needsCoercion(srcPort.type, tgtPort.type);
    const edgeData: Record<string, unknown> = { dataType: srcPort.type };
    if (coerced) {
      edgeData.coerced = true;
      edgeData.sourceType = srcPort.type;
      edgeData.targetType = tgtPort.type;
      if (srcPort.type === 'number' && tgtPort.type === 'bytes') {
        edgeData.coercion = { width: 1, endian: 'big', signed: false };
      }
    }
    edges.push({ id: edgeId, source, sourceHandle, target, targetHandle, type: 'data', data: edgeData });
  }
  return edges;
}

function parseVariablesArray(raw: unknown, ctx: ParseCtx): VariableDef[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    if (ctx.lenient) {
      ctx.warn('variables 字段不是数组，已忽略变量定义');
      return [];
    }
    ctx.error('variables 字段必须是数组');
  }
  const out: VariableDef[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!isRecord(item)) {
      if (ctx.lenient) {
        ctx.warn(`第 ${i + 1} 个变量定义不是对象，已跳过`);
        continue;
      }
      ctx.error(`第 ${i + 1} 个变量定义必须是对象`);
    }
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!name) {
      if (ctx.lenient) {
        ctx.warn(`第 ${i + 1} 个变量定义缺少变量名，已跳过`);
        continue;
      }
      ctx.error(`第 ${i + 1} 个变量定义缺少 name`);
    }
    if (!isValidVariableName(name)) {
      if (ctx.lenient) {
        ctx.warn(`变量名 “${name}” 含不支持的字符，已跳过该变量定义`);
        continue;
      }
      ctx.error(`变量名 “${name}” 不合法：需以字母、下划线或中文开头，只能包含字母、数字、下划线与中文`);
    }
    let type = (typeof item.type === 'string' ? item.type.trim().toLowerCase() : '') as VariableType;
    if (!VAR_TYPES.includes(type)) {
      if (ctx.lenient) {
        ctx.warn(`变量 “${name}” 的类型缺失或不受支持（${String(item.type ?? '空')}），已按 string 处理`);
        type = 'string';
      } else {
        ctx.error(`变量 “${name}” 的 type 不受支持：${String(item.type ?? '空')}（可选 string / number / bytes / boolean）`);
      }
    }
    const scope: VariableScope = item.scope === 'local' ? 'local' : 'global';
    if (item.scope !== undefined && item.scope !== 'global' && item.scope !== 'local') {
      if (ctx.lenient) ctx.warn(`变量 “${name}” 的 scope “${String(item.scope)}” 不受支持，已按 global 处理`);
      else ctx.error(`变量 “${name}” 的 scope 只能是 global 或 local`);
    }
    const defaultForType = (): string => (type === 'number' ? '0' : type === 'boolean' ? 'false' : '');
    let value: string;
    if (item.value === undefined || item.value === null) {
      if (ctx.lenient) {
        value = defaultForType();
        ctx.warn(`变量 “${name}” 缺少初始值 value，已按 ${type} 类型默认值 “${value}” 处理`);
      } else {
        ctx.error(`变量 “${name}” 缺少初始值 value`);
      }
    } else if (typeof item.value === 'string') value = item.value;
    else if (typeof item.value === 'number' || typeof item.value === 'boolean') value = String(item.value);
    else {
      ctx.error(`变量 “${name}” 的初始值 value 必须是字符串、数字或布尔值`);
    }
    // 校验初始值语义：严格模式直接报错；YAML 容错模式回退为该类型默认值并给出警告
    try {
      parseTypedValue(type, value, `变量“${name}”的初始值`);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      if (ctx.lenient) {
        value = defaultForType();
        ctx.warn(`变量 “${name}” 的初始值非法（${reason}），已回退为 “${value}”`);
      } else {
        ctx.error(reason);
      }
    }
    const key = `${scope}\u0000${name}`;
    if (seen.has(key)) {
      if (ctx.lenient) {
        ctx.warn(`变量定义重复：${scope === 'global' ? '全局' : '局部'}变量 “${name}”，已保留首次出现的定义`);
        continue;
      }
      ctx.error(`变量定义重复：${scope === 'global' ? '全局' : '局部'}变量 “${name}”`);
    }
    seen.add(key);
    out.push({ name, type, scope, value, ...(typeof item.description === 'string' && item.description ? { description: item.description } : {}) });
  }
  return out;
}

function parsePorts(raw: unknown, kind: 'inputs' | 'outputs', sfName: string, ctx: ParseCtx): SubflowPort[] {
  if (raw === undefined || raw === null) {
    if (ctx.lenient) {
      ctx.warn(`子工作流「${sfName}」缺少 ${kind} 端口列表，已按空列表处理`);
      return [];
    }
    ctx.error(`子工作流「${sfName}」缺少 ${kind} 数组`);
  }
  if (!Array.isArray(raw)) {
    if (ctx.lenient) {
      ctx.warn(`子工作流「${sfName}」的 ${kind} 不是数组，已按空列表处理`);
      return [];
    }
    ctx.error(`子工作流「${sfName}」的 ${kind} 必须是数组`);
  }
  const out: SubflowPort[] = [];
  const seen = new Set<string>();
  const prefix = kind === 'inputs' ? 'in' : 'out';
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!isRecord(item)) ctx.error(`子工作流「${sfName}」的 ${kind} 第 ${i + 1} 项不是对象`);
    let id = typeof item.id === 'string' && item.id.trim() !== '' ? item.id.trim() : '';
    if (!id) {
      id = `${prefix}${i + 1}`;
      ctx.warn(`子工作流「${sfName}」的 ${kind} 第 ${i + 1} 项缺少 id，已自动分配为 ${id}`);
    }
    while (seen.has(id)) {
      id = `${prefix}-${i + 1}-${Math.floor(Math.random() * 1000)}`;
    }
    seen.add(id);
    const internalNodeId = typeof item.internalNodeId === 'string' ? item.internalNodeId.trim() : '';
    const internalHandle = typeof item.internalHandle === 'string' ? item.internalHandle.trim() : '';
    if (!internalNodeId || !internalHandle) {
      ctx.error(`子工作流「${sfName}」的端口 “${id}” 缺少 internalNodeId 或 internalHandle（无法确定对应的内部节点端口）`);
    }
    let type = (typeof item.type === 'string' ? item.type.trim() : 'any') as DataType;
    if (!DATA_TYPES.includes(type)) {
      if (ctx.lenient) {
        ctx.warn(`子工作流「${sfName}」端口 “${id}” 的类型 “${String(item.type)}” 不受支持，已按 any 处理`);
        type = 'any';
      } else {
        ctx.error(`子工作流「${sfName}」端口 “${id}” 的类型不受支持：${String(item.type)}`);
      }
    }
    out.push({ id, label: typeof item.label === 'string' && item.label.trim() ? item.label.trim() : id, type, internalNodeId, internalHandle });
  }
  return out;
}

interface StructuralSubflow {
  raw: Record<string, unknown>;
  def: SubflowDef;
}

function parseSubflows(raw: unknown, ctx: ParseCtx, tempMap: Map<string, SubflowDef>): SubflowDef[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    if (ctx.lenient) {
      ctx.warn('subflows 字段不是数组，已忽略子工作流定义');
      return [];
    }
    ctx.error('subflows 字段必须是数组');
  }
  if (raw.length > MAX_IMPORT_SUBFLOWS) ctx.error(`子工作流数量超过上限（最多 ${MAX_IMPORT_SUBFLOWS} 个）`);
  const structural: StructuralSubflow[] = [];
  const seenIds = new Set<string>();
  // 阶段 1：解析结构、端口并登记临时定义（供内部节点引用其他子工作流时解析端口）
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!isRecord(item)) ctx.error(`第 ${i + 1} 个子工作流定义不是对象`);
    let id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : '';
    if (!id) {
      id = `sf-${i + 1}`;
      ctx.warn(`第 ${i + 1} 个子工作流缺少 id，已自动分配为 ${id}`);
    }
    if (seenIds.has(id)) ctx.error(`子工作流 id 重复：${id}`);
    seenIds.add(id);
    let name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : '';
    if (!name) {
      name = `未命名子工作流 ${i + 1}`;
      ctx.warn(`子工作流 ${id} 缺少名称，已命名为 “${name}”`);
    }
    const description = typeof item.description === 'string' ? item.description : undefined;
    const inputs = parsePorts(item.inputs, 'inputs', name, ctx);
    const outputs = parsePorts(item.outputs, 'outputs', name, ctx);
    const now = Date.now();
    const def: SubflowDef = {
      id,
      name,
      ...(description ? { description } : {}),
      inputs,
      outputs,
      nodes: [],
      edges: [],
      createdAt: typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : now,
      updatedAt: typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : now,
    };
    tempMap.set(id, def);
    structural.push({ raw: item, def });
  }

  // 阶段 2：解析每个子工作流内部节点与连线，并校验端口映射
  const lookup = makeLookup(tempMap);
  for (const { raw: item, def } of structural) {
    const tag = `子工作流「${def.name}」`;
    if (item.nodes === undefined || item.nodes === null) {
      if (ctx.lenient) ctx.warn(`${tag}缺少 nodes，已按空画布处理`);
      else ctx.error(`${tag}缺少 nodes 数组`);
    }
    const rawNodes = item.nodes === undefined || item.nodes === null ? [] : item.nodes;
    const nodes = parseNodesArray(rawNodes, lookup, ctx, `${tag}的`);
    let rawEdges = item.edges;
    if (rawEdges === undefined || rawEdges === null) {
      if (ctx.lenient) {
        ctx.warn(`${tag}缺少 edges，已按无连线处理`);
        rawEdges = [];
      } else {
        ctx.error(`${tag}缺少 edges 数组`);
      }
    }
    const edges = parseEdgesArray(rawEdges, nodes, lookup, ctx, `${tag}的`);
    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const validateBindings = (ports: SubflowPort[], kind: 'inputs' | 'outputs') => {
      for (const p of ports) {
        const target = nodeById.get(p.internalNodeId);
        if (!target) ctx.error(`${tag}的${kind === 'inputs' ? '输入' : '输出'}端口 “${p.label}” 映射的内部节点不存在：${p.internalNodeId}`);
        const tDef = lookup.resolve(target.data.typeId)!;
        const tParams = mergedParams(tDef, target.data.params);
        const portsOfNode = kind === 'inputs' ? resolveInputs(tDef, tParams) : resolveOutputs(tDef, tParams);
        const internal = findPort(portsOfNode, p.internalHandle);
        if (!internal) {
          ctx.error(
            `${tag}的${kind === 'inputs' ? '输入' : '输出'}端口 “${p.label}” 映射到不存在的${kind === 'inputs' ? '输入' : '输出'}端口：${tDef.title}.${p.internalHandle}`,
          );
        }
        const okType = p.type === 'any' || internal.type === 'any' || p.type === internal.type;
        if (!okType) {
          ctx.error(
            `${tag}的${kind === 'inputs' ? '输入' : '输出'}端口 “${p.label}” 声明类型为 ${p.type}，但内部端口 ${tDef.title}.${internal.label} 的类型为 ${internal.type}，类型不兼容`,
          );
        }
      }
    };
    validateBindings(def.inputs, 'inputs');
    validateBindings(def.outputs, 'outputs');
    def.nodes = nodes;
    def.edges = edges;
    tempMap.set(def.id, def);
  }
  return structural.map((s) => s.def);
}

/** 解析已经转换为 JS 对象的工作流数据（JSON.parse 或 YAML 解析结果） */
export function parseWorkflowData(data: unknown, opts: { lenient?: boolean } = {}): ParsedWorkflow {
  const ctx: ParseCtx = {
    lenient: Boolean(opts.lenient),
    warnings: [],
    warn(msg) {
      if (ctx.lenient) ctx.warnings.push(msg);
    },
    error(msg) {
      throw new Error(msg);
    },
  };
  if (!isRecord(data)) ctx.error(ctx.lenient ? 'YAML 根节点必须是键值映射（对象）' : '工作流文件根节点必须是 JSON 对象');
  if (data.app === undefined) ctx.warn(`缺少 app 标识，已按 ${WORKFLOW_APP} 工作流处理`);
  if (data.version === undefined) ctx.warn(`缺少 version 字段，已按版本 ${WORKFLOW_VERSION} 处理`);
  else if (data.version !== WORKFLOW_VERSION) ctx.error(`不支持的工作流版本：${String(data.version)}（当前仅支持版本 ${WORKFLOW_VERSION}）`);
  if (data.exportedAt === undefined) ctx.warn('缺少 exportedAt 导出时间字段（非关键字段）');

  const tempMap = new Map<string, SubflowDef>();
  const subflows = parseSubflows(data.subflows, ctx, tempMap);
  const lookup = makeLookup(tempMap);
  const variables = parseVariablesArray(data.variables, ctx);

  if (data.nodes === undefined || data.nodes === null) {
    if (ctx.lenient) ctx.warn('缺少 nodes 节点列表，已按空画布导入');
    else ctx.error('工作流文件缺少 nodes 或 edges 数组');
  }
  const nodes = parseNodesArray(data.nodes === undefined || data.nodes === null ? [] : data.nodes, lookup, ctx, '');

  let rawEdges = data.edges;
  if (rawEdges === undefined || rawEdges === null) {
    if (ctx.lenient) {
      ctx.warn('缺少 edges 连线列表，已按无连线导入');
      rawEdges = [];
    } else {
      ctx.error('工作流文件缺少 nodes 或 edges 数组');
    }
  }
  const edges = parseEdgesArray(rawEdges, nodes, lookup, ctx, '');
  return { nodes, edges, variables, subflows, warnings: ctx.warnings };
}

export function parseWorkflowJSON(text: string): ParsedWorkflow {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`JSON 解析失败：${e instanceof Error ? e.message : String(e)}`);
  }
  return parseWorkflowData(data, { lenient: false });
}

export function makeParamValue(raw: string, kind: 'string' | 'number' | 'boolean'): ParamValue {
  if (kind === 'string') return raw;
  if (kind === 'boolean') return raw === 'true';
  const n = Number(raw);
  return Number.isFinite(n) ? n : raw;
}

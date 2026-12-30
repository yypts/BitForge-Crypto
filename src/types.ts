import type { Edge, Node } from '@xyflow/react';

/** 端口的逻辑数据类型 */
export type DataType = 'bytes' | 'string' | 'number' | 'boolean' | 'array' | 'any';

export interface TypeMeta {
  label: string;
  color: string;
  bg: string;
  border: string;
}

export const TYPE_META: Record<DataType, TypeMeta> = {
  bytes: {
    label: '字节数组',
    color: '#22d3ee',
    bg: 'rgba(34,211,238,0.12)',
    border: 'rgba(34,211,238,0.35)',
  },
  string: {
    label: '字符串',
    color: '#fbbf24',
    bg: 'rgba(251,191,36,0.12)',
    border: 'rgba(251,191,36,0.35)',
  },
  number: {
    label: '数值',
    color: '#c084fc',
    bg: 'rgba(192,132,252,0.12)',
    border: 'rgba(192,132,252,0.35)',
  },
  boolean: {
    label: '布尔值',
    color: '#fb923c',
    bg: 'rgba(251,146,60,0.12)',
    border: 'rgba(251,146,60,0.35)',
  },
  array: {
    label: '数组',
    color: '#a3e635',
    bg: 'rgba(163,230,53,0.12)',
    border: 'rgba(163,230,53,0.35)',
  },
  any: {
    label: '任意',
    color: '#94a3b8',
    bg: 'rgba(148,163,184,0.12)',
    border: 'rgba(148,163,184,0.35)',
  },
};

/** 二进制可视化中的高亮区段，位偏移均以最低有效位 (LSB) 为 0 */
export interface HighlightRange {
  start: number;
  length: number;
  label?: string;
}

/** 随字节值一起流动的位操作元信息，供二进制可视化节点高亮使用 */
export interface BitMeta {
  highlightRanges?: HighlightRange[];
  /** 与输出字节等长（大端对齐）的高亮掩码，掩码为 1 的位会被高亮 */
  highlightMask?: Uint8Array;
  note?: string;
}

export interface BytesValue {
  kind: 'bytes';
  bytes: Uint8Array;
  meta?: BitMeta;
}

export interface StringValue {
  kind: 'string';
  text: string;
  meta?: BitMeta;
}

export interface NumberValue {
  kind: 'number';
  value: number | bigint;
}

export interface BooleanValue {
  kind: 'boolean';
  value: boolean;
}

export interface ArrayValue {
  kind: 'array';
  items: PortValue[];
}

export type PortValue = BytesValue | StringValue | NumberValue | BooleanValue | ArrayValue;

export interface PortDef {
  id: string;
  label: string;
  type: DataType;
  optional?: boolean;
  /** 可变输入端口：允许接入多条连线，引擎按顺序收集为数组传入 */
  variadic?: boolean;
  description?: string;
}

/** 跨类型连线自动转换配置（例如 number -> bytes 时的宽度、字节序与符号） */
export interface CoercionConfig {
  width?: 1 | 2 | 4 | 8;
  endian?: 'big' | 'little';
  signed?: boolean;
}

export type ParamValue = string | number | boolean;
export type Params = Record<string, ParamValue>;

export interface NodeData extends Record<string, unknown> {
  typeId: string;
  params: Params;
  /** 可选的自定义显示名 */
  label?: string;
}

export type FlowNode = Node<NodeData, 'forge'>;
export type FlowEdge = Edge;

export type RuntimeStatus = 'idle' | 'ok' | 'error' | 'skipped' | 'paused' | 'cancelled';

/** 节点执行过程中的实时状态（循环迭代 / 爆破进度 / 暴力破解统计） */
export interface NodeProgress {
  text?: string;
  /** 0..1 进度比例 */
  ratio?: number;
  /** 当前迭代序号（1 起） */
  iteration?: number;
  total?: number;
}

export interface NodeRuntime {
  status: RuntimeStatus;
  inputs?: Record<string, PortValue | undefined>;
  outputs?: Record<string, PortValue | undefined>;
  error?: string;
  skipReason?: string;
  durationMs?: number;
  notes?: string[];
  /** 断点暂停时暂存待发布的输出 */
  pendingOutputs?: Record<string, PortValue | undefined>;
  /** 节点结束时最后一次上报的进度 / 迭代状态 */
  progress?: NodeProgress;
  /** 被参数端口连线覆盖的参数 key 列表 */
  overriddenParams?: string[];
}

export interface LogEntry {
  nodeId: string;
  nodeTypeId: string;
  title: string;
  status: 'ok' | 'error' | 'skipped' | 'paused' | 'cancelled';
  inputs: Record<string, PortValue | undefined>;
  outputs: Record<string, PortValue | undefined>;
  error?: string;
  skipReason?: string;
  messages: string[];
  durationMs: number;
}

export interface RunSummary {
  at: number;
  durationMs: number;
  ok: number;
  error: number;
  paused: number;
  skipped: number;
  cancelled: number;
  total: number;
}

export interface ToastItem {
  id: number;
  kind: 'info' | 'success' | 'error' | 'warning';
  text: string;
}

/* ------------------------------------------------------------------ */
/* 变量与子工作流                                                       */
/* ------------------------------------------------------------------ */

export type VariableType = 'string' | 'number' | 'bytes' | 'boolean';
export type VariableScope = 'global' | 'local';

/** 工作流变量定义（初始值以文本形式存储，运行时按 type 解析） */
export interface VariableDef {
  name: string;
  type: VariableType;
  scope: VariableScope;
  value: string;
  description?: string;
}

export interface SubflowPortTarget {
  nodeId: string;
  handle: string;
}

/** 子工作流对外暴露的端口，internalNodeId + internalHandle 指向内部节点的端口；输入端口还可通过 internalTargets 一对多分发给多个内部端口 */
export interface SubflowPort {
  id: string;
  label: string;
  type: DataType;
  internalNodeId: string;
  internalHandle: string;
  /** 可选：一对多分发目标列表（存在且非空时优先于 internalNodeId/internalHandle） */
  internalTargets?: SubflowPortTarget[];
}

export interface SubflowDef {
  id: string;
  name: string;
  description?: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
  inputs: SubflowPort[];
  outputs: SubflowPort[];
  createdAt: number;
  updatedAt: number;
}

export type CategoryId = 'io' | 'bit' | 'parse' | 'encoding' | 'crypto' | 'custom' | 'crack' | 'flow' | 'subflow' | 'analysis';

export interface CategoryMeta {
  id: CategoryId;
  label: string;
  color: string;
  /** 用于节点标题栏的淡色背景 */
  soft: string;
  description: string;
}

export const CATEGORIES: CategoryMeta[] = [
  { id: 'io', label: '输入输出', color: '#38bdf8', soft: 'rgba(56,189,248,0.14)', description: '数据输入、结果输出与二进制可视化' },
  { id: 'bit', label: '位操作', color: '#2dd4bf', soft: 'rgba(45,212,191,0.14)', description: '任意长度字节数组的移位、掩码、位域与提取' },
  { id: 'parse', label: '数据解析', color: '#a78bfa', soft: 'rgba(167,139,250,0.14)', description: '切片、TLV、结构体映射、指针与对齐' },
  { id: 'encoding', label: '编码变换', color: '#f59e0b', soft: 'rgba(245,158,11,0.14)', description: 'Hex、Base64、字符集、进制与压缩' },
  { id: 'crypto', label: '加密哈希', color: '#fb7185', soft: 'rgba(251,113,133,0.14)', description: '哈希、HMAC、AES、RC4、XOR 与校验' },
  { id: 'custom', label: '自定义密码', color: '#f472b6', soft: 'rgba(244,114,182,0.14)', description: 'S 盒、TEA 家族与通用轮函数' },
  { id: 'crack', label: '破解分析', color: '#fb923c', soft: 'rgba(251,146,60,0.14)', description: '密钥爆破、已知明文、候选评分、重复块与多组差分' },
  { id: 'flow', label: '流程调试', color: '#c084fc', soft: 'rgba(192,132,252,0.14)', description: '条件分支、循环、变量、调试与断点' },
  { id: 'subflow', label: '子工作流', color: '#818cf8', soft: 'rgba(129,140,248,0.14)', description: '封装复用的自定义子画板节点' },
  { id: 'analysis', label: '分析可视化', color: '#34d399', soft: 'rgba(52,211,153,0.14)', description: '熵值、频率分布与差分对比' },
];

export const CATEGORY_MAP: Record<CategoryId, CategoryMeta> = Object.fromEntries(
  CATEGORIES.map((c) => [c.id, c]),
) as Record<CategoryId, CategoryMeta>;

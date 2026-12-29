import type { LucideIcon } from 'lucide-react';
import type { CategoryId, DataType, LogEntry, NodeProgress, Params, PortDef, PortValue, SubflowDef, VariableScope } from '../types';

export interface VariableAccessor {
  /** 读取变量；scope='local' 时从当前局部作用域向上查找并回退到全局变量 */
  get: (name: string, scope?: VariableScope) => PortValue | undefined;
  /** 写入变量；scope='local' 写入当前最内层局部作用域（顶层为运行级局部作用域） */
  set: (name: string, value: PortValue, scope?: VariableScope) => void;
  has: (name: string, scope?: VariableScope) => boolean;
  /** 返回某一作用域的全部变量（local 仅返回当前最内层局部帧） */
  all: (scope?: VariableScope) => Record<string, PortValue>;
}

export interface SubflowRunOptions {
  /** 注入子工作流局部作用域的变量（例如循环索引 i / index / iteration / item） */
  locals?: Record<string, PortValue>;
}

export interface SubflowRunResult {
  outputs: Record<string, PortValue | undefined>;
  logs: LogEntry[];
  ok: boolean;
  error?: string;
}

export interface RunContext {
  nodeId: string;
  params: Params;
  inputs: Record<string, PortValue | undefined>;
  /** 追加一条调试 / 说明日志 */
  log: (message: string) => void;
  /** 上报实时进度（循环迭代、密钥爆破进度等） */
  report: (progress: NodeProgress) => void;
  /** 是否已收到中断（取消）请求 */
  isCancelled: () => boolean;
  /** 若已请求中断则抛出取消异常，立即结束节点执行 */
  throwIfCancelled: () => void;
  /** 让出事件循环，使进度提示与“中断”按钮保持可响应；长耗时循环应定期调用 */
  yieldToUI: () => Promise<void>;
  /** 工作流变量访问器（全局 / 局部作用域） */
  vars: VariableAccessor;
  /** 以共享变量上下文执行一个子工作流（子画板） */
  runSubflow: (
    subflowId: string,
    inputs: Record<string, PortValue | undefined>,
    options?: SubflowRunOptions,
  ) => Promise<SubflowRunResult>;
  /** 获取子工作流定义（用于循环体端口映射等） */
  getSubflowDef: (subflowId: string) => SubflowDef | undefined;
}

export interface NodeRunResult {
  outputs?: Record<string, PortValue | undefined>;
  /** 附加说明，会写入执行日志的“消息” */
  notes?: string[];
}

export interface FieldDef {
  key: string;
  label: string;
  kind: 'text' | 'textarea' | 'number' | 'select' | 'toggle' | 'subflow';
  options?: { value: string; label: string }[];
  placeholder?: string;
  hint?: string;
  rows?: number;
  min?: number;
  max?: number;
  step?: number;
  mono?: boolean;
  /** 根据当前参数动态显示（例如 AES 仅在 CBC 模式显示 IV） */
  showIf?: (params: Params) => boolean;
}

export interface NodeDefinition {
  /** 全局唯一节点类型标识 */
  type: string;
  title: string;
  category: CategoryId;
  description: string;
  tags?: string[];
  icon: LucideIcon;
  /** 节点卡片宽度（像素），默认 288 */
  width?: number;
  inputs: PortDef[] | ((params: Params) => PortDef[]);
  outputs: PortDef[] | ((params: Params) => PortDef[]);
  fields: FieldDef[];
  defaultParams: Params;
  run: (ctx: RunContext) => NodeRunResult | Promise<NodeRunResult>;
  /** 断点节点：执行到此暂停 */
  isBreakpoint?: boolean;
  /** 读取的变量名列表（用于执行顺序的变量依赖；返回 "*" 表示读取任意变量） */
  varReads?: (params: Params) => string[];
  /** 写入的变量名列表（返回 "*" 表示可能写入任意变量，例如循环 / 子工作流） */
  varWrites?: (params: Params) => string[];
}

export function resolveInputs(def: NodeDefinition, params: Params): PortDef[] {
  return typeof def.inputs === 'function' ? def.inputs(params) : def.inputs;
}

export function resolveOutputs(def: NodeDefinition, params: Params): PortDef[] {
  return typeof def.outputs === 'function' ? def.outputs(params) : def.outputs;
}

export function findPort(ports: PortDef[], id: string | null | undefined): PortDef | undefined {
  if (!id) return undefined;
  return ports.find((p) => p.id === id);
}

/** 类型兼容规则：任意(any) 与所有类型兼容；其余要求类型一致 */
export function typesCompatible(sourceType: DataType, targetType: DataType): boolean {
  return sourceType === 'any' || targetType === 'any' || sourceType === targetType;
}

/* ------------------------- 参数读取辅助 ------------------------- */

export function fieldString(params: Params, key: string, fallback = ''): string {
  const v = params[key];
  if (v === undefined || v === null) return fallback;
  return String(v);
}

export function fieldNumber(params: Params, key: string, fallback: number): number {
  const v = params[key];
  if (v === undefined || v === null || v === '') return fallback;
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  return Number.isFinite(n) ? n : fallback;
}

export function fieldBool(params: Params, key: string, fallback = false): boolean {
  const v = params[key];
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') return v === 'true' || v === '1';
  if (typeof v === 'number') return v !== 0;
  return fallback;
}

/** 读取必须为整数的参数，非法时抛出中文错误（用于不能静默回退的位操作参数） */
export function requireInt(params: Params, key: string, label: string): number {
  const raw = params[key];
  if (raw === undefined || raw === '') {
    throw new Error(`参数“${label}”不能为空`);
  }
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    throw new Error(`参数“${label}”必须为整数（当前：${String(raw)}）`);
  }
  return n;
}

export function selectOptions(values: [string, string][]): { value: string; label: string }[] {
  return values.map(([value, label]) => ({ value, label }));
}

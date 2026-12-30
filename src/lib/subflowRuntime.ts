/** 子工作流（子画板）运行时：把 SubflowDef 转换为可注册的节点定义 */
import { Boxes } from 'lucide-react';
import type { PortDef, SubflowDef } from '../types';
import type { NodeDefinition, RunContext } from '../nodes/types';
import { registerNode, unregisterNode } from '../nodes/registry';

export const SUBFLOW_TYPE_PREFIX = 'subflow:';

export function subflowTypeId(id: string): string {
  return `${SUBFLOW_TYPE_PREFIX}${id}`;
}

export function parseSubflowTypeId(typeId: string): string | null {
  return typeId.startsWith(SUBFLOW_TYPE_PREFIX) ? typeId.slice(SUBFLOW_TYPE_PREFIX.length) : null;
}

export function subflowPorts(def: SubflowDef): { inputs: PortDef[]; outputs: PortDef[] } {
  return {
    inputs: def.inputs.map((p) => {
      const targets = p.internalTargets && p.internalTargets.length > 0
        ? p.internalTargets
        : [{ nodeId: p.internalNodeId, handle: p.internalHandle }];
      const desc = targets.length > 1
        ? `分发到 ${targets.length} 个内部端口（${targets.map((t) => `${t.nodeId}.${t.handle}`).join('、')}）`
        : `映射到内部节点 ${p.internalNodeId} 的端口 ${p.internalHandle}`;
      return {
        id: p.id,
        label: p.label || p.id,
        type: p.type,
        description: desc,
      };
    }),
    outputs: def.outputs.map((p) => ({
      id: p.id,
      label: p.label || p.id,
      type: p.type,
      description: `来自内部节点 ${p.internalNodeId} 的端口 ${p.internalHandle}`,
    })),
  };
}

export function buildSubflowNodeDef(def: SubflowDef): NodeDefinition {
  const { inputs, outputs } = subflowPorts(def);
  return {
    type: subflowTypeId(def.id),
    title: def.name || '子工作流',
    category: 'subflow',
    description: def.description?.trim() || `自定义子画板节点（${def.nodes.length} 个内部节点、${inputs.length} 个输入端口、${outputs.length} 个输出端口）。双击节点可进入内部独立编辑。`,
    tags: ['子工作流', '子画板', '自定义', 'subflow', '封装', def.name],
    icon: Boxes,
    width: 300,
    inputs,
    outputs,
    fields: [],
    defaultParams: {},
    varReads: () => [],
    varWrites: () => ['*'],
    async run(ctx: RunContext) {
      const res = await ctx.runSubflow(def.id, ctx.inputs);
      const internalMessages: string[] = [];
      for (const l of res.logs) {
        for (const m of l.messages) internalMessages.push(`[内部·${l.title}] ${m}`);
        if (l.status === 'error' && l.error) internalMessages.push(`[内部·${l.title}] 错误：${l.error}`);
        if (l.status === 'skipped' && l.skipReason) internalMessages.push(`[内部·${l.title}] 跳过：${l.skipReason}`);
      }
      if (!res.ok) {
        throw new Error(`子工作流「${def.name}」内部执行失败：${res.error ?? '未知错误'}`);
      }
      ctx.log(`子工作流「${def.name}」执行完成：内部 ${res.logs.length} 个节点，输出 ${Object.values(res.outputs).filter(Boolean).length} 个端口`);
      for (const m of internalMessages.slice(0, 16)) ctx.log(m);
      if (internalMessages.length > 16) ctx.log(`… 其余 ${internalMessages.length - 16} 条内部日志已省略`);
      return { outputs: res.outputs, notes: [`子工作流「${def.name}」`] };
    },
  };
}

const registeredIds = new Set<string>();

/** 将当前子工作流列表同步到全局节点注册表（移除已删除的子工作流节点类型） */
export function syncSubflowRegistry(defs: SubflowDef[]): void {
  const nextIds = new Set(defs.map((d) => d.id));
  for (const oldId of Array.from(registeredIds)) {
    if (!nextIds.has(oldId)) {
      unregisterNode(subflowTypeId(oldId));
      registeredIds.delete(oldId);
    }
  }
  for (const def of defs) {
    registerNode(buildSubflowNodeDef(def), true);
    registeredIds.add(def.id);
  }
}

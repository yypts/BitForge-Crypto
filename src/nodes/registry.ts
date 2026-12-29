import type { NodeDefinition } from './types';
import { ioNodes } from './io';
import { bitNodes } from './bit';
import { parseNodes } from './parse';
import { encodingNodes } from './encoding';
import { cryptoNodes } from './crypto';
import { flowNodes } from './flow';
import { analysisNodes } from './analysis';
import { customNodes } from './custom';
import { crackNodes } from './crack';
import { flowAdvancedNodes } from './flowAdvanced';
import { arrayOpsNodes } from './arrayOps';
import { loopBatchNode } from './loopBatch';

/**
 * 插件式节点注册表。
 * 新增节点只需实现 NodeDefinition 并加入下方 plugins 数组（或调用 registerNode 动态注册）。
 */
const plugins: NodeDefinition[] = [
  ...ioNodes,
  ...bitNodes,
  ...parseNodes,
  ...encodingNodes,
  ...cryptoNodes,
  ...flowNodes,
  ...flowAdvancedNodes,
  ...arrayOpsNodes,
  loopBatchNode,
  ...customNodes,
  ...crackNodes,
  ...analysisNodes,
];

const registry = new Map<string, NodeDefinition>();

export function registerNode(def: NodeDefinition, silent = false): void {
  if (registry.has(def.type) && !silent) {
    console.warn(`[BitForge] 节点类型重复注册：${def.type}，后者将覆盖前者`);
  }
  registry.set(def.type, def);
}

export function unregisterNode(typeId: string): void {
  registry.delete(typeId);
}

plugins.forEach((def) => registerNode(def));

export function getNodeDef(typeId: string): NodeDefinition | undefined {
  return registry.get(typeId);
}

export function requireNodeDef(typeId: string): NodeDefinition {
  const def = registry.get(typeId);
  if (!def) throw new Error(`未知节点类型：${typeId}`);
  return def;
}

export function getAllNodeDefs(): NodeDefinition[] {
  return Array.from(registry.values());
}

export function searchNodeDefs(query: string): NodeDefinition[] {
  const q = query.trim().toLowerCase();
  const all = getAllNodeDefs();
  if (!q) return all;
  const terms = q.split(/\s+/).filter(Boolean);
  return all.filter((def) => {
    const haystack = [def.title, def.description, def.type, ...(def.tags ?? [])].join(' ').toLowerCase();
    return terms.every((t) => haystack.includes(t));
  });
}

export * from './types';

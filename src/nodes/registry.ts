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
import { composabilityNodes } from './composability';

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
  ...composabilityNodes,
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

const SEARCH_SYNONYMS: Record<string, string[]> = {
  if: ['条件', '分支', 'condition', 'branch', 'select', '选择'],
  合并: ['merge', 'concat', '拼接', 'join', '分支合并', '字节拼接'],
  merge: ['合并', '分支合并', 'select', 'concat'],
  截取: ['slice', '切片', 'sub', 'offset', '范围', '提取', 'extract'],
  slice: ['截取', '切片', '偏移', '固定长度'],
  文件: ['file', 'binary', '二进制', '上传', '导入'],
  file: ['文件', '二进制'],
  转换: ['convert', 'pack', 'unpack', '打包', '解包', '类型'],
  pack: ['打包', '转换', 'convert', '字节', '数值'],
  unpack: ['解包', '转换', 'convert', '字节', '数值'],
  json: ['结构体', 'struct', '字段', '转换', 'convert'],
  数组: ['array', 'list', '构造', '拆分', '合并'],
  逻辑: ['logic', 'and', 'or', 'not', '布尔', 'boolean'],
};

export function searchNodeDefs(query: string): NodeDefinition[] {
  const q = query.trim().toLowerCase();
  const all = getAllNodeDefs();
  if (!q) return all;
  const terms = q.split(/\s+/).filter(Boolean);
  const scored: Array<{ def: NodeDefinition; score: number }> = [];
  for (const def of all) {
    const title = def.title.toLowerCase();
    const type = def.type.toLowerCase();
    const tags = (def.tags ?? []).map((t) => t.toLowerCase());
    const desc = def.description.toLowerCase();
    let totalScore = 0;
    let matchedAll = true;
    for (const term of terms) {
      const alts = [term, ...(SEARCH_SYNONYMS[term] ?? [])];
      let best = 0;
      for (const a of alts) {
        const weight = a === term ? 1 : 0.7;
        if (title === a || type === a) best = Math.max(best, 100 * weight);
        else if (title.startsWith(a) || type.startsWith(a)) best = Math.max(best, 80 * weight);
        else if (title.includes(a)) best = Math.max(best, 60 * weight);
        else if (tags.some((t) => t === a)) best = Math.max(best, 55 * weight);
        else if (tags.some((t) => t.includes(a))) best = Math.max(best, 40 * weight);
        else if (type.includes(a)) best = Math.max(best, 35 * weight);
        else if (desc.includes(a)) best = Math.max(best, 15 * weight);
      }
      if (best === 0) {
        matchedAll = false;
        break;
      }
      totalScore += best;
    }
    if (matchedAll) scored.push({ def, score: totalScore });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map((s) => s.def);
}

export * from './types';

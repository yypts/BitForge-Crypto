import { CATEGORIES, type DataType } from '../types';
import { getAllNodeDefs } from '../nodes/registry';
import { resolveInputs, resolveOutputs, typesCompatible, type NodeDefinition } from '../nodes/types';

export type QuickAddDirection = 'downstream' | 'upstream';

/** 候选节点与锚点端口的匹配质量：精确同类型 > 具体类型 > 任意类型 */
export type QuickAddMatch = 'exact' | 'specific' | 'any';

export interface QuickAddCandidate {
  def: NodeDefinition;
  /** 新节点上用于连接的端口 id */
  portId: string;
  portLabel: string;
  portType: DataType;
  portOptional: boolean;
  match: QuickAddMatch;
  /** 若通过切换节点模式（如编解码方向）才匹配，附带需要设置的初始参数 */
  initialParams?: Record<string, string | number | boolean>;
}

/** 画布上报给弹出框的快速添加请求 */
export interface QuickAddRequest {
  direction: QuickAddDirection;
  anchorNodeId: string;
  anchorHandleId: string;
  anchorType: DataType;
  anchorLabel: string;
  anchorTitle: string;
  /** 释放点屏幕坐标（用于弹出框定位） */
  clientX: number;
  clientY: number;
  /** 释放点画布坐标（用于摆放新节点） */
  flowX: number;
  flowY: number;
}

const CATEGORY_ORDER = new Map<string, number>(CATEGORIES.map((c, i) => [c.id, i]));
const MATCH_RANK: Record<QuickAddMatch, number> = { exact: 0, specific: 1, any: 2 };

/**
 * 根据拖线方向与锚点端口类型，生成可连接的节点类型候选。
 * 每个节点类型只保留一个最合适的端口：
 *   同类型精确匹配优先，其次为非 any 的具体端口，最后才是 any 端口；
 *   同一质量下必填端口优先于可选端口。
 */
export function buildQuickAddCandidates(direction: QuickAddDirection, anchorType: DataType): QuickAddCandidate[] {
  const picked: { candidate: QuickAddCandidate; quality: number }[] = [];
  for (const def of getAllNodeDefs()) {
    // 尝试默认参数；若节点有函数型动态端口且包含 select 模式字段（如编解码器的 mode），也尝试切换模式后的端口
    const variants: Array<{ params: Record<string, string | number | boolean>; initialParams?: Record<string, string | number | boolean>; penalty: number }> = [
      { params: { ...def.defaultParams }, penalty: 0 },
    ];
    const hasDynamic = typeof def.inputs === 'function' || typeof def.outputs === 'function';
    if (hasDynamic) {
      const modeField = def.fields.find((f) => f.kind === 'select' && (f.key === 'mode' || f.key === 'direction') && f.options && f.options.length > 1);
      if (modeField && modeField.options) {
        for (const opt of modeField.options) {
          if (opt.value === def.defaultParams[modeField.key]) continue;
          variants.push({
            params: { ...def.defaultParams, [modeField.key]: opt.value },
            initialParams: { [modeField.key]: opt.value },
            penalty: 5,
          });
        }
      }
    }

    let best: { candidate: QuickAddCandidate; quality: number } | null = null;
    for (const v of variants) {
      const ports = direction === 'downstream' ? resolveInputs(def, v.params) : resolveOutputs(def, v.params);
      for (let idx = 0; idx < ports.length; idx += 1) {
        const p = ports[idx];
        const compatible = direction === 'downstream' ? typesCompatible(anchorType, p.type) : typesCompatible(p.type, anchorType);
        if (!compatible) continue;
        const match: QuickAddMatch = anchorType !== 'any' && p.type === anchorType ? 'exact' : p.type !== 'any' ? 'specific' : 'any';
        const quality = MATCH_RANK[match] * 100 + (p.optional ? 10 : 0) + v.penalty + idx;
        if (!best || quality < best.quality) {
          best = {
            candidate: {
              def,
              portId: p.id,
              portLabel: p.label,
              portType: p.type,
              portOptional: Boolean(p.optional),
              match,
              ...(v.initialParams ? { initialParams: v.initialParams } : {}),
            },
            quality,
          };
        }
      }
    }
    if (best) picked.push(best);
  }
  picked.sort((a, b) => {
    const ma = MATCH_RANK[a.candidate.match];
    const mb = MATCH_RANK[b.candidate.match];
    if (ma !== mb) return ma - mb;
    const ca = CATEGORY_ORDER.get(a.candidate.def.category) ?? 99;
    const cb = CATEGORY_ORDER.get(b.candidate.def.category) ?? 99;
    if (ca !== cb) return ca - cb;
    const oa = a.candidate.portOptional ? 1 : 0;
    const ob = b.candidate.portOptional ? 1 : 0;
    if (oa !== ob) return oa - ob;
    return a.candidate.def.title.localeCompare(b.candidate.def.title, 'zh-CN');
  });
  return picked.map((p) => p.candidate);
}

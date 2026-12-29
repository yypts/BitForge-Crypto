import { useMemo, useState, type DragEvent } from 'react';
import { useReactFlow } from '@xyflow/react';
import { ChevronDown, Layers, MousePointerClick, Plus, Search, X } from 'lucide-react';
import { CATEGORIES, CATEGORY_MAP, type CategoryId } from '@/types';
import { getAllNodeDefs, getNodeDef, searchNodeDefs } from '@/nodes/registry';
import type { NodeDefinition } from '@/nodes/types';
import { useAppStore } from '@/store';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/cn';

export const DND_NODE_MIME = 'application/bitforge-node';

let addCount = 0;

export function Sidebar() {
  const [query, setQuery] = useState('');
  const [activeCat, setActiveCat] = useState<'all' | CategoryId>('all');
  const [collapsed, setCollapsed] = useState<Set<CategoryId>>(new Set());
  const addNode = useAppStore((s) => s.addNode);
  const subflowRevision = useAppStore((s) => s.subflowRevision);
  const { screenToFlowPosition } = useReactFlow();
  // subflowRevision 变化时重新读取注册表（动态注册 / 更新了子工作流节点）
  const allDefs = useMemo(() => getAllNodeDefs(), [subflowRevision]);
  const hasSubflowDefs = allDefs.some((d) => d.category === 'subflow');
  const total = allDefs.length;

  const filtered = useMemo(() => {
    const base = searchNodeDefs(query);
    return activeCat === 'all' ? base : base.filter((d) => d.category === activeCat);
  }, [query, activeCat, subflowRevision]);

  const grouped = useMemo(() => {
    const map = new Map<CategoryId, NodeDefinition[]>();
    for (const c of CATEGORIES) map.set(c.id, []);
    for (const d of filtered) map.get(d.category)?.push(d);
    return CATEGORIES.map((c) => ({ category: c, defs: map.get(c.id) ?? [] })).filter((g) => g.defs.length > 0);
  }, [filtered]);

  const toggleCollapse = (id: CategoryId) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleDragStart = (e: DragEvent<HTMLDivElement>, typeId: string) => {
    e.dataTransfer.setData(DND_NODE_MIME, typeId);
    e.dataTransfer.setData('text/plain', typeId);
    e.dataTransfer.effectAllowed = 'copy';
  };

  const handleAdd = (typeId: string) => {
    const el = document.getElementById('canvas-root');
    const rect = el?.getBoundingClientRect();
    const def = getNodeDef(typeId);
    if (!rect) return;
    addCount += 1;
    const dx = ((addCount % 5) - 2) * 28;
    const dy = ((addCount % 4) - 1.5) * 26;
    const pos = screenToFlowPosition({
      x: rect.left + rect.width / 2 + dx,
      y: rect.top + rect.height / 2 + dy,
    });
    const width = def?.width ?? 288;
    addNode(typeId, { x: pos.x - Math.min(width, 360) / 2, y: pos.y - 72 });
  };

  return (
    <aside className="flex h-full w-[264px] shrink-0 flex-col border-r border-white/[0.07] bg-[#080e1b]/85 xl:w-[288px]">
      {/* 标题与搜索 */}
      <div className="px-3 pb-2 pt-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-md bg-cyan-400/10 text-cyan-300">
              <Layers className="h-3.5 w-3.5" />
            </span>
            <span className="text-[13px] font-semibold tracking-wide text-slate-100">节点库</span>
            <span className="mono rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] leading-none text-slate-400">{total}</span>
          </div>
          <span className="text-[10px] text-slate-500">拖拽到画布</span>
        </div>
        <div className="relative mt-2.5">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索节点：位提取 / AES / TLV …"
            className="h-9 rounded-lg bg-slate-950/60 pl-8 pr-7 text-xs"
            aria-label="搜索节点"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-500 hover:bg-white/10 hover:text-slate-200"
              title="清除搜索"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <div className="mt-2 flex flex-wrap gap-1">
          <button
            type="button"
            onClick={() => setActiveCat('all')}
            className={cn(
              'rounded-md border px-1.5 py-1 text-[10px] leading-none transition-colors',
              activeCat === 'all'
                ? 'border-cyan-400/40 bg-cyan-400/15 text-cyan-200'
                : 'border-white/[0.06] bg-white/[0.02] text-slate-400 hover:bg-white/[0.06] hover:text-slate-200',
            )}
          >
            全部
          </button>
          {CATEGORIES.filter((c) => c.id !== 'subflow' || hasSubflowDefs).map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setActiveCat(activeCat === c.id ? 'all' : c.id)}
              className={cn(
                'inline-flex items-center gap-1 rounded-md border px-1.5 py-1 text-[10px] leading-none transition-colors',
                activeCat === c.id
                  ? 'border-white/20 bg-white/[0.09] text-white'
                  : 'border-white/[0.06] bg-white/[0.02] text-slate-400 hover:bg-white/[0.06] hover:text-slate-200',
              )}
            >
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: c.color }} />
              {c.label}
            </button>
          ))}
        </div>
      </div>

      {/* 节点列表 */}
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
        {grouped.length === 0 && (
          <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
            <Search className="h-6 w-6 text-slate-600" />
            <div className="text-xs text-slate-400">没有找到匹配 “{query}” 的节点</div>
            <div className="text-[10px] leading-relaxed text-slate-600">试试搜索节点名称、功能描述或英文标签，例如 shift、tlv、rc4、gzip</div>
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setActiveCat('all');
              }}
              className="mt-1 rounded-md border border-white/10 px-2 py-1 text-[11px] text-slate-300 hover:bg-white/[0.06]"
            >
              清除筛选条件
            </button>
          </div>
        )}
        {grouped.map(({ category, defs }) => {
          const isCollapsed = !query && collapsed.has(category.id);
          return (
            <div key={category.id} className="mb-1">
              <button
                type="button"
                onClick={() => toggleCollapse(category.id)}
                className="sticky top-0 z-10 flex w-full items-center gap-1.5 rounded-md bg-[#080e1b]/95 px-2 py-1.5 text-left backdrop-blur hover:bg-[#0d1526]/95"
                title={`${category.description}（点击折叠 / 展开）`}
              >
                <ChevronDown className={cn('h-3 w-3 text-slate-500 transition-transform', isCollapsed && '-rotate-90')} />
                <span className="h-2 w-2 rounded-full" style={{ background: category.color, boxShadow: `0 0 8px ${category.color}66` }} />
                <span className="shrink-0 whitespace-nowrap text-[11px] font-semibold tracking-wide" style={{ color: category.color }}>
                  {category.label}
                </span>
                <span className="mono shrink-0 text-[10px] text-slate-600">{defs.length}</span>
                {activeCat === 'all' && !query && (
                  <span className="ml-auto hidden min-w-0 truncate pl-2 text-[9px] text-slate-600 2xl:inline">{category.description}</span>
                )}
              </button>
              {!isCollapsed && (
                <div className="space-y-0.5 pb-1">
                  {defs.map((def) => {
                    const Icon = def.icon;
                    const cat = CATEGORY_MAP[def.category];
                    return (
                      <div
                        key={def.type}
                        draggable
                        onDragStart={(e) => handleDragStart(e, def.type)}
                        onDoubleClick={() => handleAdd(def.type)}
                        className="group flex cursor-grab items-start gap-2 rounded-lg border border-transparent px-2 py-1.5 transition-colors hover:border-white/[0.07] hover:bg-white/[0.045] active:cursor-grabbing"
                        title={`${def.title}\n${def.description}\n\n拖拽到画布，或双击 / 点击 + 添加`}
                        data-testid={`palette-${def.type}`}
                      >
                        <div
                          className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md"
                          style={{ backgroundColor: cat.soft, color: cat.color }}
                        >
                          <Icon className="h-3.5 w-3.5" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-medium leading-tight text-slate-200 group-hover:text-white">{def.title}</div>
                          <div className="mt-0.5 line-clamp-1 text-[10px] leading-snug text-slate-500 group-hover:text-slate-400">{def.description}</div>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleAdd(def.type);
                          }}
                          className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded border border-white/10 bg-white/[0.03] text-slate-400 opacity-50 transition hover:border-cyan-400/40 hover:bg-cyan-400/15 hover:text-cyan-200 group-hover:opacity-100"
                          title="添加到画布中心"
                          aria-label={`添加 ${def.title}`}
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* 底部提示 */}
      <div className="space-y-1 border-t border-white/[0.06] px-3 py-2.5 text-[10px] leading-relaxed text-slate-500">
        <div className="flex items-center gap-1.5 text-slate-400">
          <MousePointerClick className="h-3.5 w-3.5 text-cyan-400/80" />
          点击 + 添加到画布中心，或直接拖入画布
        </div>
        <div>Shift + 拖拽可框选多个节点 · 支持 Ctrl+C / V 复制粘贴</div>
      </div>
    </aside>
  );
}

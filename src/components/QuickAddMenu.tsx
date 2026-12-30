import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { CornerDownRight, CornerUpLeft, Search, X } from 'lucide-react';
import { CATEGORY_MAP, TYPE_META } from '@/types';
import { buildQuickAddCandidates, type QuickAddCandidate, type QuickAddRequest } from '@/lib/quickAdd';
import { useAppStore } from '@/store';
import { cn } from '@/lib/cn';

const MENU_WIDTH = 368;
const MENU_MAX_HEIGHT = 460;

export function QuickAddMenu({ request, onClose }: { request: QuickAddRequest; onClose: () => void }) {
  const quickAddNode = useAppStore((s) => s.quickAddNode);
  const subflowRevision = useAppStore((s) => s.subflowRevision);
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const downstream = request.direction === 'downstream';
  const title = downstream ? '选择要接在后面的节点' : '选择要接在前面的节点';

  const candidates = useMemo(
    () => buildQuickAddCandidates(request.direction, request.anchorType),
    [request.direction, request.anchorType, subflowRevision],
  );

  const filtered = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return candidates;
    return candidates.filter((c) => {
      const haystack = [c.def.title, c.def.description, c.def.type, c.portLabel, ...(c.def.tags ?? [])].join(' ').toLowerCase();
      return terms.every((t) => haystack.includes(t));
    });
  }, [candidates, query]);

  useEffect(() => {
    setHighlight(0);
  }, [query, candidates]);

  useEffect(() => {
    const t = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(t);
  }, []);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${highlight}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [highlight]);

  const pick = (candidate: QuickAddCandidate | undefined) => {
    if (!candidate) return;
    const ok = quickAddNode(candidate.def.type, {
      direction: request.direction,
      anchorNodeId: request.anchorNodeId,
      anchorHandleId: request.anchorHandleId,
      anchorType: request.anchorType,
      newHandleId: candidate.portId,
      flowX: request.flowX,
      flowY: request.flowY,
      initialParams: candidate.initialParams,
    });
    if (ok) onClose();
  };

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlight((h) => (filtered.length ? (h + 1) % filtered.length : 0));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlight((h) => (filtered.length ? (h - 1 + filtered.length) % filtered.length : 0));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      pick(filtered[highlight] ?? filtered[0]);
    }
  };

  const meta = TYPE_META[request.anchorType];
  const viewportW = typeof window === 'undefined' ? 1280 : window.innerWidth;
  const viewportH = typeof window === 'undefined' ? 800 : window.innerHeight;
  const left = Math.max(12, Math.min(request.clientX - 12, viewportW - MENU_WIDTH - 12));
  const estHeight = Math.min(MENU_MAX_HEIGHT, 156 + Math.max(1, Math.min(filtered.length, 7)) * 50);
  const top = Math.max(12, Math.min(request.clientY + 14, viewportH - estHeight - 12));

  return createPortal(
    <div
      className="fixed inset-0 z-[55]"
      data-testid="quick-add-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-label={title}
        data-testid="quick-add-menu"
        className="animate-fade-in fixed flex flex-col overflow-hidden rounded-xl border border-cyan-400/25 bg-[#080e1b]/98 shadow-2xl backdrop-blur-xl"
        style={{
          left,
          top,
          width: MENU_WIDTH,
          maxHeight: `min(${MENU_MAX_HEIGHT}px, calc(100vh - 24px))`,
          boxShadow: '0 0 44px -14px rgba(34,211,238,0.45), 0 24px 60px -20px rgba(0,0,0,0.85)',
        }}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        {/* 标题 */}
        <div className="flex items-start justify-between gap-2 border-b border-white/[0.06] px-3 pb-2.5 pt-2.5">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
              {downstream ? (
                <CornerDownRight className="h-3.5 w-3.5 shrink-0 text-cyan-300" />
              ) : (
                <CornerUpLeft className="h-3.5 w-3.5 shrink-0 text-cyan-300" />
              )}
              {title}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-1 gap-y-1 text-[10px] leading-none text-slate-500">
              <span className="max-w-[160px] truncate text-slate-300" title={request.anchorTitle}>
                {request.anchorTitle}
              </span>
              <span>·</span>
              <span>{downstream ? '输出' : '输入'}端口「{request.anchorLabel}」</span>
              <span
                className="inline-flex items-center gap-1 rounded px-1 py-0.5"
                style={{ background: meta.bg, color: meta.color }}
              >
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: meta.color }} />
                {meta.label}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            title="关闭（Esc）"
            aria-label="关闭快速添加"
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-slate-500 transition hover:bg-white/10 hover:text-slate-200"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* 搜索 */}
        <div className="relative px-3 py-2">
          <Search className="pointer-events-none absolute left-5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`搜索可连接的节点（共 ${candidates.length} 个）…`}
            aria-label="搜索可连接的节点"
            data-testid="quick-add-search"
            className="h-8 w-full rounded-lg border border-white/[0.08] bg-slate-950/70 pl-8 pr-7 text-xs text-slate-100 outline-none transition-colors placeholder:text-slate-600 focus:border-cyan-400/40"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              className="absolute right-4 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-500 hover:bg-white/10 hover:text-slate-200"
              title="清除搜索"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {/* 候选列表 */}
        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2" role="listbox" aria-label="可连接的节点">
          {filtered.length === 0 && (
            <div className="px-4 py-7 text-center">
              <div className="text-xs text-slate-400">
                {query ? `没有找到匹配 “${query}” 的可连接节点` : '没有类型兼容的可连接节点'}
              </div>
              <div className="mt-1.5 text-[10px] leading-relaxed text-slate-600">
                {downstream
                  ? '候选节点必须拥有能接收此类型数据的输入端口；可尝试从其他输出端口拖线。'
                  : '候选节点必须拥有能提供此类型数据的输出端口；可尝试从其他输入端口拖线。'}
              </div>
            </div>
          )}
          {filtered.map((c, idx) => {
            const Icon = c.def.icon;
            const cat = CATEGORY_MAP[c.def.category];
            const pm = TYPE_META[c.portType];
            const isHi = idx === highlight;
            return (
              <button
                key={c.def.type}
                type="button"
                role="option"
                aria-selected={isHi}
                data-idx={idx}
                data-testid={`quick-add-${c.def.type}`}
                onMouseEnter={() => setHighlight(idx)}
                onClick={() => pick(c)}
                className={cn(
                  'flex w-full items-start gap-2 rounded-lg border px-2 py-1.5 text-left transition-colors',
                  isHi ? 'border-cyan-400/30 bg-cyan-400/[0.09]' : 'border-transparent hover:bg-white/[0.045]',
                )}
              >
                <div
                  className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md"
                  style={{ backgroundColor: cat.soft, color: cat.color }}
                >
                  <Icon className="h-3.5 w-3.5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-xs font-medium leading-tight text-slate-100">{c.def.title}</span>
                    <span
                      className="shrink-0 rounded px-1 py-px text-[9px] leading-none"
                      style={{ backgroundColor: cat.soft, color: cat.color }}
                    >
                      {cat.label}
                    </span>
                    {c.match === 'exact' && (
                      <span className="shrink-0 rounded bg-cyan-400/10 px-1 py-px text-[9px] leading-none text-cyan-300">
                        精确匹配
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 line-clamp-1 text-[10px] leading-snug text-slate-500">{c.def.description}</div>
                </div>
                <div className="mt-0.5 flex shrink-0 flex-col items-end gap-1">
                  <span
                    className="inline-flex max-w-[150px] items-center gap-1 rounded-full border px-1.5 py-0.5 text-[9px] leading-none"
                    style={{ borderColor: pm.border, backgroundColor: pm.bg, color: pm.color }}
                    title={`${downstream ? '新节点输入端口' : '新节点输出端口'}：${c.portLabel}（${pm.label}）`}
                  >
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: pm.color }} />
                    <span className="truncate">
                      {downstream ? '输入' : '输出'}
                      {c.portLabel && c.portLabel !== (downstream ? '输入' : '输出') ? ` · ${c.portLabel}` : ''}
                    </span>
                  </span>
                  {c.portOptional && <span className="text-[9px] leading-none text-slate-600">可选端口</span>}
                </div>
              </button>
            );
          })}
        </div>

        {/* 底部提示 */}
        <div className="flex items-center justify-between gap-2 border-t border-white/[0.06] px-3 py-1.5 text-[10px] text-slate-500">
          <span>
            {filtered.length} / {candidates.length} 个候选节点
          </span>
          <span className="flex items-center gap-1.5">
            <kbd className="rounded border border-white/10 bg-white/[0.04] px-1 py-px text-[9px] text-slate-400">↑↓</kbd>
            选择
            <kbd className="rounded border border-white/10 bg-white/[0.04] px-1 py-px text-[9px] text-slate-400">Enter</kbd>
            添加
            <kbd className="rounded border border-white/10 bg-white/[0.04] px-1 py-px text-[9px] text-slate-400">Esc</kbd>
            取消
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}

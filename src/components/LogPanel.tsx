import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Crosshair,
  Loader2,
  PauseCircle,
  Play,
  SkipForward,
  Square,
  Terminal,
  Timer,
} from 'lucide-react';
import type { LogEntry, PortDef, PortValue } from '@/types';
import { TYPE_META } from '@/types';
import { getNodeDef } from '@/nodes/registry';
import { resolveInputs, resolveOutputs } from '@/nodes/types';
import { mergedParams } from '@/lib/engine';
import { summaryStatusText, useAppStore } from '@/store';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { formatValueDetailed } from '@/lib/values';

function logKey(entry: LogEntry, idx: number): string {
  return `${entry.nodeId}@${idx}@${entry.status}`;
}

function StatusIcon({ status }: { status: LogEntry['status'] }) {
  if (status === 'ok') return <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />;
  if (status === 'error') return <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-rose-400" />;
  if (status === 'paused') return <PauseCircle className="h-3.5 w-3.5 shrink-0 text-amber-300" />;
  if (status === 'cancelled') return <Square className="h-3.5 w-3.5 shrink-0 fill-current text-rose-300" />;
  return <SkipForward className="h-3.5 w-3.5 shrink-0 text-slate-500" />;
}

function mergePorts(ports: PortDef[], values: Record<string, PortValue | undefined>): PortDef[] {
  const extra = Object.keys(values)
    .filter((k) => values[k] !== undefined && !ports.some((p) => p.id === k))
    .map((k) => ({ id: k, label: k, type: 'any' as const }));
  return [...ports, ...extra];
}

function LogValueSection({
  title,
  ports,
  values,
  emptyText,
}: {
  title: string;
  ports: PortDef[];
  values: Record<string, PortValue | undefined>;
  emptyText: string;
}) {
  const list = mergePorts(ports, values).filter((p) => values[p.id] !== undefined);
  return (
    <div>
      <div className="mb-1 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
        {title}
        <span className="mono font-normal text-slate-600">{list.length}</span>
      </div>
      {list.length === 0 ? (
        <div className="rounded border border-dashed border-white/[0.06] px-2 py-1.5 text-[10px] text-slate-600">{emptyText}</div>
      ) : (
        <div className="space-y-1.5">
          {list.map((p) => {
            const v = values[p.id]!;
            const km = TYPE_META[v.kind];
            return (
              <div key={p.id} className="overflow-hidden rounded-md border border-white/[0.06] bg-black/20">
                <div className="flex items-center justify-between gap-2 border-b border-white/[0.04] px-2 py-1">
                  <span className="truncate text-[10px] text-slate-400">{p.label}</span>
                  <span className="shrink-0 rounded px-1 py-0.5 text-[9px] leading-none" style={{ color: km.color, backgroundColor: km.bg }}>
                    {km.label}
                  </span>
                </div>
                <pre className="mono max-h-28 select-all overflow-auto whitespace-pre-wrap break-all px-2 py-1.5 text-[10px] leading-relaxed text-slate-300">
                  {formatValueDetailed(v, 640)}
                </pre>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function LogRow({
  entry,
  index,
  open,
  onToggle,
}: {
  entry: LogEntry;
  index: number;
  open: boolean;
  onToggle: () => void;
}) {
  const nodes = useAppStore((s) => s.nodes);
  const focusNode = useAppStore((s) => s.focusNode);
  const resumeBreakpoint = useAppStore((s) => s.resumeBreakpoint);
  const node = nodes.find((n) => n.id === entry.nodeId);
  const def = getNodeDef(entry.nodeTypeId);
  const params = useMemo(() => (def ? mergedParams(def, node?.data.params) : {}), [def, node]);
  const inputPorts = useMemo(() => (def ? resolveInputs(def, params) : []), [def, params]);
  const outputPorts = useMemo(() => (def ? resolveOutputs(def, params) : []), [def, params]);

  const durationText = entry.durationMs > 0 ? `${entry.durationMs < 1 ? '<1' : entry.durationMs.toFixed(1)} ms` : '—';

  return (
    <div className={cn('border-b border-white/[0.05] transition-colors', open ? 'bg-white/[0.025]' : 'hover:bg-white/[0.02]')} data-testid="log-row" data-status={entry.status}>
      <button type="button" onClick={onToggle} className="flex w-full items-start gap-2 px-3 py-2 text-left">
        <span className="mono mt-[1px] w-4 shrink-0 text-right text-[10px] leading-[16px] text-slate-600">{index + 1}</span>
        <span className="mt-[1px]"><StatusIcon status={entry.status} /></span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-[11.5px] font-medium leading-[16px] text-slate-200">{entry.title}</span>
            {entry.status === 'paused' && <span className="shrink-0 rounded bg-amber-400/15 px-1 py-0.5 text-[9px] leading-none text-amber-300">已暂停</span>}
            {entry.status === 'cancelled' && <span className="shrink-0 rounded bg-rose-500/15 px-1 py-0.5 text-[9px] leading-none text-rose-300">已中断</span>}
            {entry.status === 'skipped' && <span className="shrink-0 rounded bg-white/[0.06] px-1 py-0.5 text-[9px] leading-none text-slate-500">已跳过</span>}
            <span className="mono ml-auto shrink-0 text-[10px] leading-[16px] text-slate-600">{durationText}</span>
            <ChevronRight className={cn('h-3.5 w-3.5 shrink-0 text-slate-600 transition-transform', open && 'rotate-90')} />
          </div>
          {!open && (entry.status === 'error' || entry.status === 'cancelled') && (
            <div className="mt-0.5 line-clamp-1 text-[10px] leading-snug text-rose-300/85">{entry.error ?? '执行已被用户中断'}</div>
          )}
          {!open && entry.status === 'skipped' && (
            <div className="mt-0.5 line-clamp-1 text-[10px] leading-snug text-slate-500">{entry.skipReason}</div>
          )}
          {!open && entry.status === 'ok' && (
            <div className="mono mt-0.5 line-clamp-1 text-[10px] leading-snug text-slate-500">
              {Object.values(entry.outputs)
                .filter((v): v is PortValue => Boolean(v))
                .slice(0, 1)
                .map((v) => formatValueDetailed(v, 78).replace(/\n.*/s, ''))
                .join('') || entry.messages[0] || '执行成功'}
            </div>
          )}
        </div>
      </button>

      {open && (
        <div className="animate-fade-in space-y-2.5 px-3 pb-3 pl-[38px]">
          {(entry.error || entry.status === 'cancelled') && (
            <div className={cn('flex items-start gap-1.5 rounded-md border px-2 py-1.5 text-[10.5px] leading-relaxed', entry.status === 'cancelled' ? 'border-rose-400/30 bg-rose-500/10 text-rose-100/90' : 'border-rose-500/30 bg-rose-500/10 text-rose-200')}>
              {entry.status === 'cancelled' ? <Square className="mt-0.5 h-3 w-3 shrink-0 fill-current text-rose-300" /> : <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-rose-400" />}
              <span className="break-words">{entry.error ?? '执行已被用户中断'}</span>
            </div>
          )}
          {entry.skipReason && (
            <div className="rounded-md border border-white/[0.07] bg-white/[0.025] px-2 py-1.5 text-[10.5px] leading-relaxed text-slate-400">
              {entry.skipReason}
            </div>
          )}
          {entry.status === 'paused' && (
            <div className="space-y-1.5 rounded-md border border-amber-400/30 bg-amber-400/[0.08] px-2 py-2 text-[10.5px] leading-relaxed text-amber-100/80">
              <div className="font-medium text-amber-200">断点已暂停，下游节点被阻断。当前数据见下方“输入 / 输出”。</div>
              <Button
                size="xs"
                variant="default"
                onClick={(e) => {
                  e.stopPropagation();
                  resumeBreakpoint(entry.nodeId);
                }}
              >
                <Play className="h-3 w-3" /> 继续执行
              </Button>
            </div>
          )}
          {entry.messages.length > 0 && (
            <div className="space-y-1">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">消息</div>
              <div className="space-y-1 rounded-md border border-white/[0.05] bg-black/15 px-2 py-1.5">
                {entry.messages.map((m, i) => (
                  <div key={i} className="mono whitespace-pre-wrap break-all text-[10px] leading-relaxed text-slate-400">
                    <span className="mr-1 select-none text-slate-600">›</span>
                    {m}
                  </div>
                ))}
              </div>
            </div>
          )}
          <LogValueSection title="输入" ports={inputPorts} values={entry.inputs} emptyText="无输入数据" />
          <LogValueSection title="输出" ports={outputPorts} values={entry.outputs} emptyText="无输出数据" />
          <div className="flex items-center justify-between gap-2 pt-0.5">
            <span className="mono truncate text-[9.5px] text-slate-600">节点 ID：{entry.nodeId}</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                focusNode(entry.nodeId);
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-white/10 bg-white/[0.03] px-1.5 py-1 text-[10px] text-slate-300 transition hover:bg-white/[0.08] hover:text-white"
              title="在画布中选中并定位到该节点"
            >
              <Crosshair className="h-3 w-3" /> 定位节点
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function LogPanel() {
  const logs = useAppStore((s) => s.logs);
  const summary = useAppStore((s) => s.summary);
  const running = useAppStore((s) => s.running);
  const needsRun = useAppStore((s) => s.needsRun);
  const autoRun = useAppStore((s) => s.autoRun);
  const runProgress = useAppStore((s) => s.runProgress);
  const cancelRun = useAppStore((s) => s.cancelRun);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  // 新一轮运行后：自动展开错误与暂停项，其余折叠
  useEffect(() => {
    const keys = new Set<string>();
    logs.forEach((l, i) => {
      if (l.status === 'error' || l.status === 'paused' || l.status === 'cancelled') keys.add(logKey(l, i));
    });
    setExpanded(keys);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [summary?.at]);

  const toggle = (key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const statusText = summaryStatusText(summary, needsRun, running);
  const timeText = summary ? new Date(summary.at).toLocaleTimeString('zh-CN', { hour12: false }) : '';
  const durationText = summary ? (summary.durationMs < 1 ? '<1 ms' : `${summary.durationMs.toFixed(1)} ms`) : '';

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#070d19]/60">
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-white/[0.06] px-3.5">
        <div className="flex items-center gap-2">
          <Terminal className="h-3.5 w-3.5 text-emerald-300" />
          <span className="text-xs font-semibold tracking-wide text-slate-200">执行日志</span>
          <span className="mono rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] leading-none text-slate-400">{logs.length}</span>
        </div>
        <div className="flex items-center gap-1.5 text-[10px]">
          {running ? (
            <span className="inline-flex items-center gap-1 text-cyan-300">
              <Loader2 className="h-3 w-3 animate-spin" /> 正在执行…
            </span>
          ) : needsRun && !autoRun ? (
            <span className="inline-flex items-center gap-1 rounded bg-amber-400/15 px-1.5 py-0.5 text-amber-300">
              <span className="h-1.5 w-1.5 animate-pulse-dot rounded-full bg-amber-300" /> 结果待更新（手动模式）
            </span>
          ) : needsRun && autoRun ? (
            <span className="text-slate-500">等待自动运行…</span>
          ) : summary ? (
            <span className="mono text-slate-500">{timeText}</span>
          ) : null}
        </div>
      </div>

      {running && (
        <div className="shrink-0 space-y-1.5 border-b border-cyan-400/20 bg-cyan-400/[0.06] px-3.5 py-2" data-testid="log-live-progress">
          <div className="flex items-center justify-between gap-2 text-[10px] text-cyan-100">
            <span className="min-w-0 flex-1 truncate">
              {runProgress?.text ?? '正在执行工作流…'}
            </span>
            {runProgress?.ratio !== undefined && <span className="mono shrink-0 text-cyan-200">{Math.round(Math.max(0, Math.min(1, runProgress.ratio)) * 100)}%</span>}
            <Button size="xs" variant="danger" onClick={() => cancelRun()} title="中断当前执行（保留已产生的部分结果）">
              <Square className="h-2.5 w-2.5 fill-current" /> 中断
            </Button>
          </div>
          {runProgress?.ratio !== undefined && (
            <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
              <div className="animate-shimmer h-full rounded-full bg-gradient-to-r from-cyan-400 via-sky-300 to-cyan-400 transition-all" style={{ width: `${Math.max(3, Math.round(Math.max(0, Math.min(1, runProgress.ratio)) * 100))}%` }} />
            </div>
          )}
        </div>
      )}

      {summary && (
        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-white/[0.05] bg-white/[0.015] px-3.5 py-1.5 text-[10px]">
          <span className={cn('font-medium', summary.error > 0 || summary.cancelled > 0 ? 'text-rose-300' : summary.paused > 0 ? 'text-amber-300' : 'text-emerald-300')}>
            {statusText}
          </span>
          <span className="inline-flex items-center gap-1 text-slate-500">
            <Timer className="h-3 w-3" /> 总耗时 {durationText}
          </span>
          <span className="ml-auto text-slate-500">共 {summary.total} 个节点 · 按执行顺序排列</span>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto" data-testid="log-list">
        {logs.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 py-6 text-center">
            <Terminal className={cn('h-6 w-6 text-slate-700', running && 'animate-pulse text-cyan-400/60')} />
            <div className="text-xs text-slate-400">{running ? '正在执行工作流…' : '尚无执行日志'}</div>
            <div className="max-w-[240px] text-[10px] leading-relaxed text-slate-600">
              运行工作流后，这里会按执行顺序列出每个节点的输入、输出、消息与耗时；点击任意条目可展开查看完整数据。
            </div>
          </div>
        ) : (
          logs.map((entry, i) => {
            const key = logKey(entry, i);
            return <LogRow key={key} entry={entry} index={i} open={expanded.has(key)} onToggle={() => toggle(key)} />;
          })
        )}
      </div>
    </div>
  );
}

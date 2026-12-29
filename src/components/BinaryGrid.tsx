import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Highlighter } from 'lucide-react';
import type { BitMeta, HighlightRange } from '@/types';
import { cn } from '@/lib/cn';

const PAGE_BYTES = 16;
const BYTE_HUES = [190, 262, 330, 38, 155, 215, 285, 12];

export interface BinaryGridProps {
  bytes: Uint8Array;
  meta?: BitMeta;
  autoHighlight: boolean;
  manualStart: number;
  manualLength: number;
}

interface CellInfo {
  byteIndex: number;
  bitInByte: number; // 0 = MSB
  bit: 0 | 1;
  offset: number; // LSB 偏移
  highlighted: boolean;
}

interface HighlightContext {
  totalBits: number;
  ranges: HighlightRange[];
  mask: Uint8Array | null;
  maskOffset: number;
  manualOn: boolean;
  manualStart: number;
  manualLength: number;
  manualEnd: number;
}

function makeHighlightContext(
  totalBytes: number,
  meta: BitMeta | undefined,
  autoHighlight: boolean,
  manualStart: number,
  manualLength: number,
): HighlightContext {
  const totalBits = totalBytes * 8;
  const ranges = autoHighlight
    ? (meta?.highlightRanges ?? []).filter((r) => Number.isFinite(r.start) && Number.isFinite(r.length) && r.length > 0 && r.start >= 0)
    : [];
  const mask = autoHighlight && meta?.highlightMask && meta.highlightMask.length > 0 ? meta.highlightMask : null;
  const maskOffset = mask ? Math.max(0, totalBytes - mask.length) : 0;
  const manualOn = Number.isFinite(manualStart) && Number.isFinite(manualLength) && manualStart >= 0 && manualLength > 0;
  return {
    totalBits,
    ranges,
    mask,
    maskOffset,
    manualOn,
    manualStart: manualOn ? Math.floor(manualStart) : 0,
    manualLength: manualOn ? Math.floor(manualLength) : 0,
    manualEnd: manualOn ? Math.floor(manualStart) + Math.floor(manualLength) : 0,
  };
}

function isHighlightedAt(ctx: HighlightContext, byteIndex: number, j: number, offset: number): boolean {
  for (const r of ctx.ranges) {
    if (offset >= r.start && offset < r.start + r.length) return true;
  }
  if (ctx.mask && byteIndex >= ctx.maskOffset) {
    const mi = byteIndex - ctx.maskOffset;
    if (mi >= 0 && mi < ctx.mask.length && (ctx.mask[mi] & (1 << (7 - j))) !== 0) return true;
  }
  if (ctx.manualOn && offset >= ctx.manualStart && offset < ctx.manualEnd) return true;
  return false;
}

/** 仅为当前页的字节生成单元格，避免大数据集下为每一位分配对象 */
function computePageCells(
  bytes: Uint8Array,
  startByte: number,
  endByte: number,
  ctx: HighlightContext,
): CellInfo[] {
  const out: CellInfo[] = [];
  for (let i = startByte; i < endByte; i++) {
    const b = bytes[i];
    for (let j = 0; j < 8; j++) {
      const bit: 0 | 1 = (b & (1 << (7 - j))) !== 0 ? 1 : 0;
      const offset = ctx.totalBits - 1 - (i * 8 + j);
      out.push({ byteIndex: i, bitInByte: j, bit, offset, highlighted: isHighlightedAt(ctx, i, j, offset) });
    }
  }
  return out;
}

function mergeRanges(ranges: HighlightRange[], totalBits: number): [number, number][] {
  const clipped = ranges
    .map((r): [number, number] => [Math.max(0, r.start), Math.min(totalBits, r.start + r.length)])
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [];
  for (const [s, e] of clipped) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  return merged;
}

/** O(范围数 + 掩码字节数) 统计高亮位数，不随数据总位数线性分配内存 */
function countHighlights(totalBytes: number, ctx: HighlightContext): number {
  const ranges: HighlightRange[] = [...ctx.ranges];
  if (ctx.manualOn) ranges.push({ start: ctx.manualStart, length: ctx.manualLength });
  const merged = mergeRanges(ranges, ctx.totalBits);
  let count = merged.reduce((s, [a, b]) => s + (b - a), 0);
  if (ctx.mask) {
    let extra = 0;
    for (let i = 0; i < ctx.mask.length; i++) {
      let b = ctx.mask[i];
      const byteIndex = ctx.maskOffset + i;
      if (byteIndex >= totalBytes) continue;
      while (b) {
        const weight = b & -b;
        const bitIndexFromLsb = 31 - Math.clz32(weight); // 0 = LSB of byte
        const offset = ctx.totalBits - 1 - (byteIndex * 8 + (7 - bitIndexFromLsb));
        let covered = false;
        for (const [s, e] of merged) {
          if (offset >= s && offset < e) {
            covered = true;
            break;
          }
        }
        if (!covered) extra++;
        b &= b - 1;
      }
    }
    count += extra;
  }
  return count;
}

export function BinaryGrid({ bytes, meta, autoHighlight, manualStart, manualLength }: BinaryGridProps) {
  const [page, setPage] = useState(0);
  const totalBytes = bytes.length;
  useEffect(() => {
    setPage(0);
  }, [totalBytes]);

  const totalPages = Math.max(1, Math.ceil(totalBytes / PAGE_BYTES));
  const currentPage = Math.min(page, totalPages - 1);
  const startByte = currentPage * PAGE_BYTES;
  const endByte = Math.min(totalBytes, startByte + PAGE_BYTES);

  const ctx = useMemo(
    () => makeHighlightContext(totalBytes, meta, autoHighlight, manualStart, manualLength),
    [totalBytes, meta, autoHighlight, manualStart, manualLength],
  );
  const pageCells = useMemo(
    () => computePageCells(bytes, startByte, endByte, ctx),
    [bytes, startByte, endByte, ctx],
  );
  const ones = useMemo(() => {
    let n = 0;
    for (let i = 0; i < totalBytes; i++) {
      let b = bytes[i];
      while (b) {
        b &= b - 1;
        n++;
      }
    }
    return n;
  }, [bytes, totalBytes]);
  const highlightedCount = useMemo(() => countHighlights(totalBytes, ctx), [totalBytes, ctx]);

  if (totalBytes === 0) {
    return (
      <div className="rounded-lg border border-dashed border-white/10 bg-white/[0.02] px-3 py-4 text-center text-[11px] text-slate-500">
        输入为空字节数组（0 字节），没有可可视化的位
      </div>
    );
  }

  const labels = new Set<string>();
  let manualApplied = false;
  if (autoHighlight && meta) {
    meta.highlightRanges?.forEach((r) => {
      if (r.label) labels.add(r.label);
    });
    if (meta.highlightMask && meta.highlightMask.length > 0) labels.add('掩码为 1 的位');
  }
  if (ctx.manualOn) manualApplied = true;

  const pageGroups: number[] = [];
  for (let i = startByte; i < endByte; i++) pageGroups.push(i);

  return (
    <div className="space-y-2" data-testid="binary-grid">
      {pageGroups.map((i) => {
        const hue = BYTE_HUES[i % BYTE_HUES.length];
        const base = (i - startByte) * 8;
        const cells = pageCells.slice(base, base + 8);
        return (
          <div key={i} className="rounded-lg border border-white/[0.06] bg-white/[0.025] px-2 pb-1.5 pt-1">
            <div className="mb-1 flex items-center justify-between text-[10px] leading-none">
              <span className="mono text-slate-500">
                字节 <span className="text-slate-300">#{i.toString().padStart(2, '0')}</span>
              </span>
              <span className="mono font-semibold tracking-wide" style={{ color: `hsl(${hue} 85% 72%)` }}>
                0x{bytes[i].toString(16).padStart(2, '0').toUpperCase()}
              </span>
            </div>
            <div className="flex items-start justify-between gap-0.5">
              {cells.map((c) => (
                <div key={c.bitInByte} className="flex w-[24px] flex-col items-center gap-[3px]" title={`bit ${c.offset} = ${c.bit}${c.highlighted ? '（高亮：受操作影响）' : ''}`}>
                  <div
                    className={cn(
                      'mono relative flex h-[25px] w-[24px] items-center justify-center rounded-md border text-[12px] leading-none transition-colors',
                      c.bit ? 'font-bold' : 'font-medium',
                      c.highlighted
                        ? c.bit
                          ? 'border-amber-300 bg-amber-400/35 text-amber-50 shadow-[0_0_10px_rgba(251,191,36,0.45)] ring-1 ring-amber-300/60'
                          : 'border-dashed border-amber-300/80 bg-amber-400/10 text-amber-200 ring-1 ring-amber-300/25'
                        : undefined,
                    )}
                    style={
                      c.highlighted
                        ? undefined
                        : {
                            backgroundColor: `hsla(${hue}, 85%, 58%, ${c.bit ? 0.28 : 0.06})`,
                            borderColor: `hsla(${hue}, 85%, 70%, ${c.bit ? 0.62 : 0.2})`,
                            color: c.bit ? `hsl(${hue} 95% 86%)` : '#94a3b8',
                          }
                    }
                    data-bit-offset={c.offset}
                    data-bit-value={c.bit}
                    data-highlighted={c.highlighted ? 'true' : 'false'}
                  >
                    {c.bit}
                    {c.highlighted && (
                      <span className="absolute -right-1 -top-1 h-1.5 w-1.5 rounded-full bg-amber-300 shadow-[0_0_5px_#fbbf24]" />
                    )}
                  </div>
                  <span
                    className={cn(
                      'mono text-[9px] leading-none tabular-nums',
                      c.highlighted ? 'font-semibold text-amber-300' : 'text-slate-500/80',
                    )}
                  >
                    {c.offset}
                  </span>
                </div>
              ))}
            </div>
          </div>
        );
      })}

      {totalPages > 1 && (
        <div className="flex items-center justify-between rounded-lg border border-white/[0.06] bg-slate-950/40 px-1.5 py-1">
          <button
            type="button"
            onClick={() => setPage(Math.max(0, currentPage - 1))}
            disabled={currentPage === 0}
            className="nodrag inline-flex h-6 items-center gap-0.5 rounded-md px-1.5 text-[10px] text-slate-300 hover:bg-white/[0.08] disabled:opacity-30"
          >
            <ChevronLeft className="h-3 w-3" /> 上一页
          </button>
          <span className="mono text-[10px] text-slate-400">
            字节 {startByte}–{endByte - 1} / 共 {totalBytes} · 第 {currentPage + 1}/{totalPages} 页
          </span>
          <button
            type="button"
            onClick={() => setPage(Math.min(totalPages - 1, currentPage + 1))}
            disabled={currentPage >= totalPages - 1}
            className="nodrag inline-flex h-6 items-center gap-0.5 rounded-md px-1.5 text-[10px] text-slate-300 hover:bg-white/[0.08] disabled:opacity-30"
          >
            下一页 <ChevronRight className="h-3 w-3" />
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-500">
        <span className="inline-flex items-center gap-1">
          <span className="inline-block h-2.5 w-2.5 rounded-sm border border-cyan-300/60 bg-cyan-400/20" /> 位 = 1
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="inline-block h-2.5 w-2.5 rounded-sm border border-cyan-300/25 bg-cyan-400/5" /> 位 = 0
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="inline-block h-2.5 w-2.5 rounded-sm border border-amber-300 bg-amber-400/40 shadow-[0_0_5px_rgba(251,191,36,0.6)]" /> 高亮（受影响位）
        </span>
        <span className="ml-auto inline-flex items-center gap-1 text-slate-400">
          <Highlighter className="h-3 w-3 text-amber-400" />
          {highlightedCount > 0 ? `高亮 ${highlightedCount} 位` : '无高亮'}
        </span>
      </div>

      <div className="mono flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-slate-500">
        <span>共 {totalBytes} 字节 / {totalBytes * 8} 位</span>
        <span>1 的个数：{ones}</span>
        <span>方格下方数字为位偏移（LSB=0，最右侧位为 bit 0）</span>
      </div>

      {(labels.size > 0 || manualApplied || (autoHighlight && meta?.note)) && (
        <div className="rounded-md border border-amber-400/20 bg-amber-400/[0.07] px-2 py-1.5 text-[10px] leading-relaxed text-amber-100/90">
          {labels.size > 0 && (
            <div className="flex flex-wrap gap-1">
              {Array.from(labels).map((l) => (
                <span key={l} className="rounded bg-amber-400/15 px-1 py-0.5 font-medium text-amber-200">
                  {l}
                </span>
              ))}
            </div>
          )}
          {manualApplied && (
            <div>
              手动标注：bit {ctx.manualStart} .. {ctx.manualEnd - 1}（共 {ctx.manualLength} 位）
            </div>
          )}
          {autoHighlight && meta?.note && <div className="mt-0.5 text-amber-100/75">{meta.note}</div>}
        </div>
      )}
    </div>
  );
}

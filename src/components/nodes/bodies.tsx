import { useMemo, useState } from 'react';
import { Check, Copy, Equal, Gauge, X } from 'lucide-react';
import type { NodeRuntime, PortValue } from '@/types';
import {
  bytesToBigInt,
  bytesToBinary,
  bytesToHex,
  bytesToSignedBigInt,
  utf8Encode,
  utf8Preview,
} from '@/lib/bytes';
import { formatNumber, formatValueDetailed, formatValueShort, valueToBytes } from '@/lib/values';
import { diffBytes } from '@/lib/bits';
import { cn, copyText } from '@/lib/cn';

/* ------------------------------------------------------------------ */
/* 输出显示节点主体                                                     */
/* ------------------------------------------------------------------ */

interface DisplayRow {
  label: string;
  text: string;
  /** 点击复制时才生成完整文本，避免超大输入在渲染阶段构造巨型字符串 */
  copy: () => string;
  accent: string;
  truncated?: boolean;
}

const HEX_PREVIEW_BYTES = 48;
const BIN_PREVIEW_BYTES = 24;
const DEC_MAX_BYTES = 64;

function clip(text: string, max = 480): string {
  return text.length > max ? text.slice(0, max) + ' …' : text;
}

function integerToBase(n: number | bigint, base: 2 | 16): string | null {
  let v: bigint;
  if (typeof n === 'bigint') v = n;
  else if (Number.isInteger(n) && Number.isSafeInteger(n)) v = BigInt(n);
  else return null;
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const digits = abs.toString(base).toUpperCase();
  return (neg ? '-' : '') + (base === 16 ? '0x' : '0b') + digits;
}

function byteRows(b: Uint8Array, textRow?: { label: string; text: string; copy: () => string }): DisplayRow[] {
  const n = b.length;
  const hexPrefix = n > HEX_PREVIEW_BYTES ? bytesToHex(b.subarray(0, HEX_PREVIEW_BYTES), true, ' ') + ` …（共 ${n} 字节）` : bytesToHex(b, true, ' ');
  const binPrefix = n > BIN_PREVIEW_BYTES ? bytesToBinary(b.subarray(0, BIN_PREVIEW_BYTES), ' ') + ` …（共 ${n} 字节）` : bytesToBinary(b, ' ');
  const dec =
    n === 0
      ? '0'
      : n > DEC_MAX_BYTES
        ? `（数据超过 ${DEC_MAX_BYTES} 字节，省略十进制大整数显示；共 ${n} 字节）`
        : bytesToBigInt(b).toString();
  const rows: DisplayRow[] = [];
  if (textRow) rows.push({ label: textRow.label, text: clip(textRow.text) || '(空)', copy: textRow.copy, accent: 'text-amber-200', truncated: textRow.text.length > 480 });
  rows.push(
    { label: 'Hex', text: n ? clip(hexPrefix) : '(空)', copy: () => bytesToHex(b, true, ' '), accent: 'text-cyan-200', truncated: n > HEX_PREVIEW_BYTES },
    { label: '二进制', text: n ? clip(binPrefix) : '(空)', copy: () => bytesToBinary(b, ' '), accent: 'text-emerald-200', truncated: n > BIN_PREVIEW_BYTES },
    { label: '十进制', text: dec, copy: () => (n <= DEC_MAX_BYTES ? dec : dec), accent: 'text-violet-200' },
  );
  if (!textRow) {
    rows.push({ label: '文本预览', text: n ? utf8Preview(b, 200) || '(空)' : '(空)', copy: () => new TextDecoder('utf-8', { fatal: false }).decode(b), accent: 'text-slate-200' });
  }
  if (n > 0 && n <= DEC_MAX_BYTES) {
    const signed = bytesToSignedBigInt(b).toString();
    rows.push({ label: '有符号', text: signed, copy: () => signed, accent: 'text-violet-200/80' });
  }
  return rows;
}

export function buildOutputRows(value: PortValue): DisplayRow[] {
  if (value.kind === 'bytes') return byteRows(value.bytes);
  if (value.kind === 'string') {
    const raw = value.text;
    const bytes = utf8Encode(raw);
    return byteRows(bytes, { label: '文本', text: raw || '(空字符串)', copy: () => raw });
  }
  if (value.kind === 'boolean') {
    const txt = value.value ? 'true（真）' : 'false（假）';
    return [{ label: '布尔值', text: txt, copy: () => txt, accent: 'text-orange-200' }];
  }
  if (value.kind === 'array') {
    const items = value.items;
    const rows: DisplayRow[] = [
      { label: '数组长度', text: `${items.length} 项`, copy: () => String(items.length), accent: 'text-lime-200' },
      ...items.slice(0, 24).map((it, i) => ({
        label: `[${i}]`,
        text: formatValueShort(it, 16),
        copy: () => formatValueDetailedSafe(it),
        accent: it.kind === 'bytes' ? 'text-cyan-200' : it.kind === 'string' ? 'text-amber-200' : 'text-slate-200',
      })),
    ];
    if (items.length > 24) rows.push({ label: '…', text: `其余 ${items.length - 24} 项已省略`, copy: () => formatValueDetailedSafe(value), accent: 'text-slate-500' });
    return rows;
  }
  const n = value.value;
  const dec = formatNumber(n);
  const hex = integerToBase(n, 16);
  const bin = integerToBase(n, 2);
  return [
    { label: '十进制', text: dec, copy: () => dec, accent: 'text-violet-200' },
    { label: 'Hex', text: hex ?? '—（非整数）', copy: () => hex ?? dec, accent: 'text-cyan-200' },
    { label: '二进制', text: bin ?? '—（非整数）', copy: () => bin ?? dec, accent: 'text-emerald-200' },
  ];
}

function formatValueDetailedSafe(v: PortValue): string {
  return formatValueDetailed(v, 1200);
}

export function OutputBody({ value }: { value: PortValue | undefined }) {
  const [copied, setCopied] = useState<string | null>(null);
  if (!value) {
    return <div className="rounded-lg border border-dashed border-white/10 bg-white/[0.02] px-3 py-3 text-center text-[11px] text-slate-500">等待输入数据…</div>;
  }
  const rows = buildOutputRows(value);
  const metaText =
    value.kind === 'bytes'
      ? `${value.bytes.length} 字节 / ${value.bytes.length * 8} 位`
      : value.kind === 'string'
        ? `${Array.from(value.text).length} 个字符 · UTF-8 ${utf8Encode(value.text).length} 字节`
        : value.kind === 'boolean'
          ? `布尔值：${value.value ? 'true' : 'false'}`
          : value.kind === 'array'
            ? `数组：${value.items.length} 项`
            : formatNumber(value.value);
  const handleCopy = async (label: string, full: string) => {
    const ok = await copyText(full);
    if (ok) {
      setCopied(label);
      setTimeout(() => setCopied((c) => (c === label ? null : c)), 1400);
    }
  };
  return (
    <div className="rounded-lg border border-white/[0.07] bg-slate-950/45" data-testid="output-body">
      <div className="flex items-center justify-between border-b border-white/[0.06] px-2.5 py-1.5">
        <span className="text-[10px] font-medium uppercase tracking-wider text-slate-500">多格式输出</span>
        <span className="mono text-[10px] text-slate-400">{metaText}</span>
      </div>
      <div className="divide-y divide-white/[0.05]">
        {rows.map((r) => (
          <div key={r.label} className="group flex items-start gap-2 px-2.5 py-1.5">
            <span className="mt-[1px] w-[52px] shrink-0 text-[10px] leading-[17px] text-slate-500">{r.label}</span>
            <span className={cn('mono line-clamp-3 min-w-0 flex-1 select-all break-all text-[11px] leading-[17px]', r.accent)} title={r.truncated ? '完整内容可在右侧属性面板、执行日志中查看，或点击复制' : undefined}>
              {r.text}
            </span>
            <button
              type="button"
              className="nodrag nopan mt-[1px] shrink-0 rounded p-0.5 text-slate-600 opacity-0 transition hover:bg-white/10 hover:text-slate-200 group-hover:opacity-100"
              title={`复制${r.label}`}
              onClick={(e) => {
                e.stopPropagation();
                void handleCopy(r.label, r.copy());
              }}
            >
              {copied === r.label ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 频率分析主体                                                         */
/* ------------------------------------------------------------------ */

export function FreqBody({ bytes }: { bytes: Uint8Array }) {
  const { entries, top, maxCount } = useMemo(() => {
    const counts = new Uint32Array(256);
    for (let i = 0; i < bytes.length; i++) counts[bytes[i]]++;
    const all: { byte: number; count: number }[] = [];
    for (let i = 0; i < 256; i++) if (counts[i] > 0) all.push({ byte: i, count: counts[i] });
    all.sort((a, b) => b.count - a.count || a.byte - b.byte);
    return { entries: all, top: all.slice(0, 14), maxCount: all[0]?.count ?? 1 };
  }, [bytes]);
  if (bytes.length === 0) {
    return <div className="rounded-lg border border-dashed border-white/10 bg-white/[0.02] px-3 py-3 text-center text-[11px] text-slate-500">输入为空，暂无字节分布</div>;
  }
  const total = bytes.length;
  const restCount = entries.slice(14).reduce((s, e) => s + e.count, 0);
  return (
    <div className="space-y-1.5 rounded-lg border border-white/[0.07] bg-slate-950/45 p-2" data-testid="freq-body">
      <div className="flex items-center justify-between text-[10px] text-slate-500">
        <span>字节分布直方图 · 共 {total} 字节 / {entries.length} 种</span>
        <span>Top {top.length}</span>
      </div>
      {top.map((e) => {
        const pct = (e.count / total) * 100;
        const hue = (e.byte * 53 + 185) % 360;
        return (
          <div key={e.byte} className="flex items-center gap-1.5">
            <span className="mono w-8 shrink-0 text-[10px]" style={{ color: `hsl(${hue} 80% 72%)` }}>
              0x{e.byte.toString(16).padStart(2, '0').toUpperCase()}
            </span>
            <div className="h-2.5 flex-1 overflow-hidden rounded-sm bg-white/[0.05]">
              <div
                className="h-full rounded-sm"
                style={{
                  width: `${Math.max(2, (e.count / maxCount) * 100)}%`,
                  background: `linear-gradient(90deg, hsl(${hue} 75% 45%), hsl(${hue} 85% 62%))`,
                }}
              />
            </div>
            <span className="mono w-[72px] shrink-0 text-right text-[10px] text-slate-400">
              {e.count} · {pct < 10 ? pct.toFixed(1) : pct.toFixed(0)}%
            </span>
          </div>
        );
      })}
      {restCount > 0 && (
        <div className="pt-0.5 text-[10px] text-slate-500">其余 {entries.length - 14} 种字节共出现 {restCount} 次（{(restCount / total * 100).toFixed(1)}%）</div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 差分对比主体                                                         */
/* ------------------------------------------------------------------ */

const DIFF_PER_ROW = 13;
const DIFF_MAX_SHOWN = 52;

export function DiffBody({ a, b }: { a: PortValue | undefined; b: PortValue | undefined }) {
  const ab = useMemo(() => (a ? valueToBytes(a) : null), [a]);
  const bb = useMemo(() => (b ? valueToBytes(b) : null), [b]);
  if (!a || !b || !ab || !bb) {
    return <div className="rounded-lg border border-dashed border-white/10 bg-white/[0.02] px-3 py-3 text-center text-[11px] text-slate-500">需要同时连接数据 A 与数据 B</div>;
  }
  const d = diffBytes(ab, bb);
  const maxLen = Math.max(ab.length, bb.length);
  const shown = Math.min(maxLen, DIFF_MAX_SHOWN);
  const cells = Array.from({ length: shown }, (_, i) => i);
  const allEqual = d.diffBytes === 0 && ab.length === bb.length;
  const renderRow = (label: string, arr: Uint8Array, other: Uint8Array) => (
    <div className="flex items-start gap-1.5">
      <span className="mono mt-1 w-3 shrink-0 text-[10px] font-semibold text-slate-500">{label}</span>
      <div className="flex flex-wrap gap-[3px]">
        {cells.map((i) => {
          if (i >= arr.length) {
            return (
              <span
                key={i}
                title={`偏移 ${i}：该侧无数据`}
                className="mono flex h-[22px] w-[26px] items-center justify-center rounded border border-dashed border-amber-300/40 bg-amber-400/[0.04] text-[10px] text-amber-300/60"
              >
                ··
              </span>
            );
          }
          const differs = i >= other.length || arr[i] !== other[i];
          return (
            <span
              key={i}
              title={`偏移 ${i}：0x${arr[i].toString(16).padStart(2, '0').toUpperCase()}${differs ? '（不同）' : '（相同）'}`}
              className={cn(
                'mono flex h-[22px] w-[26px] items-center justify-center rounded border text-[10px] leading-none',
                differs
                  ? 'border-rose-400/60 bg-rose-500/25 font-semibold text-rose-100 shadow-[0_0_8px_-2px_rgba(244,63,94,0.6)]'
                  : 'border-white/[0.06] bg-white/[0.03] text-slate-400',
              )}
            >
              {arr[i].toString(16).padStart(2, '0').toUpperCase()}
            </span>
          );
        })}
      </div>
    </div>
  );
  return (
    <div className="space-y-2 rounded-lg border border-white/[0.07] bg-slate-950/45 p-2" data-testid="diff-body">
      <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
        <span className="mono rounded bg-cyan-400/10 px-1.5 py-0.5 text-cyan-200">A {ab.length} 字节</span>
        <span className="mono rounded bg-violet-400/10 px-1.5 py-0.5 text-violet-200">B {bb.length} 字节</span>
        {allEqual ? (
          <span className="inline-flex items-center gap-1 rounded bg-emerald-400/15 px-1.5 py-0.5 font-medium text-emerald-300">
            <Check className="h-3 w-3" /> 完全一致
          </span>
        ) : (
          <>
            <span className="rounded bg-rose-500/15 px-1.5 py-0.5 font-medium text-rose-300">{d.diffBytes} 字节不同</span>
            <span className="rounded bg-rose-500/15 px-1.5 py-0.5 font-medium text-rose-300">{d.diffBits} 位不同</span>
            {ab.length !== bb.length && <span className="rounded bg-amber-400/15 px-1.5 py-0.5 font-medium text-amber-300">长度差 {Math.abs(ab.length - bb.length)} 字节</span>}
          </>
        )}
      </div>
      <div className="nowheel max-h-[188px] space-y-1 overflow-y-auto pr-0.5">
        {renderRow('A', ab, bb)}
        {renderRow('B', bb, ab)}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-500">
        <span className="inline-flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm border border-rose-400/60 bg-rose-500/25" /> 差异字节</span>
        <span className="inline-flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm border border-dashed border-amber-300/50 bg-amber-400/5" /> 长度不足</span>
        {maxLen > DIFF_MAX_SHOWN && <span>仅显示前 {DIFF_MAX_SHOWN} 字节（共 {maxLen} 字节）</span>}
        {ab.length !== bb.length && <span>按字节偏移对齐比较；超出较短数据长度的字节计入差异</span>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 熵值主体                                                             */
/* ------------------------------------------------------------------ */

export function EntropyBody({ entropy, size }: { entropy: number | undefined; size: number | undefined }) {
  if (entropy === undefined) {
    return <div className="rounded-lg border border-dashed border-white/10 bg-white/[0.02] px-3 py-3 text-center text-[11px] text-slate-500">等待数据以计算熵值…</div>;
  }
  const pct = Math.max(0, Math.min(100, (entropy / 8) * 100));
  const verdict = entropy >= 7.5 ? '接近均匀随机（加密/压缩数据特征）' : entropy >= 5 ? '随机性较高' : entropy >= 2.5 ? '中等随机性' : '低随机性（重复或结构化数据）';
  const color = entropy >= 7.5 ? '#34d399' : entropy >= 5 ? '#38bdf8' : entropy >= 2.5 ? '#fbbf24' : '#fb7185';
  return (
    <div className="space-y-2 rounded-lg border border-white/[0.07] bg-slate-950/45 p-2.5" data-testid="entropy-body">
      <div className="flex items-end justify-between">
        <div>
          <div className="mono text-2xl font-bold leading-none tracking-tight" style={{ color }}>
            {entropy.toFixed(4)}
          </div>
          <div className="mt-1 text-[10px] text-slate-500">香农熵 · bit / 字节（最大 8.0）</div>
        </div>
        <div className="text-right">
          <div className="mono text-sm font-semibold text-slate-200">{size ?? '—'}</div>
          <div className="text-[10px] text-slate-500">理论最小字节数</div>
        </div>
      </div>
      <div className="relative h-2 overflow-hidden rounded-full bg-white/[0.06]">
        <div className="h-full rounded-full transition-all duration-300" style={{ width: `${pct}%`, background: `linear-gradient(90deg, #38bdf8, ${color})` }} />
        <div className="absolute inset-y-0 right-0 w-px bg-white/20" />
      </div>
      <div className="flex items-center gap-1 text-[10px] text-slate-400">
        <Gauge className="h-3 w-3" style={{ color }} />
        <span>{verdict}</span>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 比较节点主体                                                         */
/* ------------------------------------------------------------------ */

export function CompareBody({ rt }: { rt: NodeRuntime }) {
  const outs = rt.outputs ?? {};
  const eqVal = outs.equal;
  const detail = outs.detail;
  if (!eqVal && !detail) {
    return <div className="rounded-lg border border-dashed border-white/10 bg-white/[0.02] px-3 py-3 text-center text-[11px] text-slate-500">等待两个输入以进行比较…</div>;
  }
  const equal = eqVal?.kind === 'number' && eqVal.value !== 0 && eqVal.value !== 0n;
  const detailText = detail?.kind === 'string' ? detail.text : '';
  const mask = outs.mask?.kind === 'bytes' ? outs.mask.bytes : new Uint8Array(0);
  return (
    <div className="space-y-2 rounded-lg border border-white/[0.07] bg-slate-950/45 p-2.5" data-testid="compare-body">
      <div className="flex items-center gap-2">
        <span
          className={cn(
            'inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold',
            equal ? 'border-emerald-400/40 bg-emerald-400/15 text-emerald-300' : 'border-rose-400/40 bg-rose-500/15 text-rose-300',
          )}
        >
          {equal ? <Equal className="h-3.5 w-3.5" /> : <X className="h-3.5 w-3.5" />}
          {equal ? '相等' : '不相等'}
        </span>
        <span className="text-[10px] text-slate-500">比较结果（1 / 0）：{eqVal?.kind === 'number' ? formatNumber(eqVal.value) : '—'}</span>
      </div>
      <div className="text-[11px] leading-relaxed text-slate-300">{detailText}</div>
      {mask.length > 0 && (
        <div className="mono rounded border border-white/[0.06] bg-black/20 px-2 py-1 text-[10px] leading-relaxed text-amber-200/90 break-all">
          <span className="text-slate-500">差异掩码 XOR：</span>
          {mask.length > 32 ? bytesToHex(mask.subarray(0, 32), true, ' ') + ' …' : bytesToHex(mask, true, ' ')}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 爆破 / 分析结果表格                                                   */
/* ------------------------------------------------------------------ */

export function TableBody({
  text,
  stats,
  title = '候选结果',
  highlightStar = false,
  emptyText = '等待执行…',
}: {
  text: string | undefined;
  stats?: string;
  title?: string;
  highlightStar?: boolean;
  emptyText?: string;
}) {
  if (!text) {
    return <div className="rounded-lg border border-dashed border-white/10 bg-white/[0.02] px-3 py-3 text-center text-[11px] text-slate-500">{emptyText}</div>;
  }
  const lines = text.split('\n');
  return (
    <div className="space-y-1.5 rounded-lg border border-white/[0.07] bg-slate-950/45 p-2" data-testid="table-body">
      <div className="flex items-center justify-between text-[10px] text-slate-500">
        <span className="font-medium text-slate-400">{title}</span>
        <span>按可读性评分降序 · 前 1 名高亮</span>
      </div>
      {stats && <div className="line-clamp-2 rounded border border-white/[0.05] bg-black/20 px-1.5 py-1 text-[10px] leading-relaxed text-slate-400">{stats}</div>}
      <div className="nowheel max-h-56 space-y-0.5 overflow-y-auto rounded bg-black/25 p-1" data-testid="result-table">
        {lines.map((line, i) => {
          const best = line.startsWith('#1 ') || (highlightStar && line.includes('★'));
          return (
            <div
              key={i}
              className={cn(
                'mono break-all rounded px-1 py-0.5 text-[10px] leading-relaxed',
                best ? 'bg-emerald-400/10 font-medium text-emerald-100' : 'text-slate-400',
              )}
            >
              {line}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function CaesarBody({ rt }: { rt: NodeRuntime }) {
  const table = rt.outputs?.table;
  const bestShift = rt.outputs?.bestShift;
  const best = rt.outputs?.best;
  const txt = table?.kind === 'string' ? table.text : undefined;
  const shift = bestShift?.kind === 'number' ? Number(bestShift.value) : 0;
  return (
    <div className="space-y-1.5" data-testid="caesar-body">
      <div className="flex items-center gap-2 rounded-lg border border-emerald-400/25 bg-emerald-400/[0.08] px-2.5 py-1.5">
        <span className="rounded bg-emerald-400/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-200">★ 最可能偏移 {shift}</span>
        <span className="mono min-w-0 flex-1 truncate text-[10.5px] text-emerald-50/90">{best ? formatValueShort(best, 28) : '—'}</span>
      </div>
      {txt ? (
        <div className="nowheel max-h-60 space-y-0.5 overflow-y-auto rounded-lg border border-white/[0.07] bg-slate-950/45 p-1.5" data-testid="result-table">
          {txt.split('\n').map((line, i) => {
            const bestLine = line.includes('★');
            return (
              <div key={i} className={cn('mono break-all rounded px-1 py-0.5 text-[10px] leading-relaxed', bestLine ? 'bg-amber-400/15 font-medium text-amber-100' : 'text-slate-400')}>
                {line}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-white/10 px-3 py-2 text-center text-[11px] text-slate-500">等待执行…</div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 已知明文辅助主体                                                     */
/* ------------------------------------------------------------------ */

export function KnownPlaintextBody({ rt }: { rt: NodeRuntime }) {
  const cipher = rt.inputs?.cipher;
  const known = rt.inputs?.known;
  const cb = cipher?.kind === 'bytes' ? cipher.bytes : null;
  const kb = known?.kind === 'bytes' ? known.bytes : null;
  const tableVal = rt.outputs?.table;
  const table = tableVal?.kind === 'string' ? tableVal.text : '';
  const keyVal = rt.outputs?.bestKey;
  const offVal = rt.outputs?.bestOffset;
  const countVal = rt.outputs?.matchCount;
  if (!cb || !kb) {
    return <div className="rounded-lg border border-dashed border-white/10 bg-white/[0.02] px-3 py-3 text-center text-[11px] text-slate-500">连接密文与已知明文片段后显示匹配偏移…</div>;
  }
  const bestOff = offVal?.kind === 'number' ? Number(offVal.value) : -1;
  const matchCount = countVal?.kind === 'number' ? Number(countVal.value) : 0;
  const SHOW = 56;
  const cells = Array.from({ length: Math.min(cb.length, SHOW) }, (_, i) => i);
  const keyHex = keyVal?.kind === 'bytes' ? bytesToHex(keyVal.bytes, true, ' ') : '—';
  return (
    <div className="space-y-2 rounded-lg border border-white/[0.07] bg-slate-950/45 p-2" data-testid="known-plaintext-body">
      <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
        <span className="rounded bg-emerald-400/15 px-1.5 py-0.5 font-medium text-emerald-300">
          {bestOff >= 0 ? `最佳对齐偏移 ${bestOff} · 匹配 ${kb.length} 字节 ✓` : '未找到一致匹配'}
        </span>
        <span className="mono rounded bg-cyan-400/10 px-1.5 py-0.5 text-cyan-200">候选密钥 {keyHex}</span>
        <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-slate-400">一致组合 {matchCount}</span>
      </div>
      <div className="nowheel overflow-x-auto">
        <div className="mono mb-1 text-[9.5px] text-slate-500">密文字节（前 {cells.length} 字节，高亮为已知明文匹配成功的偏移区间）：</div>
        <div className="flex flex-wrap gap-[3px]" style={{ width: 12 * 27 - 3 }}>
          {cells.map((i) => {
            const inMatch = bestOff >= 0 && i >= bestOff && i < bestOff + kb.length;
            return (
              <span
                key={i}
                title={`偏移 ${i}：0x${cb[i].toString(16).padStart(2, '0').toUpperCase()}${inMatch ? '（匹配成功）' : ''}`}
                className={cn(
                  'mono flex h-[20px] w-[24px] items-center justify-center rounded border text-[10px] leading-none',
                  inMatch
                    ? 'border-emerald-400/70 bg-emerald-400/25 font-semibold text-emerald-100 shadow-[0_0_8px_-2px_rgba(52,211,153,0.7)]'
                    : 'border-white/[0.06] bg-white/[0.03] text-slate-400',
                )}
              >
                {cb[i].toString(16).padStart(2, '0').toUpperCase()}
              </span>
            );
          })}
        </div>
      </div>
      {table && (
        <div className="nowheel max-h-44 space-y-0.5 overflow-y-auto rounded bg-black/25 p-1" data-testid="result-table">
          {table.split('\n').map((line, i) => (
            <div key={i} className={cn('mono break-all rounded px-1 py-0.5 text-[10px] leading-relaxed', i === 0 ? 'bg-emerald-400/10 text-emerald-100' : 'text-slate-400')}>
              {line}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 重复块 / ECB 检测主体                                                */
/* ------------------------------------------------------------------ */

const REPEAT_PALETTE = [
  { bg: 'rgba(251,113,133,0.20)', border: 'rgba(251,113,133,0.70)', text: '#fecdd3' },
  { bg: 'rgba(251,191,36,0.20)', border: 'rgba(251,191,36,0.70)', text: '#fef3c7' },
  { bg: 'rgba(52,211,153,0.20)', border: 'rgba(52,211,153,0.70)', text: '#d1fae5' },
  { bg: 'rgba(129,140,248,0.22)', border: 'rgba(129,140,248,0.72)', text: '#e0e7ff' },
  { bg: 'rgba(34,211,238,0.20)', border: 'rgba(34,211,238,0.70)', text: '#cffafe' },
  { bg: 'rgba(244,114,182,0.20)', border: 'rgba(244,114,182,0.70)', text: '#fce7f3' },
];

export function RepeatBlockBody({ rt, bytes, blockSize }: { rt: NodeRuntime; bytes: Uint8Array | null; blockSize: number }) {
  if (!bytes) {
    return <div className="rounded-lg border border-dashed border-white/10 bg-white/[0.02] px-3 py-3 text-center text-[11px] text-slate-500">连接字节数据后检测重复分组并可视化标记…</div>;
  }
  const totalBlocks = Math.floor(bytes.length / blockSize);
  const remainder = bytes.length - totalBlocks * blockSize;
  if (totalBlocks === 0) {
    return (
      <div className="rounded-lg border border-dashed border-amber-400/25 bg-amber-400/[0.05] px-3 py-2.5 text-center text-[11px] leading-relaxed text-amber-200/80">
        数据长度不足一个分组（分组大小 {blockSize} 字节，当前 {bytes.length} 字节），无法检测重复块
      </div>
    );
  }
  const groups = new Map<string, number[]>();
  for (let b = 0; b < totalBlocks; b++) {
    const key = bytesToHex(bytes.subarray(b * blockSize, (b + 1) * blockSize));
    const arr = groups.get(key);
    if (arr) arr.push(b);
    else groups.set(key, [b]);
  }
  const paletteIndex = new Map<string, number>();
  let pi = 0;
  for (const [key, idxs] of groups) if (idxs.length > 1) paletteIndex.set(key, pi++);
  const repeatedGroupCount = paletteIndex.size;
  const repeatedBlocks = Number((rt.outputs?.repeatedBlocks as any)?.value ?? 0);
  const repeatedBytes = Number((rt.outputs?.repeatedBytes as any)?.value ?? 0);
  const SHOW_BLOCKS = 48;
  const shown = Math.min(totalBlocks, SHOW_BLOCKS);
  return (
    <div className="space-y-2 rounded-lg border border-white/[0.07] bg-slate-950/45 p-2" data-testid="repeat-block-body">
      <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
        <span className="rounded bg-cyan-400/10 px-1.5 py-0.5 text-cyan-200">分组大小 {blockSize} 字节</span>
        <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-slate-400">完整分组 {totalBlocks}</span>
        {repeatedGroupCount > 0 ? (
          <>
            <span className="rounded bg-rose-500/15 px-1.5 py-0.5 font-medium text-rose-300">重复组 {repeatedGroupCount}</span>
            <span className="rounded bg-rose-500/15 px-1.5 py-0.5 font-medium text-rose-300">额外重复块 {repeatedBlocks}</span>
            <span className="rounded bg-rose-500/15 px-1.5 py-0.5 font-medium text-rose-300">涉及 {repeatedBytes} 字节</span>
          </>
        ) : (
          <span className="rounded bg-emerald-400/15 px-1.5 py-0.5 font-medium text-emerald-300">未发现重复分组</span>
        )}
      </div>
      <div className="nowheel max-h-56 overflow-y-auto pr-0.5">
        <div className="flex flex-wrap gap-1.5">
          {Array.from({ length: shown }, (_, b) => {
            const block = bytes.subarray(b * blockSize, (b + 1) * blockSize);
            const hex = bytesToHex(block);
            const idxs = groups.get(hex)!;
            const isRep = idxs.length > 1;
            const pal = isRep ? REPEAT_PALETTE[paletteIndex.get(hex)! % REPEAT_PALETTE.length] : null;
            return (
              <div
                key={b}
                title={`分组 #${b}（偏移 0x${(b * blockSize).toString(16).toUpperCase().padStart(4, '0')}）\n${bytesToHex(block, true, ' ')}${isRep ? `\n重复 ×${idxs.length}：分组 ${idxs.join('、')}` : ''}`}
                className="relative rounded-md border px-1.5 py-1"
                style={
                  pal
                    ? { backgroundColor: pal.bg, borderColor: pal.border, color: pal.text, boxShadow: `0 0 10px -4px ${pal.border}` }
                    : { backgroundColor: 'rgba(255,255,255,0.025)', borderColor: 'rgba(255,255,255,0.07)', color: '#94a3b8' }
                }
              >
                <div className="mono text-[9px] leading-none opacity-80">#{b}</div>
                <div className="mono mt-0.5 text-[10px] font-semibold leading-none">
                  {bytesToHex(block.subarray(0, Math.min(block.length, 6)), true, ' ')}
                  {block.length > 6 ? '…' : ''}
                </div>
                {isRep && (
                  <span className="absolute -right-1.5 -top-1.5 rounded-full border border-black/40 bg-rose-500 px-1 text-[8px] font-bold leading-[13px] text-white">
                    ×{idxs.length}
                  </span>
                )}
              </div>
            );
          })}
        </div>
        {totalBlocks > SHOW_BLOCKS && <div className="mt-1.5 text-[10px] text-slate-500">仅可视化前 {SHOW_BLOCKS} 个分组（共 {totalBlocks} 个完整分组）</div>}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-500">
        <span className="inline-flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm border border-white/15 bg-white/[0.04]" /> 唯一分组</span>
        <span className="inline-flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm border border-rose-400/70 bg-rose-400/25" /> 重复分组（同色 = 同一内容，×次数）</span>
        {remainder > 0 && <span>末尾 {remainder} 字节不足一组，未参与检测</span>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 多组差分分析主体                                                     */
/* ------------------------------------------------------------------ */

const MULTIDIFF_COLORS = ['#22d3ee', '#c084fc', '#fbbf24', '#34d399', '#fb7185', '#818cf8'];

export function MultiDiffBody({ rt }: { rt: NodeRuntime }) {
  const groups: { label: string; bytes: Uint8Array }[] = [];
  for (let i = 1; i <= 6; i++) {
    const v = rt.inputs?.[`g${i}`];
    if (v) groups.push({ label: `G${i}`, bytes: valueToBytes(v) });
  }
  if (groups.length < 2) {
    return <div className="rounded-lg border border-dashed border-white/10 bg-white/[0.02] px-3 py-3 text-center text-[11px] text-slate-500">至少连接两组数据以进行多组差分对比…</div>;
  }
  const maxLen = Math.max(...groups.map((g) => g.bytes.length));
  const SHOW = 48;
  const PER_ROW = 16;
  const shown = Math.min(maxLen, SHOW);
  const cells = Array.from({ length: shown }, (_, i) => i);
  const diffBytes = Number((rt.outputs?.diffBytes as any)?.value ?? 0);
  const diffBits = Number((rt.outputs?.diffBits as any)?.value ?? 0);
  const firstDiff = Number((rt.outputs?.firstDiff as any)?.value ?? -1);
  const diffs = cells.map((i) => {
    const present = groups.filter((g) => i < g.bytes.length);
    if (present.length < groups.length) return true;
    const first = present[0].bytes[i];
    return present.some((g) => g.bytes[i] !== first);
  });
  return (
    <div className="space-y-2 rounded-lg border border-white/[0.07] bg-slate-950/45 p-2" data-testid="multi-diff-body">
      <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
        <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-slate-300">共 {groups.length} 组</span>
        {diffBytes === 0 ? (
          <span className="rounded bg-emerald-400/15 px-1.5 py-0.5 font-medium text-emerald-300">完全一致</span>
        ) : (
          <>
            <span className="rounded bg-rose-500/15 px-1.5 py-0.5 font-medium text-rose-300">{diffBytes} 个位置不同</span>
            <span className="rounded bg-rose-500/15 px-1.5 py-0.5 font-medium text-rose-300">{diffBits} 位不同</span>
            <span className="rounded bg-amber-400/15 px-1.5 py-0.5 font-medium text-amber-300">首个差异偏移 {firstDiff}</span>
          </>
        )}
        {groups.some((g) => g.bytes.length !== maxLen) && <span className="rounded bg-amber-400/15 px-1.5 py-0.5 font-medium text-amber-300">各组长短不一</span>}
      </div>
      <div className="nowheel max-h-72 space-y-1 overflow-y-auto pr-0.5">
        {groups.map((g, gi) => (
          <div key={gi} className="flex items-start gap-1.5">
            <span className="mono mt-1 w-6 shrink-0 text-[10px] font-semibold" style={{ color: MULTIDIFF_COLORS[gi % MULTIDIFF_COLORS.length] }}>
              {g.label}
            </span>
            <div className="flex flex-wrap gap-[3px]" style={{ width: PER_ROW * 29 - 3 }}>
              {cells.map((i) => {
                const missing = i >= g.bytes.length;
                const isDiff = diffs[i];
                return (
                  <span
                    key={i}
                    title={`${g.label} 偏移 ${i}：${missing ? '无数据' : `0x${g.bytes[i].toString(16).padStart(2, '0').toUpperCase()}`}${isDiff ? '（存在差异）' : '（一致）'}`}
                    className={cn(
                      'mono flex h-[22px] w-[26px] items-center justify-center rounded border text-[10px] leading-none',
                      missing
                        ? 'border-dashed border-amber-300/45 bg-amber-400/[0.05] text-amber-300/60'
                        : isDiff
                          ? 'border-rose-400/60 bg-rose-500/25 font-semibold text-rose-100 shadow-[0_0_8px_-2px_rgba(244,63,94,0.6)]'
                          : 'border-white/[0.06] bg-white/[0.03] text-slate-400',
                    )}
                  >
                    {missing ? '··' : g.bytes[i].toString(16).padStart(2, '0').toUpperCase()}
                  </span>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-slate-500">
        <span className="inline-flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm border border-rose-400/60 bg-rose-500/25" /> 存在差异</span>
        <span className="inline-flex items-center gap-1"><span className="inline-block h-2.5 w-2.5 rounded-sm border border-dashed border-amber-300/50 bg-amber-400/5" /> 该组无数据</span>
        {maxLen > SHOW && <span>仅显示前 {SHOW} 个字节位置（共 {maxLen} 个）</span>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 循环节点主体                                                         */
/* ------------------------------------------------------------------ */

export function LoopBody({ rt, live }: { rt: NodeRuntime | undefined; live?: { text?: string; ratio?: number; iteration?: number; total?: number } | null }) {
  const progress = live ?? rt?.progress;
  const iteration = progress?.iteration ?? 0;
  const total = progress?.total;
  const ratio = live?.ratio ?? (total && total > 0 ? Math.min(1, iteration / total) : undefined);
  const outputs = rt?.outputs ?? {};
  const result = outputs.result;
  const iterationsVal = outputs.iterations;
  const history = outputs.history;
  const historyLines = history?.kind === 'string' && history.text ? history.text.split('\n') : [];
  const notes = rt?.notes ?? [];
  return (
    <div className="space-y-2 rounded-lg border border-white/[0.07] bg-slate-950/45 p-2" data-testid="loop-body">
      <div className="space-y-1">
        <div className="flex items-center justify-between text-[10px]">
          <span className={cn('font-medium', live ? 'text-cyan-300' : rt?.status === 'cancelled' ? 'text-rose-300' : 'text-slate-300')}>
            {live ? '正在迭代' : '最近一次迭代状态'}
          </span>
          <span className="mono text-slate-400">
            {iteration > 0 ? `第 ${iteration}${total ? ` / ${total}` : ''} 次迭代` : '尚未开始迭代'}
            {iterationsVal?.kind === 'number' ? ` · 完成 ${String(iterationsVal.value)} 次` : ''}
          </span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
          <div
            className={cn('h-full rounded-full transition-all duration-200', live ? 'animate-shimmer bg-gradient-to-r from-cyan-400 via-sky-300 to-cyan-400' : 'bg-gradient-to-r from-indigo-400 to-cyan-400')}
            style={{ width: `${Math.max(iteration > 0 ? 6 : 0, Math.round((ratio ?? (live ? 0 : 1)) * 100))}%` }}
          />
        </div>
        {live?.text && <div className="mono truncate text-[10px] text-cyan-200/85">{live.text}</div>}
      </div>
      {result && (
        <div className="flex items-start justify-between gap-2 rounded border border-white/[0.05] bg-black/20 px-2 py-1.5">
          <span className="shrink-0 text-[10px] leading-[17px] text-slate-500">结果</span>
          <span className="mono line-clamp-2 min-w-0 select-all break-all text-right text-[10.5px] leading-[17px] text-slate-200">{formatValueShort(result, 14)}</span>
        </div>
      )}
      {historyLines.length > 0 && (
        <div className="nowheel max-h-24 space-y-0.5 overflow-y-auto rounded bg-black/20 p-1.5">
          {historyLines.slice(-6).map((line, i) => (
            <div key={i} className="mono truncate text-[10px] leading-relaxed text-slate-400">
              {line}
            </div>
          ))}
        </div>
      )}
      {notes.length > 0 && <div className="line-clamp-3 border-l-2 border-indigo-400/30 pl-1.5 text-[10px] leading-relaxed text-slate-500">{notes[0]}</div>}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* n8n 风格循环批次主体                                                 */
/* ------------------------------------------------------------------ */

export function BatchLoopBody({ rt, live }: { rt: NodeRuntime | undefined; live?: { text?: string; ratio?: number; iteration?: number; total?: number } | null }) {
  const progress = live ?? rt?.progress;
  const iteration = progress?.iteration ?? 0;
  const total = progress?.total;
  const ratio = live?.ratio ?? (total && total > 0 ? Math.min(1, iteration / total) : undefined);
  const outputs = rt?.outputs ?? {};
  const done = outputs.done;
  const count = outputs.count;
  const lastLoop = outputs.loop;
  const notes = rt?.notes ?? [];
  return (
    <div className="space-y-2 rounded-lg border border-white/[0.07] bg-slate-950/45 p-2" data-testid="batch-loop-body">
      <div className="space-y-1">
        <div className="flex items-center justify-between text-[10px]">
          <span className={cn('font-medium', live ? 'text-cyan-300' : rt?.status === 'cancelled' ? 'text-rose-300' : 'text-slate-300')}>
            {live ? '循环批次执行中' : rt?.status === 'ok' ? '循环批次已完成' : '循环批次状态'}
          </span>
          <span className="mono text-slate-400">
            {iteration > 0 ? `第 ${iteration}${total ? ` / ${total}` : ''} 次循环` : '尚未开始循环'}
            {count?.kind === 'number' ? ` · 共 ${String(count.value)} 次` : ''}
          </span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
          <div
            className={cn('h-full rounded-full transition-all duration-200', live ? 'animate-shimmer bg-gradient-to-r from-cyan-400 via-sky-300 to-cyan-400' : 'bg-gradient-to-r from-indigo-400 to-cyan-400')}
            style={{ width: `${Math.max(iteration > 0 ? 6 : 0, Math.round((ratio ?? (live ? 0 : 1)) * 100))}%` }}
          />
        </div>
        {live?.text && <div className="mono truncate text-[10px] text-cyan-200/85">{live.text}</div>}
      </div>
      {done && (
        <div className="flex items-start justify-between gap-2 rounded border border-white/[0.05] bg-black/20 px-2 py-1.5">
          <span className="shrink-0 text-[10px] leading-[17px] text-slate-500">完成输出</span>
          <span className="mono line-clamp-2 min-w-0 select-all break-all text-right text-[10.5px] leading-[17px] text-emerald-100/90">{formatValueShort(done, 18)}</span>
        </div>
      )}
      {lastLoop && (
        <div className="flex items-start justify-between gap-2 rounded border border-white/[0.05] bg-black/20 px-2 py-1.5">
          <span className="shrink-0 text-[10px] leading-[17px] text-slate-500">最后循环输出</span>
          <span className="mono line-clamp-1 min-w-0 select-all break-all text-right text-[10px] leading-[17px] text-slate-300">{formatValueShort(lastLoop, 10)}</span>
        </div>
      )}
      {notes.length > 0 && <div className="line-clamp-3 border-l-2 border-indigo-400/30 pl-1.5 text-[10px] leading-relaxed text-slate-500">{notes[0]}</div>}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 通用：单值预览                                                        */
/* ------------------------------------------------------------------ */

export function InlineValue({ value }: { value: PortValue | undefined }) {
  if (!value) return <span className="text-slate-600">—</span>;
  return <span className="mono text-slate-300">{formatValueShort(value, 24)}</span>;
}


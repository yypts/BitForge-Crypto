import { useMemo } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Clock3,
  Command,
  Copy,
  MousePointerClick,
  PauseCircle,
  Play,
  Settings2,
  ShieldCheck,
  SkipForward,
  Square,
  Trash2,
} from 'lucide-react';
import type { FlowNode, Params, PortDef, PortValue } from '@/types';
import { CATEGORY_MAP, TYPE_META } from '@/types';
import { getNodeDef } from '@/nodes/registry';
import { findPort, resolveInputs, resolveOutputs, type FieldDef, type NodeDefinition } from '@/nodes/types';
import { useAppStore } from '@/store';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/cn';
import { formatValueDetailed, formatValueShort, valueTypeName } from '@/lib/values';
import { bytesToBase64 } from '@/lib/bytes';
import { parseSubflowTypeId } from '@/lib/subflowRuntime';

/* ------------------------------------------------------------------ */
/* 字段控件                                                             */
/* ------------------------------------------------------------------ */

function FieldControl({
  nodeId,
  def,
  field,
  params,
  overridden,
  onChange,
}: {
  nodeId: string;
  def: NodeDefinition;
  field: FieldDef;
  params: Params;
  overridden?: boolean;
  onChange: (key: string, value: string | number | boolean) => void;
}) {
  const subflows = useAppStore((st) => st.subflows);
  const variables = useAppStore((st) => st.variables);
  const subflowRevision = useAppStore((st) => st.subflowRevision);
  void subflowRevision;
  const id = `field-${nodeId}-${field.key}`;
  const raw = params[field.key] ?? def.defaultParams[field.key] ?? '';
  const isVarNameField =
    (field.key === 'name' && def.type.startsWith('var-')) || field.key === 'whileVariable';
  const varListId = isVarNameField ? `varlist-${nodeId}-${field.key}` : undefined;
  const label = (
    <div className="flex items-center justify-between gap-2">
      <label htmlFor={id} className="block text-[11px] font-medium leading-snug text-slate-300">
        {field.label}
      </label>
      {overridden ? (
        <span className="rounded bg-amber-400/15 px-1.5 py-0.5 text-[9px] font-medium text-amber-300">
          端口覆盖中
        </span>
      ) : field.connectable ? (
        <span className="text-[9px] text-slate-500">可连线</span>
      ) : null}
    </div>
  );
  const hint = field.hint ? <div className="mt-1 text-[10px] leading-relaxed text-slate-500">{field.hint}</div> : null;

  if (field.kind === 'toggle') {
    const checked = raw === true || raw === 'true';
    return (
      <div className="space-y-1">
        <div className="flex items-start justify-between gap-3 rounded-lg border border-white/[0.06] bg-white/[0.025] px-2.5 py-2">
          <label htmlFor={id} className="cursor-pointer select-none text-[11px] font-medium leading-snug text-slate-300">{field.label}</label>
          <Switch id={id} checked={checked} onCheckedChange={(v) => onChange(field.key, v)} label={field.label} />
        </div>
        {hint}
      </div>
    );
  }

  return (
    <div className="space-y-1">
      {label}
      {field.kind === 'select' ? (
        <Select
          id={id}
          options={field.options ?? []}
          value={String(raw)}
          onValueChange={(v) => onChange(field.key, v)}
        />
      ) : field.kind === 'subflow' ? (
        <Select
          id={id}
          options={[
            { value: '', label: subflows.length === 0 ? '（暂无子工作流，请先在“子工作流”面板中封装）' : '（请选择循环体子工作流）' },
            ...subflows.map((sf) => ({ value: sf.id, label: `${sf.name}（${sf.inputs.length} 输入 / ${sf.outputs.length} 输出）` })),
            ...(String(raw) !== '' && !subflows.some((sf) => sf.id === String(raw)) ? [{ value: String(raw), label: `未知或已删除的子工作流：${String(raw)}` }] : []),
          ]}
          value={String(raw)}
          onValueChange={(v) => onChange(field.key, v)}
        />
      ) : field.kind === 'textarea' ? (
        <Textarea
          id={id}
          rows={field.rows ?? 4}
          value={String(raw)}
          placeholder={field.placeholder}
          spellCheck={false}
          className={cn('nowheel', (field.mono || field.key === 'schema') && 'mono text-[11px]')}
          onChange={(e) => onChange(field.key, e.target.value)}
        />
      ) : field.kind === 'number' ? (
        <Input
          id={id}
          type="number"
          value={raw === '' ? '' : String(raw)}
          min={field.min}
          max={field.max}
          step={field.step ?? 1}
          placeholder={field.placeholder}
          className="mono"
          onChange={(e) => {
            const v = e.target.value;
            if (v === '') onChange(field.key, '');
            else {
              const n = Number(v);
              onChange(field.key, Number.isFinite(n) ? n : v);
            }
          }}
        />
      ) : (
        <>
          <Input
            id={id}
            list={varListId}
          type="text"
          value={String(raw)}
          placeholder={field.placeholder}
          spellCheck={false}
          autoComplete="off"
          className={cn(field.mono && 'mono text-[11px]')}
            onChange={(e) => onChange(field.key, e.target.value)}
          />
          {varListId && variables.length > 0 && (
            <datalist id={varListId}>
              {Array.from(new Set(variables.map((v) => v.name))).map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          )}
        </>
      )}
      {hint}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 运行值详细列表                                                       */
/* ------------------------------------------------------------------ */

function ValueList({
  title,
  ports,
  values,
  emptyText,
}: {
  title: string;
  ports: PortDef[];
  values: Record<string, PortValue | undefined> | undefined;
  emptyText: string;
}) {
  const present = ports.filter((p) => values?.[p.id] !== undefined);
  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">{title}</span>
        <span className="mono text-[10px] text-slate-600">{present.length} 项</span>
      </div>
      {present.length === 0 ? (
        <div className="rounded-lg border border-dashed border-white/[0.07] px-2.5 py-2 text-[11px] text-slate-600">{emptyText}</div>
      ) : (
        <div className="space-y-1.5">
          {present.map((p) => {
            const v = values![p.id]!;
            const km = TYPE_META[v.kind];
            const metaNote = v.kind === 'bytes' || v.kind === 'string' ? v.meta?.note : undefined;
            return (
              <div key={p.id} className="overflow-hidden rounded-lg border border-white/[0.06] bg-slate-950/45">
                <div className="flex items-center justify-between gap-2 border-b border-white/[0.05] px-2.5 py-1.5">
                  <span className="truncate text-[11px] font-medium text-slate-300">{p.label}</span>
                  <span
                    className="shrink-0 rounded border px-1.5 py-0.5 text-[9px] leading-none"
                    style={{ color: km.color, backgroundColor: km.bg, borderColor: km.border }}
                  >
                    {km.label}
                  </span>
                </div>
                <pre className="mono max-h-32 select-all overflow-auto whitespace-pre-wrap break-all px-2.5 py-1.5 text-[10.5px] leading-relaxed text-slate-300">
                  {formatValueDetailed(v, 1200)}
                </pre>
                {metaNote && (
                  <div className="border-t border-amber-400/15 bg-amber-400/[0.06] px-2.5 py-1.5 text-[10px] leading-relaxed text-amber-200/80">
                    {metaNote}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 空选中 / 多选时的面板                                                 */
/* ------------------------------------------------------------------ */

function EmptyInspector() {
  const nodes = useAppStore((s) => s.nodes);
  const edges = useAppStore((s) => s.edges);
  const autoRun = useAppStore((s) => s.autoRun);
  return (
    <div className="space-y-4 p-3.5">
      <div className="grid grid-cols-3 gap-2">
        {[
          { label: '节点', value: nodes.length, color: 'text-cyan-300' },
          { label: '连线', value: edges.length, color: 'text-violet-300' },
          { label: '自动运行', value: autoRun ? '开' : '关', color: autoRun ? 'text-emerald-300' : 'text-amber-300' },
        ].map((s) => (
          <div key={s.label} className="rounded-lg border border-white/[0.06] bg-white/[0.025] px-2.5 py-2 text-center">
            <div className={cn('mono text-lg font-bold leading-none', s.color)}>{s.value}</div>
            <div className="mt-1 text-[10px] text-slate-500">{s.label}</div>
          </div>
        ))}
      </div>
      <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] p-3">
        <div className="flex items-center gap-2 text-xs font-semibold text-slate-200">
          <MousePointerClick className="h-3.5 w-3.5 text-cyan-300" /> 选择一个节点以配置参数
        </div>
        <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500">
          点击画布中的节点，这里会显示它的参数表单、输入输出端口与最近一次运行结果。修改任意参数或连线后，开启自动运行时会实时重新执行整个工作流。
        </p>
      </div>
      <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] p-3">
        <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-slate-200">
          <Command className="h-3.5 w-3.5 text-violet-300" /> 快捷键
        </div>
        <div className="space-y-1.5 text-[11px]">
          {[
            ['Shift + 拖拽画布', '框选多个节点'],
            ['Ctrl / ⌘ + C / V', '复制 / 粘贴选中的节点与内部连线'],
            ['Ctrl / ⌘ + Z', '撤销（Shift + Z 或 Ctrl + Y 重做）'],
            ['Delete / Backspace', '删除选中的节点或连线'],
            ['Ctrl / ⌘ + Enter', '立即运行整个工作流'],
            ['滚轮', '缩放画布'],
          ].map(([k, v]) => (
            <div key={k} className="flex items-center justify-between gap-2">
              <span className="mono rounded border border-white/[0.07] bg-black/25 px-1.5 py-0.5 text-[10px] text-slate-300">{k}</span>
              <span className="text-right text-slate-500">{v}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="flex items-start gap-2 rounded-xl border border-emerald-400/15 bg-emerald-400/[0.05] p-3">
        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
        <div className="text-[11px] leading-relaxed text-emerald-100/75">
          <span className="font-medium text-emerald-200">100% 本地计算</span>：位运算、加解密、压缩与解析全部在浏览器内完成，不发送任何网络请求，也不会将数据写入服务器。
        </div>
      </div>
    </div>
  );
}

function MultiInspector({ selected }: { selected: FlowNode[] }) {
  const copySelected = useAppStore((s) => s.copySelected);
  const deleteSelected = useAppStore((s) => s.deleteSelected);
  const focusNode = useAppStore((s) => s.focusNode);
  return (
    <div className="space-y-3 p-3.5">
      <div className="rounded-xl border border-cyan-400/20 bg-cyan-400/[0.05] px-3 py-2.5 text-[11px] leading-relaxed text-cyan-100/80">
        已选中 <span className="mono font-bold text-cyan-200">{selected.length}</span> 个节点。可整体拖动、复制、粘贴或删除；复制时节点之间的连线会一并保留。
      </div>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" className="flex-1" onClick={() => copySelected()}>
          <Copy className="h-3.5 w-3.5" /> 复制选中
        </Button>
        <Button size="sm" variant="danger" className="flex-1" onClick={() => deleteSelected()}>
          <Trash2 className="h-3.5 w-3.5" /> 删除选中
        </Button>
      </div>
      <div className="space-y-1">
        {selected.map((n) => {
          const def = getNodeDef(n.data.typeId);
          const cat = def ? CATEGORY_MAP[def.category] : null;
          return (
            <button
              key={n.id}
              type="button"
              onClick={() => focusNode(n.id)}
              className="flex w-full items-center gap-2 rounded-lg border border-white/[0.06] bg-white/[0.025] px-2.5 py-2 text-left hover:bg-white/[0.05]"
            >
              <span className="h-2 w-2 rounded-full" style={{ background: cat?.color ?? '#64748b' }} />
              <span className="min-w-0 flex-1 truncate text-[11px] text-slate-200">{n.data.label || def?.title || n.data.typeId}</span>
              <span className="mono text-[10px] text-slate-600">仅选此节点</span>
            </button>
          );
        })}
      </div>
      <div className="text-[10px] leading-relaxed text-slate-500">提示：点击列表中的某个节点可切换为只选中它，从而编辑其参数。</div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 属性面板                                                             */
/* ------------------------------------------------------------------ */

export function Inspector() {
  const nodes = useAppStore((s) => s.nodes);
  const runtime = useAppStore((s) => s.runtime);
  const needsRun = useAppStore((s) => s.needsRun);
  const running = useAppStore((s) => s.running);
  const updateParam = useAppStore((s) => s.updateParam);
  const updateNodeLabel = useAppStore((s) => s.updateNodeLabel);
  const deleteNode = useAppStore((s) => s.deleteNode);
  const resumeBreakpoint = useAppStore((s) => s.resumeBreakpoint);
  const runProgress = useAppStore((s) => s.runProgress);
  const enterSubflowEditor = useAppStore((s) => s.enterSubflowEditor);
  const openModal = useAppStore((s) => s.openModal);
  useAppStore((s) => s.subflowRevision);

  const selected = useMemo(() => nodes.filter((n) => n.selected), [nodes]);
  const node = selected.length === 1 ? selected[0] : null;
  const def = node ? getNodeDef(node.data.typeId) : undefined;
  const params = useMemo<Params>(() => (def ? { ...def.defaultParams, ...(node?.data.params ?? {}) } : {}), [def, node]);
  const inputs = useMemo(() => (def ? resolveInputs(def, params) : []), [def, params]);
  const outputs = useMemo(() => (def ? resolveOutputs(def, params) : []), [def, params]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-white/[0.06] px-3.5">
        <div className="flex items-center gap-2">
          <Settings2 className="h-3.5 w-3.5 text-cyan-300" />
          <span className="text-xs font-semibold tracking-wide text-slate-200">属性配置</span>
        </div>
        {node && def && (
          <span className="mono truncate pl-2 text-[10px] text-slate-600">{def.type}</span>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {!node && selected.length === 0 && <EmptyInspector />}
        {!node && selected.length > 1 && <MultiInspector selected={selected} />}
        {node && def && (() => {
          const cat = CATEGORY_MAP[def.category];
          const Icon = def.icon;
          const rt = runtime[node.id];
          const title = node.data.label || def.title;
          const visibleFields = def.fields.filter((f) => !f.showIf || f.showIf(params));
          const statusStale = needsRun && !running && rt?.status === 'ok';
          return (
            <div className="space-y-4 p-3.5" data-testid="inspector-node">
              {/* 节点标题 */}
              <div className="flex items-start gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl" style={{ backgroundColor: cat.soft, color: cat.color }}>
                  <Icon className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold leading-tight text-slate-100">{title}</div>
                  <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-slate-500">
                    <span style={{ color: cat.color }}>{cat.label}</span>
                    <span>·</span>
                    <span className="truncate">{def.title}</span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => deleteNode(node.id)}
                  className="shrink-0 rounded-md p-1.5 text-slate-500 transition hover:bg-rose-500/15 hover:text-rose-300"
                  title="删除节点（可撤销）"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <p className="text-[11px] leading-relaxed text-slate-400">{def.description}</p>

              {/* 自定义节点名称 */}
              <div className="space-y-1">
                <label htmlFor={`node-label-${node.id}`} className="block text-[10px] font-medium text-slate-500">
                  节点显示名称（可选）
                </label>
                <Input
                  id={`node-label-${node.id}`}
                  value={node.data.label ?? ''}
                  placeholder={def.title}
                  onChange={(e) => updateNodeLabel(node.id, e.target.value)}
                />
              </div>

              {/* 二进制文件选择按钮 */}
              {def.type === 'file-input' && (
                <div className="rounded-xl border border-cyan-400/20 bg-cyan-400/[0.06] p-2.5">
                  <label className="flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-cyan-400/30 bg-cyan-400/15 px-3 py-1.5 text-xs font-medium text-cyan-200 transition hover:bg-cyan-400/25">
                    <span>选择本地二进制文件…</span>
                    <input
                      type="file"
                      className="hidden"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (!file) return;
                        if (file.size > 8 * 1024 * 1024) {
                          useAppStore.getState().notify('error', '文件超过 8 MB 限制');
                          return;
                        }
                        const buf = new Uint8Array(await file.arrayBuffer());
                        updateParam(node.id, 'fileName', file.name);
                        updateParam(node.id, 'dataBase64', bytesToBase64(buf, false, true));
                      }}
                    />
                  </label>
                </div>
              )}

              {/* 输出显示原始字节下载 */}
              {def.type === 'output-display' && rt?.inputs?.in?.kind === 'bytes' && (
                <Button
                  size="sm"
                  variant="outline"
                  className="w-full"
                  onClick={() => {
                    const bytes = rt.inputs?.in?.kind === 'bytes' ? rt.inputs.in.bytes : null;
                    if (!bytes) return;
                    const copy = new Uint8Array(bytes.length);
                    copy.set(bytes);
                    const blob = new Blob([copy], { type: 'application/octet-stream' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `${(node.data.label || 'output').replace(/[^\w.-]/g, '_')}.bin`;
                    a.click();
                    URL.revokeObjectURL(url);
                  }}
                >
                  下载原始字节 (.bin)
                </Button>
              )}

              {/* 子工作流节点快捷操作 */}
              {def.category === 'subflow' && parseSubflowTypeId(def.type) && (
                <div className="flex gap-2 rounded-xl border border-indigo-400/20 bg-indigo-400/[0.06] p-2.5">
                  <Button size="sm" variant="default" className="flex-1" onClick={() => enterSubflowEditor(parseSubflowTypeId(def.type)!)}>
                    进入内部编辑
                  </Button>
                  <Button size="sm" variant="outline" className="flex-1" onClick={() => openModal({ type: 'subflows' })}>
                    端口设置
                  </Button>
                </div>
              )}

              {/* 实时运行进度 */}
              {running && runProgress && runProgress.nodeId === node.id && (
                <div className="space-y-1.5 rounded-xl border border-cyan-400/25 bg-cyan-400/[0.06] p-3" data-testid="inspector-progress">
                  <div className="flex items-center justify-between gap-2 text-[11px] text-cyan-200">
                    <span className="inline-flex items-center gap-1 font-medium">
                      <Clock3 className="h-3.5 w-3.5 animate-pulse" /> 正在执行{runProgress.iteration ? `第 ${runProgress.iteration}${runProgress.total ? ` / ${runProgress.total}` : ''} 次迭代` : ''}…
                    </span>
                    {runProgress.ratio !== undefined && <span className="mono">{Math.round(Math.max(0, Math.min(1, runProgress.ratio)) * 100)}%</span>}
                  </div>
                  {runProgress.ratio !== undefined && (
                    <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
                      <div className="animate-shimmer h-full rounded-full bg-gradient-to-r from-cyan-400 via-sky-300 to-cyan-400" style={{ width: `${Math.max(3, Math.round(Math.max(0, Math.min(1, runProgress.ratio)) * 100))}%` }} />
                    </div>
                  )}
                  {runProgress.text && <div className="mono break-all text-[10px] leading-relaxed text-cyan-100/80">{runProgress.text}</div>}
                </div>
              )}

              {/* 断点暂停提示 */}
              {rt?.status === 'paused' && (
                <div className="space-y-2 rounded-xl border border-amber-400/30 bg-amber-400/[0.08] p-3">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-200">
                    <PauseCircle className="h-4 w-4" /> 断点暂停中
                  </div>
                  <div className="text-[11px] leading-relaxed text-amber-100/75">当前数据已停在此节点，下游节点处于“已跳过”状态。点击下方按钮放行后，工作流会继续执行。</div>
                  <div className="mono select-all rounded-md border border-amber-400/20 bg-black/25 px-2 py-1.5 text-[11px] break-all text-amber-50">
                    {formatValueShort(rt.inputs?.in, 24)}
                  </div>
                  <Button size="sm" variant="default" onClick={() => resumeBreakpoint(node.id)}>
                    <Play className="h-3.5 w-3.5" /> 继续执行
                  </Button>
                </div>
              )}

              {/* 参数表单 */}
              <section className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">节点参数</h3>
                  <span className="mono text-[10px] text-slate-600">{visibleFields.length} 项</span>
                </div>
                {visibleFields.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-white/[0.07] bg-white/[0.02] px-3 py-2.5 text-[11px] leading-relaxed text-slate-500">
                    {def.category === 'subflow' ? '子工作流节点没有参数；其对外端口由子工作流定义决定，可在“端口设置”中编辑。' : '该节点没有可配置参数，连接输入端口后即可自动计算。'}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {visibleFields.map((f) => (
                      <FieldControl
                        key={f.key}
                        nodeId={node.id}
                        def={def}
                        field={f}
                        params={params}
                        onChange={(key, value) => updateParam(node.id, key, value)}
                      />
                    ))}
                  </div>
                )}
              </section>

              {/* 端口概览 */}
              <section className="grid grid-cols-2 gap-2">
                <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] p-2.5">
                  <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">输入端口</div>
                  {inputs.length === 0 ? (
                    <div className="text-[10px] text-slate-600">无</div>
                  ) : (
                    <div className="space-y-1">
                      {inputs.map((p) => (
                        <div key={p.id} className="flex items-center gap-1.5 text-[10px] text-slate-400" title={p.description}>
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: TYPE_META[p.type].color }} />
                          <span className="truncate">{p.label}</span>
                          {p.optional && <span className="ml-auto shrink-0 text-slate-600">可选</span>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] p-2.5">
                  <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">输出端口</div>
                  {outputs.length === 0 ? (
                    <div className="text-[10px] text-slate-600">无（终点节点）</div>
                  ) : (
                    <div className="space-y-1">
                      {outputs.map((p) => (
                        <div key={p.id} className="flex items-center gap-1.5 text-[10px] text-slate-400" title={p.description}>
                          <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: TYPE_META[p.type].color }} />
                          <span className="truncate">{p.label}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </section>

              {/* 运行结果 */}
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">最近一次运行</h3>
                  <span className="flex items-center gap-1.5 text-[10px]">
                    {running ? (
                      <span className="inline-flex items-center gap-1 text-cyan-300">
                        <Clock3 className="h-3 w-3 animate-pulse" /> 运行中…
                      </span>
                    ) : statusStale ? (
                      <span className="inline-flex items-center gap-1 text-amber-300">
                        <Clock3 className="h-3 w-3" /> 待更新
                      </span>
                    ) : rt?.status === 'ok' ? (
                      <span className="inline-flex items-center gap-1 text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" /> 成功
                      </span>
                    ) : rt?.status === 'error' ? (
                      <span className="inline-flex items-center gap-1 text-rose-300">
                        <AlertTriangle className="h-3 w-3" /> 错误
                      </span>
                    ) : rt?.status === 'paused' ? (
                      <span className="inline-flex items-center gap-1 text-amber-300">
                        <PauseCircle className="h-3 w-3" /> 已暂停
                      </span>
                    ) : rt?.status === 'skipped' ? (
                      <span className="inline-flex items-center gap-1 text-slate-400">
                        <SkipForward className="h-3 w-3" /> 已跳过
                      </span>
                    ) : rt?.status === 'cancelled' ? (
                      <span className="inline-flex items-center gap-1 text-rose-300">
                        <Square className="h-2.5 w-2.5 fill-current" /> 已中断
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-slate-500">
                        <Circle className="h-2.5 w-2.5" /> 尚未运行
                      </span>
                    )}
                    {rt?.durationMs !== undefined && rt.status !== 'idle' && (
                      <span className="mono text-slate-600">{rt.durationMs < 1 ? '<1' : rt.durationMs.toFixed(0)} ms</span>
                    )}
                  </span>
                </div>

                {!rt && (
                  <div className="rounded-lg border border-dashed border-white/[0.07] bg-white/[0.02] px-3 py-2.5 text-[11px] leading-relaxed text-slate-500">
                    该节点尚未执行。开启自动运行或点击顶部“运行”按钮后会显示输入与输出详情。
                  </div>
                )}
                {rt?.status === 'error' && (
                  <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-[11px] leading-relaxed text-rose-200">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                    <span className="break-words">{rt.error}</span>
                  </div>
                )}
                {rt?.status === 'cancelled' && (
                  <div className="flex items-start gap-2 rounded-lg border border-rose-400/30 bg-rose-500/10 px-2.5 py-2 text-[11px] leading-relaxed text-rose-100/90">
                    <Square className="mt-0.5 h-3.5 w-3.5 shrink-0 fill-current text-rose-300" />
                    <span className="break-words">{rt.error ?? '执行已被用户中断'}；如已返回部分输出，下方“输出”中会显示中断前的结果。</span>
                  </div>
                )}
                {rt?.status === 'skipped' && (
                  <div className="flex items-start gap-2 rounded-lg border border-white/[0.07] bg-white/[0.025] px-2.5 py-2 text-[11px] leading-relaxed text-slate-400">
                    <SkipForward className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span className="break-words">{rt.skipReason}</span>
                  </div>
                )}
                {rt?.notes && rt.notes.length > 0 && rt.status === 'ok' && (
                  <div className="space-y-1 rounded-lg border border-amber-400/15 bg-amber-400/[0.05] px-2.5 py-2">
                    {rt.notes.map((n, i) => (
                      <div key={i} className="mono whitespace-pre-wrap break-all text-[10.5px] leading-relaxed text-amber-100/80">{n}</div>
                    ))}
                  </div>
                )}
                {rt && rt.status !== 'idle' && (
                  <>
                    <ValueList title="输入" ports={inputs} values={rt.inputs} emptyText="该节点没有输入端口" />
                    <ValueList title="输出" ports={outputs} values={rt.outputs} emptyText="没有输出数据（或该端口为终点/可视化节点）" />
                  </>
                )}
              </section>

              <div className="pb-1 pt-1">
                <Button size="sm" variant="danger" className="w-full" onClick={() => deleteNode(node.id)}>
                  <Trash2 className="h-3.5 w-3.5" /> 删除此节点
                </Button>
              </div>
            </div>
          );
        })()}
      </div>
    </div>
  );
}

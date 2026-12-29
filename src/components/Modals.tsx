import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Boxes,
  Check,
  Info,
  PackagePlus,
  Pencil,
  Plus,
  Save,
  Trash2,
  Variable,
  X,
} from 'lucide-react';
import type { FlowNode, SubflowDef, SubflowPort, VariableDef, VariableScope, VariableType } from '@/types';
import { CATEGORY_MAP, TYPE_META } from '@/types';
import { getNodeDef } from '@/nodes/registry';
import { findPort, resolveInputs, resolveOutputs } from '@/nodes/types';
import { mergedParams } from '@/lib/engine';
import { formatValueShort } from '@/lib/values';
import { variableTypeLabel } from '@/lib/variables';
import { useAppStore, type ActiveModal } from '@/store';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { cn } from '@/lib/cn';

/* ------------------------------------------------------------------ */
/* 子工作流编辑提示条                                                   */
/* ------------------------------------------------------------------ */

export function SubflowEditBanner() {
  const editingId = useAppStore((s) => s.editingSubflowId);
  const editorStack = useAppStore((s) => s.editorStack);
  const subflows = useAppStore((s) => s.subflows);
  const exitSubflowEditor = useAppStore((s) => s.exitSubflowEditor);
  const openModal = useAppStore((s) => s.openModal);
  if (!editingId) return null;
  const nameOf = (id: string | null) => (id ? subflows.find((s) => s.id === id)?.name ?? id : '主画布');
  const path = ['主画布', ...editorStack.map((f) => f.editingSubflowId).filter((x): x is string => Boolean(x)).map(nameOf), nameOf(editingId)];
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-indigo-400/25 bg-indigo-500/[0.10] px-3 py-1.5 text-[11px] text-indigo-100">
      <span className="inline-flex items-center gap-1.5 font-semibold text-indigo-200">
        <Boxes className="h-3.5 w-3.5" /> 正在独立编辑子工作流
      </span>
      <span className="flex flex-wrap items-center gap-1 text-indigo-100/80">
        {path.map((p, i) => (
          <span key={i} className="inline-flex items-center gap-1">
            {i > 0 && <span className="text-indigo-300/60">›</span>}
            <span className={cn(i === path.length - 1 && 'rounded bg-indigo-400/20 px-1.5 py-0.5 font-semibold text-white')}>{p}</span>
          </span>
        ))}
      </span>
      <span className="hidden text-[10px] text-indigo-200/65 xl:inline">
        修改会自动保存到子工作流定义并同步到所有引用处；外部只暴露已定义的端口，内部可继续嵌套子工作流。独立编辑时若内部依赖外部输入端口，运行会提示缺少输入，属正常现象（被外部调用时由子工作流节点注入）。
      </span>
      <div className="ml-auto flex items-center gap-1.5">
        <Button size="xs" variant="outline" onClick={() => openModal({ type: 'subflows' })}>
          <Pencil className="h-3 w-3" /> 端口设置
        </Button>
        <Button size="xs" variant="default" onClick={() => exitSubflowEditor()} data-testid="exit-subflow-editor">
          <ArrowLeft className="h-3 w-3" /> 保存并返回{editorStack.length > 1 ? '上一层' : '主画布'}
        </Button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 弹窗外壳                                                             */
/* ------------------------------------------------------------------ */

function ModalShell({
  title,
  subtitle,
  icon,
  onClose,
  children,
  footer,
  width = 'max-w-3xl',
}: {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: string;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      data-testid="modal-backdrop"
    >
      <div className={cn('animate-fade-in flex max-h-[88vh] w-full flex-col overflow-hidden rounded-2xl border border-white/[0.10] bg-[#0a1220] shadow-2xl shadow-black/70', width)} role="dialog" aria-modal="true">
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-white/[0.07] px-4 py-3">
          <div className="flex min-w-0 items-start gap-2.5">
            {icon && <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-cyan-400/10 text-cyan-300">{icon}</div>}
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold text-slate-100">{title}</div>
              {subtitle && <div className="mt-0.5 text-[11px] leading-relaxed text-slate-500">{subtitle}</div>}
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded-md p-1 text-slate-500 transition hover:bg-white/10 hover:text-white" aria-label="关闭弹窗">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">{children}</div>
        {footer && <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-white/[0.07] px-4 py-3">{footer}</div>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 变量管理弹窗                                                         */
/* ------------------------------------------------------------------ */

const VAR_TYPE_OPTIONS = [
  { value: 'string', label: '字符串' },
  { value: 'number', label: '数字' },
  { value: 'bytes', label: '字节数组（Hex）' },
  { value: 'boolean', label: '布尔值' },
];
const VAR_SCOPE_OPTIONS = [
  { value: 'global', label: '全局变量' },
  { value: 'local', label: '局部变量（运行顶层）' },
];

function VariablesModal({ onClose }: { onClose: () => void }) {
  const variables = useAppStore((s) => s.variables);
  const runtimeVariables = useAppStore((s) => s.runtimeVariables);
  const setVariables = useAppStore((s) => s.setVariables);
  const [draft, setDraft] = useState<VariableDef[]>(() => variables.map((v) => ({ ...v })));
  const update = (idx: number, patch: Partial<VariableDef>) => setDraft((list) => list.map((v, i) => (i === idx ? { ...v, ...patch } : v)));
  const add = () => {
    let n = draft.length + 1;
    const names = new Set(draft.map((v) => `${v.scope}:${v.name}`));
    while (names.has(`global:var${n}`)) n++;
    setDraft((list) => [...list, { name: `var${n}`, type: 'number', scope: 'global', value: '0' }]);
  };
  const save = () => {
    if (setVariables(draft)) onClose();
  };
  const runtimeEntries = [
    ...Object.entries(runtimeVariables.global).map(([name, v]) => ({ scope: '全局', name, v, scopeKey: 'global' as const })),
    ...Object.entries(runtimeVariables.local).map(([name, v]) => ({ scope: '顶层局部', name, v, scopeKey: 'local' as const })),
  ];
  return (
    <ModalShell
      title="工作流变量定义"
      subtitle="定义运行开始时初始化的全局 / 顶层局部变量；循环体与子工作流内的局部帧相互隔离。修改保存后会自动触发依赖这些变量的节点重新计算。"
      icon={<Variable className="h-4 w-4" />}
      onClose={onClose}
      footer={
        <>
          <Button variant="outline" size="sm" onClick={add}>
            <Plus className="h-3.5 w-3.5" /> 添加变量
          </Button>
          <div className="flex-1" />
          <Button variant="ghost" size="sm" onClick={onClose}>取消</Button>
          <Button variant="default" size="sm" onClick={save}>
            <Save className="h-3.5 w-3.5" /> 保存并应用（{draft.length} 个变量）
          </Button>
        </>
      }
    >
      {draft.length === 0 ? (
        <div className="rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-8 text-center text-xs leading-relaxed text-slate-500">
          还没有变量定义。点击左下角“添加变量”创建初始变量，也可以在画布中直接使用“变量设置 / 变量运算”节点自动创建变量。
        </div>
      ) : (
        <div className="space-y-2">
          <div className="hidden grid-cols-[130px_150px_150px_1fr_32px] gap-2 px-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500 lg:grid">
            <span>变量名</span>
            <span>类型</span>
            <span>作用域</span>
            <span>初始值</span>
            <span />
          </div>
          {draft.map((v, i) => (
            <div key={i} className="grid grid-cols-1 gap-2 rounded-xl border border-white/[0.06] bg-white/[0.025] p-2.5 lg:grid-cols-[130px_150px_150px_1fr_32px] lg:items-center lg:rounded-lg lg:border-transparent lg:bg-transparent lg:p-0">
              <Input value={v.name} placeholder="变量名" className="mono" onChange={(e) => update(i, { name: e.target.value })} data-testid={`var-name-${i}`} />
              <Select options={VAR_TYPE_OPTIONS} value={v.type} onValueChange={(val) => update(i, { type: val as VariableType })} />
              <Select options={VAR_SCOPE_OPTIONS} value={v.scope} onValueChange={(val) => update(i, { scope: val as VariableScope })} />
              <Input
                value={v.value}
                placeholder={v.type === 'bytes' ? 'Hex，例如 DE AD BE EF' : v.type === 'boolean' ? 'true / false' : v.type === 'number' ? '例如 0 或 0x10' : '文本'}
                className="mono"
                onChange={(e) => update(i, { value: e.target.value })}
                data-testid={`var-value-${i}`}
              />
              <button
                type="button"
                onClick={() => setDraft((list) => list.filter((_, idx) => idx !== i))}
                className="justify-self-end rounded-md p-1.5 text-slate-500 transition hover:bg-rose-500/15 hover:text-rose-300"
                title="删除此变量定义"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="mt-4">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">最近一次运行后的变量值</span>
          <span className="text-[10px] text-slate-600">全局变量 + 顶层局部变量；循环迭代 / 子工作流内部局部帧不在此显示</span>
        </div>
        {runtimeEntries.length === 0 ? (
          <div className="rounded-lg border border-dashed border-white/[0.07] px-3 py-3 text-[11px] text-slate-600">尚未运行，或运行后没有变量值。</div>
        ) : (
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {runtimeEntries.map((e) => (
              <div key={`${e.scopeKey}:${e.name}`} className="flex items-start gap-2 rounded-lg border border-white/[0.06] bg-black/20 px-2.5 py-1.5">
                <span className="mt-[1px] shrink-0 rounded bg-white/[0.06] px-1.5 py-0.5 text-[9px] text-slate-400">{e.scope}</span>
                <span className="mono shrink-0 text-[11px] font-medium text-slate-200">{e.name}</span>
                <span className="mono min-w-0 flex-1 break-all text-right text-[10.5px] text-emerald-200/90">{formatValueShort(e.v, 20)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </ModalShell>
  );
}

/* ------------------------------------------------------------------ */
/* 子工作流管理 / 端口编辑弹窗                                           */
/* ------------------------------------------------------------------ */

function nodeDisplayName(n: FlowNode): string {
  const def = getNodeDef(n.data.typeId);
  return n.data.label || def?.title || n.data.typeId;
}

function PortEditor({
  kind,
  ports,
  nodes,
  onChange,
}: {
  kind: 'inputs' | 'outputs';
  ports: SubflowPort[];
  nodes: FlowNode[];
  onChange: (ports: SubflowPort[]) => void;
}) {
  const dir = kind === 'inputs' ? 'in' : 'out';
  const portListOf = (nodeId: string): { id: string; label: string; type: SubflowPort['type'] }[] => {
    const node = nodes.find((n) => n.id === nodeId);
    if (!node) return [];
    const def = getNodeDef(node.data.typeId);
    if (!def) return [];
    const params = mergedParams(def, node.data.params);
    return dir === 'in' ? resolveInputs(def, params) : resolveOutputs(def, params);
  };
  const updatePort = (idx: number, patch: Partial<SubflowPort>) => {
    const cur = ports[idx];
    const next = ports.map((p, i) => (i === idx ? { ...p, ...patch } : p));
    if (patch.internalNodeId !== undefined || patch.internalHandle !== undefined) {
      const nodeId = patch.internalNodeId ?? cur.internalNodeId;
      const list = portListOf(nodeId);
      let handle = patch.internalHandle ?? cur.internalHandle;
      let port = list.find((p) => p.id === handle);
      if (!port) {
        port = list[0];
        handle = port?.id ?? '';
      }
      next[idx] = { ...next[idx], internalNodeId: nodeId, internalHandle: handle, type: port?.type ?? 'any' };
    }
    onChange(next);
  };
  const add = () => {
    const ids = new Set([...ports.map((p) => p.id)]);
    let n = ports.length + 1;
    let id = `${dir}${n}`;
    while (ids.has(id)) {
      n++;
      id = `${dir}${n}`;
    }
    const nodeWithPorts = nodes.find((node) => portListOf(node.id).length > 0) ?? nodes[0];
    const list = nodeWithPorts ? portListOf(nodeWithPorts.id) : [];
    if (!nodeWithPorts || list.length === 0) {
      onChange([...ports, { id, label: id, type: 'any', internalNodeId: nodeWithPorts?.id ?? '', internalHandle: '' }]);
      return;
    }
    onChange([
      ...ports,
      {
        id,
        label: `${nodeDisplayName(nodeWithPorts)}·${list[0].label}`,
        type: list[0].type,
        internalNodeId: nodeWithPorts.id,
        internalHandle: list[0].id,
      },
    ]);
  };
  const meta = TYPE_META;
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          {kind === 'inputs' ? `输入端口（外部 → 内部节点输入）` : `输出端口（内部节点输出 → 外部）`}
          <span className="mono ml-1.5 font-normal text-slate-600">{ports.length}</span>
        </div>
        <Button size="xs" variant="outline" onClick={add} data-testid={`add-port-${kind}`}>
          <Plus className="h-3 w-3" /> 添加{kind === 'inputs' ? '输入' : '输出'}端口
        </Button>
      </div>
      {ports.length === 0 ? (
        <div className="rounded-lg border border-dashed border-white/[0.07] px-3 py-2.5 text-[11px] text-slate-600">
          {kind === 'inputs' ? '没有输入端口：子工作流节点将不接收外部输入。' : '没有输出端口：子工作流节点将没有对外输出（作为循环体时至少需要 1 个输出）。'}
        </div>
      ) : (
        <div className="space-y-1.5">
          {ports.map((p, i) => {
            const handleList = portListOf(p.internalNodeId);
            return (
              <div key={i} className="grid grid-cols-12 items-center gap-1.5 rounded-lg border border-white/[0.06] bg-white/[0.025] p-2">
                <Input className="mono col-span-12 sm:col-span-2" value={p.id} placeholder="端口 id" title="端口 id（字母 / 数字 / 下划线）" onChange={(e) => updatePort(i, { id: e.target.value })} data-testid={`port-id-${kind}-${i}`} />
                <Input className="col-span-12 sm:col-span-2" value={p.label} placeholder="显示名称" onChange={(e) => updatePort(i, { label: e.target.value })} data-testid={`port-label-${kind}-${i}`} />
                <Select
                  className="col-span-12 sm:col-span-3"
                  value={p.internalNodeId}
                  options={nodes.map((n) => ({ value: n.id, label: `${nodeDisplayName(n)} (${n.id})` }))}
                  onValueChange={(v) => updatePort(i, { internalNodeId: v })}
                  data-testid={`port-node-${kind}-${i}`}
                />
                <Select
                  className="col-span-12 sm:col-span-3"
                  value={p.internalHandle}
                  options={
                    handleList.length > 0
                      ? handleList.map((h) => ({ value: h.id, label: `${h.label} · ${meta[h.type].label}` }))
                      : [{ value: p.internalHandle, label: p.internalHandle ? `${p.internalHandle}（端口不存在）` : '（该节点无可用端口）' }]
                  }
                  onValueChange={(v) => updatePort(i, { internalHandle: v })}
                  data-testid={`port-handle-${kind}-${i}`}
                />
                <div className="col-span-10 flex items-center gap-1.5 sm:col-span-1">
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: meta[p.type].color }} title={`类型：${meta[p.type].label}`} />
                  <span className="hidden text-[10px] xl:inline" style={{ color: meta[p.type].color }}>{meta[p.type].label}</span>
                </div>
                <button
                  type="button"
                  onClick={() => onChange(ports.filter((_, idx) => idx !== i))}
                  className="col-span-2 justify-self-end rounded-md p-1 text-slate-500 transition hover:bg-rose-500/15 hover:text-rose-300 sm:col-span-1"
                  title="删除此端口"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function SubflowsModal({ onClose }: { onClose: () => void }) {
  const subflows = useAppStore((s) => s.subflows);
  const nodes = useAppStore((s) => s.nodes);
  const selectedCount = useAppStore((s) => s.nodes.filter((n) => n.selected).length);
  const updateSubflow = useAppStore((s) => s.updateSubflow);
  const deleteSubflow = useAppStore((s) => s.deleteSubflow);
  const enterSubflowEditor = useAppStore((s) => s.enterSubflowEditor);
  const openModal = useAppStore((s) => s.openModal);
  const notify = useAppStore((s) => s.notify);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ name: string; description: string; inputs: SubflowPort[]; outputs: SubflowPort[] } | null>(null);

  const editing = editingId ? subflows.find((s) => s.id === editingId) : undefined;
  const startEdit = (sf: SubflowDef) => {
    setEditingId(sf.id);
    setDraft({
      name: sf.name,
      description: sf.description ?? '',
      inputs: sf.inputs.map((p) => ({ ...p })),
      outputs: sf.outputs.map((p) => ({ ...p })),
    });
  };
  const save = () => {
    if (!editingId || !draft) return;
    if (updateSubflow(editingId, draft)) {
      setEditingId(null);
      setDraft(null);
    }
  };

  if (editingId && editing && draft) {
    return (
      <ModalShell
        title={`编辑子工作流：${editing.name}`}
        subtitle="定义对外暴露的输入 / 输出端口：每个端口映射到内部某个节点的端口；类型由映射的内部端口自动决定，外部只能看到这些端口。"
        icon={<Pencil className="h-4 w-4" />}
        onClose={onClose}
        width="max-w-4xl"
        footer={
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setEditingId(null);
                setDraft(null);
              }}
            >
              取消
            </Button>
            <Button variant="default" size="sm" onClick={save} data-testid="save-subflow-edit">
              <Save className="h-3.5 w-3.5" /> 保存端口与名称
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-300">子工作流名称</label>
              <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} data-testid="sf-edit-name" />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium text-slate-300">说明（可选）</label>
              <Input value={draft.description} placeholder="将显示在节点库与节点描述中" onChange={(e) => setDraft({ ...draft, description: e.target.value })} data-testid="sf-edit-desc" />
            </div>
          </div>
          {editing.nodes.length === 0 ? (
            <div className="rounded-lg border border-dashed border-amber-400/25 bg-amber-400/[0.05] px-3 py-3 text-[11px] leading-relaxed text-amber-200/80">
              该子工作流内部还没有节点。请先保存并点击“编辑内部”添加节点，再回来定义端口映射。
            </div>
          ) : (
            <>
              <PortEditor kind="inputs" ports={draft.inputs} nodes={editing.nodes} onChange={(inputs) => setDraft({ ...draft, inputs })} />
              <PortEditor kind="outputs" ports={draft.outputs} nodes={editing.nodes} onChange={(outputs) => setDraft({ ...draft, outputs })} />
            </>
          )}
          <div className="flex items-start gap-2 rounded-lg border border-sky-400/15 bg-sky-400/[0.05] px-3 py-2 text-[11px] leading-relaxed text-sky-100/75">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-300" />
            端口 id 会作为子工作流节点上的连线句柄；修改已有端口 id 会使当前工作流中引用旧 id 的连线失效（显示为红色虚线），需要重新连接。内部没有连线的必填输入由端口注入；内部输出端口直接取所映射节点的输出值。
          </div>
        </div>
      </ModalShell>
    );
  }

  return (
    <ModalShell
      title="子工作流（子画板复用）"
      subtitle="将一组节点封装为可复用的自定义节点：独立编辑内部画布、自定义暴露端口、支持嵌套，并随工作流一起导出到 JSON / YAML。"
      icon={<Boxes className="h-4 w-4" />}
      onClose={onClose}
      footer={
        <>
          <Button
            variant="outline"
            size="sm"
            disabled={selectedCount === 0}
            title={selectedCount === 0 ? '请先在画布上选中至少一个节点' : `将选中的 ${selectedCount} 个节点封装为子工作流`}
            onClick={() => openModal({ type: 'encapsulate' })}
            data-testid="open-encapsulate"
          >
            <PackagePlus className="h-3.5 w-3.5" /> 封装选中节点（{selectedCount}）
          </Button>
          <div className="flex-1" />
          <Button variant="ghost" size="sm" onClick={onClose}>关闭</Button>
        </>
      }
    >
      {subflows.length === 0 ? (
        <div className="space-y-3 rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-5 py-8 text-center">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-400/10 text-indigo-300">
            <Boxes className="h-5 w-5" />
          </div>
          <div className="text-sm font-semibold text-slate-200">还没有子工作流</div>
          <div className="mx-auto max-w-lg text-[11px] leading-relaxed text-slate-500">
            在画布上按住 Shift 框选或点击选中一组节点 → 点击上方“封装选中节点” → 起个名字即可生成自定义节点。封装后的节点会自动出现在左侧“子工作流”分类中，可像普通节点一样拖拽使用；双击子工作流节点可进入内部独立编辑，内部还能继续包含其他子工作流。
          </div>
        </div>
      ) : (
        <div className="space-y-2.5">
          {subflows.map((sf) => {
            const refs = nodes.filter((n) => n.data.typeId === `subflow:${sf.id}`).length + subflows.reduce((s, o) => s + (o.id === sf.id ? 0 : o.nodes.filter((n) => n.data.typeId === `subflow:${sf.id}`).length), 0);
            return (
              <div key={sf.id} className="rounded-xl border border-white/[0.07] bg-white/[0.025] p-3" data-testid={`sf-card-${sf.id}`}>
                <div className="flex flex-wrap items-start gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-400/12 text-indigo-300">
                    <Boxes className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-[13px] font-semibold text-slate-100">{sf.name}</span>
                      <span className="mono rounded bg-white/[0.05] px-1.5 py-0.5 text-[9px] text-slate-500">{sf.id}</span>
                      <span className="rounded bg-white/[0.05] px-1.5 py-0.5 text-[10px] text-slate-400">{sf.nodes.length} 个内部节点 · {sf.edges.length} 条内部连线</span>
                      <span className="rounded bg-white/[0.05] px-1.5 py-0.5 text-[10px] text-slate-400">被引用 {refs} 处</span>
                    </div>
                    {sf.description && <div className="mt-1 text-[11px] leading-relaxed text-slate-400">{sf.description}</div>}
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <span className="text-[10px] text-slate-500">输入 {sf.inputs.length}：</span>
                      {sf.inputs.length === 0 && <span className="text-[10px] text-slate-600">无</span>}
                      {sf.inputs.map((p) => (
                        <span key={p.id} className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px]" style={{ color: TYPE_META[p.type].color, borderColor: TYPE_META[p.type].border, backgroundColor: TYPE_META[p.type].bg }} title={`映射：${p.internalNodeId}.${p.internalHandle}`}>
                          <span className="h-1.5 w-1.5 rounded-full" style={{ background: TYPE_META[p.type].color }} />
                          {p.label}
                        </span>
                      ))}
                      <span className="ml-2 text-[10px] text-slate-500">输出 {sf.outputs.length}：</span>
                      {sf.outputs.length === 0 && <span className="text-[10px] text-slate-600">无</span>}
                      {sf.outputs.map((p) => (
                        <span key={p.id} className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px]" style={{ color: TYPE_META[p.type].color, borderColor: TYPE_META[p.type].border, backgroundColor: TYPE_META[p.type].bg }} title={`映射：${p.internalNodeId}.${p.internalHandle}`}>
                          <span className="h-1.5 w-1.5 rounded-full" style={{ background: TYPE_META[p.type].color }} />
                          {p.label}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  <Button size="sm" variant="default" onClick={() => enterSubflowEditor(sf.id)} data-testid={`sf-edit-inside-${sf.id}`}>
                    <Pencil className="h-3.5 w-3.5" /> 编辑内部画布
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => startEdit(sf)} data-testid={`sf-edit-ports-${sf.id}`}>
                    名称与端口设置
                  </Button>
                  <Button size="sm" variant="danger" className="ml-auto" onClick={() => deleteSubflow(sf.id)}>
                    <Trash2 className="h-3.5 w-3.5" /> 删除
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </ModalShell>
  );
}

/* ------------------------------------------------------------------ */
/* 封装选中节点弹窗                                                     */
/* ------------------------------------------------------------------ */

function EncapsulateModal({ onClose }: { onClose: () => void }) {
  const nodes = useAppStore((s) => s.nodes);
  const edges = useAppStore((s) => s.edges);
  const subflows = useAppStore((s) => s.subflows);
  const createSubflowFromSelection = useAppStore((s) => s.createSubflowFromSelection);
  const selected = useMemo(() => nodes.filter((n) => n.selected), [nodes]);
  const [name, setName] = useState(`自定义子工作流 ${subflows.length + 1}`);
  const [description, setDescription] = useState('');
  const boundaryIn = useMemo(() => {
    const ids = new Set(selected.map((n) => n.id));
    return edges.filter((e) => ids.has(e.target) && !ids.has(e.source)).length;
  }, [selected, edges]);
  const boundaryOut = useMemo(() => {
    const ids = new Set(selected.map((n) => n.id));
    return edges.filter((e) => ids.has(e.source) && !ids.has(e.target)).length;
  }, [selected, edges]);
  const internalEdges = useMemo(() => {
    const ids = new Set(selected.map((n) => n.id));
    return edges.filter((e) => ids.has(e.source) && ids.has(e.target)).length;
  }, [selected, edges]);
  const confirm = () => {
    const id = createSubflowFromSelection(name, description);
    if (id) onClose();
  };
  return (
    <ModalShell
      title="封装为子工作流"
      subtitle="把当前画布上选中的节点替换为一个自定义子工作流节点，外部只暴露推导 / 设置的端口；所有外部连线会自动改接到新节点上。"
      icon={<PackagePlus className="h-4 w-4" />}
      onClose={onClose}
      width="max-w-xl"
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>取消</Button>
          <Button variant="default" size="sm" disabled={selected.length === 0} onClick={confirm} data-testid="confirm-encapsulate">
            <Check className="h-3.5 w-3.5" /> 确认封装
          </Button>
        </>
      }
    >
      {selected.length === 0 ? (
        <div className="rounded-xl border border-dashed border-amber-400/25 bg-amber-400/[0.06] px-4 py-6 text-center text-xs leading-relaxed text-amber-200/85">
          当前没有选中的节点。请关闭弹窗，在画布上按住 Shift 框选或点击选中至少一个节点后再试。
        </div>
      ) : (
        <div className="space-y-3.5">
          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-300">子工作流名称</label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：AES 单轮加密" data-testid="encapsulate-name" />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium text-slate-300">说明（可选）</label>
            <Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="将显示在节点库和节点描述中" />
          </div>
          <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] p-3">
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">将封装 {selected.length} 个节点</div>
            <div className="flex flex-wrap gap-1.5">
              {selected.map((n) => {
                const def = getNodeDef(n.data.typeId);
                const cat = def ? CATEGORY_MAP[def.category] : null;
                return (
                  <span key={n.id} className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.07] bg-black/20 px-2 py-1 text-[11px] text-slate-300">
                    <span className="h-1.5 w-1.5 rounded-full" style={{ background: cat?.color ?? '#64748b' }} />
                    {n.data.label || def?.title || n.data.typeId}
                  </span>
                );
              })}
            </div>
            <div className="mt-2.5 grid grid-cols-3 gap-2 text-center">
              {[
                { label: '内部连线', value: internalEdges },
                { label: '跨边界输入', value: boundaryIn },
                { label: '跨边界输出', value: boundaryOut },
              ].map((s) => (
                <div key={s.label} className="rounded-lg bg-black/20 px-2 py-1.5">
                  <div className="mono text-sm font-bold text-cyan-200">{s.value}</div>
                  <div className="text-[10px] text-slate-500">{s.label}</div>
                </div>
              ))}
            </div>
            <div className="mt-2.5 text-[11px] leading-relaxed text-slate-500">
              自动端口规则：外部连入内部的边、内部未连接的必填输入 → 输入端口；内部连向外部的边、未连接的输出 → 输出端口。封装后可在“子工作流 → 名称与端口设置”中增删或重命名端口。
            </div>
          </div>
        </div>
      )}
    </ModalShell>
  );
}

function ImportReportModal({ modal, onClose }: { modal: Extract<ActiveModal, { type: 'importReport' }>; onClose: () => void }) {
  return (
    <ModalShell
      title={modal.title}
      subtitle={modal.summary}
      icon={<AlertTriangle className="h-4 w-4 text-amber-300" />}
      onClose={onClose}
      width="max-w-2xl"
      footer={
        <Button variant="default" size="sm" onClick={onClose}>
          <Check className="h-3.5 w-3.5" /> 我知道了
        </Button>
      }
    >
      <div className="mb-2 flex items-center gap-2 rounded-lg border border-amber-400/20 bg-amber-400/[0.06] px-3 py-2 text-[11px] leading-relaxed text-amber-100/80">
        <Info className="h-3.5 w-3.5 shrink-0 text-amber-300" />
        工作流已成功导入。以下为非关键字段的缺失 / 自动补全警告，请按需手动检查与调整：
      </div>
      <ol className="space-y-1.5">
        {modal.warnings.map((w, i) => (
          <li key={i} className="flex items-start gap-2 rounded-lg border border-white/[0.06] bg-white/[0.025] px-2.5 py-1.5 text-[11px] leading-relaxed text-slate-300">
            <span className="mono mt-[1px] w-5 shrink-0 text-right text-[10px] text-amber-300/80">{i + 1}.</span>
            <span className="min-w-0 break-words">{w}</span>
          </li>
        ))}
      </ol>
    </ModalShell>
  );
}

/* ------------------------------------------------------------------ */
/* 弹窗入口                                                             */
/* ------------------------------------------------------------------ */

export function Modals() {
  const modal = useAppStore((s) => s.modal);
  const closeModal = useAppStore((s) => s.closeModal);
  if (!modal) return null;
  switch (modal.type) {
    case 'variables':
      return <VariablesModal onClose={closeModal} />;
    case 'subflows':
      return <SubflowsModal onClose={closeModal} />;
    case 'encapsulate':
      return <EncapsulateModal onClose={closeModal} />;
    case 'importReport':
      return <ImportReportModal modal={modal} onClose={closeModal} />;
  }
}

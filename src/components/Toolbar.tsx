import { useRef, useState, type ChangeEvent } from 'react';
import {
  Boxes,
  ChevronDown,
  Download,
  FileCode2,
  FileText,
  Loader2,
  PackagePlus,
  Play,
  Redo2,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  Upload,
  Variable,
  Workflow,
} from 'lucide-react';
import { EXAMPLE_WORKFLOWS, getRootGraph, useAppStore } from '@/store';
import { workflowToJSON } from '@/lib/workflowIO';
import { workflowToYAML } from '@/lib/yamlIO';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/cn';

const MAX_IMPORT_BYTES = 10 * 1024 * 1024;

function downloadText(content: string, filename: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function timestamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export function Toolbar() {
  const autoRun = useAppStore((s) => s.autoRun);
  const running = useAppStore((s) => s.running);
  const needsRun = useAppStore((s) => s.needsRun);
  const runProgress = useAppStore((s) => s.runProgress);
  const nodeCount = useAppStore((s) => s.nodes.length);
  const pastLen = useAppStore((s) => s.past.length);
  const futureLen = useAppStore((s) => s.future.length);
  const selectedCount = useAppStore((s) => s.nodes.filter((n) => n.selected).length);
  const editingSubflowId = useAppStore((s) => s.editingSubflowId);
  const toggleAutoRun = useAppStore((s) => s.toggleAutoRun);
  const autosaveEnabled = useAppStore((s) => s.autosaveEnabled);
  const toggleAutosave = useAppStore((s) => s.toggleAutosave);
  const markSaved = useAppStore((s) => s.markSaved);
  const runNow = useAppStore((s) => s.runNow);
  const cancelRun = useAppStore((s) => s.cancelRun);
  const undo = useAppStore((s) => s.undo);
  const redo = useAppStore((s) => s.redo);
  const loadExample = useAppStore((s) => s.loadExample);
  const importWorkflow = useAppStore((s) => s.importWorkflow);
  const importWorkflowYAML = useAppStore((s) => s.importWorkflowYAML);
  const clearCanvas = useAppStore((s) => s.clearCanvas);
  const openModal = useAppStore((s) => s.openModal);
  const notify = useAppStore((s) => s.notify);

  const [examplesOpen, setExamplesOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const editing = Boolean(editingSubflowId);

  const collectRootForExport = () => {
    const st = useAppStore.getState();
    if (st.editingSubflowId) st.flushCurrentSubflow();
    const st2 = useAppStore.getState();
    const { nodes, edges } = getRootGraph(st2);
    return { nodes, edges, variables: st2.variables, subflows: st2.subflows };
  };

  const handleExportJSON = (stripKeys = false) => {
    try {
      const { nodes, edges, variables, subflows } = collectRootForExport();
      const json = workflowToJSON(nodes, edges, variables, subflows, { stripKeys });
      downloadText(json, `bitforge-workflow-${timestamp()}.json`, 'application/json;charset=utf-8');
      markSaved();
      notify('success', `已导出 JSON 工作流${stripKeys ? '（已清空密钥）' : ''}：${nodes.length} 个节点、${edges.length} 条连线`);
    } catch (e) {
      notify('error', `导出失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const handleExportYAML = (stripKeys = false) => {
    try {
      const { nodes, edges, variables, subflows } = collectRootForExport();
      const yaml = workflowToYAML(nodes, edges, variables, subflows, { stripKeys });
      downloadText(yaml, `bitforge-workflow-${timestamp()}.yaml`, 'application/yaml;charset=utf-8');
      markSaved();
      notify('success', `已导出 YAML 工作流${stripKeys ? '（已清空密钥）' : ''}：${nodes.length} 个节点、${edges.length} 条连线`);
    } catch (e) {
      notify('error', `导出失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) {
      notify('error', '导入失败：文件超过 10 MB 上限');
      return;
    }
    try {
      const raw = await file.text();
      const text = raw.replace(/^\uFEFF/, '');
      const looksYaml = /\.ya?ml$/i.test(file.name) || (!text.trimStart().startsWith('{') && !text.trimStart().startsWith('['));
      if (looksYaml) importWorkflowYAML(text);
      else importWorkflow(text);
    } catch {
      notify('error', '读取文件失败，请确认文件存在且可读');
    }
  };

  const handleClear = () => {
    if (editing) {
      notify('error', '正在编辑子工作流，请先点击顶部“返回”后再清空画布');
      return;
    }
    if (nodeCount === 0 && useAppStore.getState().edges.length === 0) {
      notify('info', '画布已经是空的');
      return;
    }
    clearCanvas();
  };

  return (
    <header className="relative z-40 flex h-14 shrink-0 items-center gap-1.5 border-b border-white/[0.07] bg-[#080e1b]/90 px-3 backdrop-blur-xl">
      {/* 品牌 */}
      <div className="flex shrink-0 items-center gap-2.5">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-cyan-300 via-sky-400 to-indigo-500 text-slate-950 shadow-[0_0_22px_-6px_rgba(34,211,238,0.8)]">
          <Workflow className="h-[18px] w-[18px]" strokeWidth={2.4} />
        </div>
        <div className="leading-none">
          <div className="flex items-baseline gap-1.5">
            <span className="text-[14px] font-bold tracking-tight text-white">BitForge</span>
            <span className="bg-gradient-to-r from-cyan-300 to-indigo-300 bg-clip-text text-[13px] font-bold tracking-tight text-transparent">Crypto</span>
          </div>
          <div className="mt-1 hidden text-[10px] tracking-wide text-slate-500 2xl:block">节点式位操作与密码学工作台</div>
        </div>
      </div>

      <div className="ml-1 hidden items-center gap-1.5 rounded-full border border-emerald-400/20 bg-emerald-400/[0.06] px-2.5 py-1 text-[10px] leading-none text-emerald-300/90 2xl:flex" title="所有位运算、加解密、解析与爆破都在浏览器本地完成，不会发起任何网络请求">
        <ShieldCheck className="h-3 w-3" />
        本地计算 · 数据不上传
      </div>

      <div className="min-w-0 flex-1" />

      {/* 运行控制 */}
      <div className="flex shrink-0 items-center gap-1.5">
        <div
          className={cn(
            'flex h-9 items-center gap-2 rounded-lg border px-2.5 transition-colors',
            autoRun ? 'border-cyan-400/20 bg-cyan-400/[0.06]' : 'border-amber-400/25 bg-amber-400/[0.06]',
          )}
          title="自动运行：修改参数、连线或变量后自动重新执行全部节点。关闭后需点击“运行”手动执行。"
        >
          <span className={cn('hidden text-[11px] font-medium sm:inline', autoRun ? 'text-cyan-200' : 'text-amber-200')}>{autoRun ? '自动运行' : '手动模式'}</span>
          <Switch checked={autoRun} onCheckedChange={toggleAutoRun} label="自动运行" />
        </div>
        <button
          type="button"
          onClick={toggleAutosave}
          className={cn(
            'hidden h-9 items-center gap-1.5 rounded-lg border px-2 text-[11px] font-medium transition xl:flex',
            autosaveEnabled
              ? 'border-emerald-400/35 bg-emerald-400/10 text-emerald-200'
              : 'border-white/[0.08] bg-white/[0.03] text-slate-400 hover:text-slate-200',
          )}
          title="本地自动保存（localStorage）：刷新不丢失工作流。注意：密钥与口令会以明文存储在本地浏览器中。"
          data-testid="toggle-autosave"
        >
          <span>{autosaveEnabled ? '自动保存:开' : '自动保存:关'}</span>
        </button>
        {running && (
          <Button size="sm" variant="danger" className="h-9 px-2.5" onClick={cancelRun} title="中断当前执行：长耗时爆破 / 循环会尽快停止，并保留已完成与已产生的部分结果" data-testid="cancel-run">
            <Square className="h-3 w-3 fill-current" /> 中断
          </Button>
        )}
        <Button
          size="sm"
          variant="default"
          className={cn('h-9 min-w-[78px] px-3.5', !autoRun && needsRun && !running && 'ring-2 ring-amber-300/50 ring-offset-2 ring-offset-[#080e1b]')}
          onClick={() => void runNow()}
          disabled={running}
          title="立即运行当前工作流（Ctrl / ⌘ + Enter）"
        >
          {running ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
          {running ? (runProgress?.text ? '运行中' : '运行中') : !autoRun && needsRun ? '运行更新' : '运行'}
        </Button>
      </div>

      <div className="mx-0.5 h-5 w-px shrink-0 bg-white/10" />

      {/* 历史 */}
      <div className="flex shrink-0 items-center gap-0.5">
        <Button variant="ghost" size="icon" onClick={undo} disabled={pastLen === 0} title={`撤销（Ctrl / ⌘ + Z）${pastLen > 0 ? ` · 可撤销 ${pastLen} 步` : ''}`}>
          <Undo2 className="h-4 w-4" />
        </Button>
        <Button variant="ghost" size="icon" onClick={redo} disabled={futureLen === 0} title={`重做（Ctrl / ⌘ + Shift + Z）${futureLen > 0 ? ` · 可重做 ${futureLen} 步` : ''}`}>
          <Redo2 className="h-4 w-4" />
        </Button>
      </div>

      <div className="mx-0.5 h-5 w-px shrink-0 bg-white/10" />

      {/* 变量 / 子工作流 / 封装 */}
      <div className="flex shrink-0 items-center gap-0.5">
        <Button variant="ghost" size="sm" className="h-9 px-2" onClick={() => openModal({ type: 'variables' })} title="管理工作流变量定义与查看运行后的变量值" data-testid="open-variables">
          <Variable className="h-3.5 w-3.5" />
          <span className="hidden 2xl:inline">变量</span>
        </Button>
        <Button variant="ghost" size="sm" className="h-9 px-2" onClick={() => openModal({ type: 'subflows' })} title="管理子工作流：封装、端口设置、独立编辑内部" data-testid="open-subflows">
          <Boxes className="h-3.5 w-3.5" />
          <span className="hidden 2xl:inline">子工作流</span>
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="h-9 px-2"
          disabled={selectedCount === 0}
          onClick={() => openModal({ type: 'encapsulate' })}
          title={selectedCount === 0 ? '封装为子工作流：请先选中至少一个节点（Shift 框选 / 多选）' : `将选中的 ${selectedCount} 个节点封装为子工作流`}
          data-testid="open-encapsulate-toolbar"
        >
          <PackagePlus className="h-3.5 w-3.5" />
          <span className="hidden 2xl:inline">封装</span>
        </Button>
      </div>

      <div className="mx-0.5 h-5 w-px shrink-0 bg-white/10" />

      {/* 文件 */}
      <div className="flex shrink-0 items-center gap-0.5">
        <Button
          variant="ghost"
          size="sm"
          className="h-9 px-2"
          disabled={editing}
          onClick={() => fileInputRef.current?.click()}
          title={editing ? '请先返回主画布后再导入' : '导入工作流文件（自动识别 JSON / YAML；导入后可撤销）'}
          data-testid="import-button"
        >
          <Upload className="h-3.5 w-3.5" />
          <span className="hidden 2xl:inline">导入</span>
        </Button>
        <Button variant="ghost" size="sm" className="h-9 px-2" onClick={(e) => handleExportJSON(e.shiftKey)} disabled={nodeCount === 0 && !editing} title="导出为 JSON 工作流文件（按住 Shift 点击可清空密钥/口令/盐/IV 后导出）" data-testid="export-json">
          <Download className="h-3.5 w-3.5" />
          <span className="hidden 2xl:inline">JSON</span>
        </Button>
        <Button variant="ghost" size="sm" className="h-9 px-2" onClick={(e) => handleExportYAML(e.shiftKey)} disabled={nodeCount === 0 && !editing} title="导出为 YAML 工作流文件（按住 Shift 点击可清空密钥/口令/盐/IV 后导出）" data-testid="export-yaml">
          <FileText className="h-3.5 w-3.5" />
          <span className="hidden 2xl:inline">YAML</span>
        </Button>

        <div className="relative">
          <Button
            variant="outline"
            size="sm"
            className={cn('h-9 px-2.5', examplesOpen && 'border-cyan-400/40 bg-cyan-400/10 text-cyan-100')}
            disabled={editing}
            onClick={() => setExamplesOpen((v) => !v)}
            title={editing ? '请先返回主画布后再加载示例' : '加载内置示例工作流（会替换当前画布，可撤销）'}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span className="hidden xl:inline">示例</span>
            <ChevronDown className={cn('h-3 w-3 transition-transform', examplesOpen && 'rotate-180')} />
          </Button>
          {examplesOpen && !editing && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setExamplesOpen(false)} />
              <div className="animate-fade-in absolute right-0 top-full z-50 mt-2 w-[310px] rounded-xl border border-white/10 bg-[#0b1322] p-1.5 shadow-2xl shadow-black/60">
                <div className="px-2 pb-1.5 pt-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">内置示例工作流</div>
                {EXAMPLE_WORKFLOWS.map((ex) => (
                  <button
                    key={ex.id}
                    type="button"
                    onClick={() => {
                      loadExample(ex.id);
                      setExamplesOpen(false);
                    }}
                    className="group flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-white/[0.06]"
                  >
                    <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-cyan-400/10 text-cyan-300 group-hover:bg-cyan-400/20">
                      <FileCode2 className="h-3.5 w-3.5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium text-slate-100">{ex.name}</span>
                      <span className="mt-0.5 block text-[10px] leading-relaxed text-slate-500">{ex.description}</span>
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>

        <Button variant="ghost" size="icon" onClick={handleClear} disabled={editing} title={editing ? '请先返回主画布后再清空画布' : '清空画布（可撤销）'}>
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>

      <input ref={fileInputRef} type="file" accept=".json,.yaml,.yml,application/json,application/yaml,text/yaml" className="hidden" onChange={(e) => void handleFileChange(e)} data-testid="import-file-input" />
    </header>
  );
}

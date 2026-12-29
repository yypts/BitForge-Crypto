import { useEffect } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { Toolbar } from '@/components/Toolbar';
import { Sidebar } from '@/components/Sidebar';
import { Canvas } from '@/components/Canvas';
import { RightPanel } from '@/components/RightPanel';
import { Toasts } from '@/components/Toasts';
import { Modals, SubflowEditBanner } from '@/components/Modals';
import { useAppStore } from '@/store';

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function Shell() {
  // 首次挂载：自动运行默认示例
  useEffect(() => {
    void useAppStore.getState().runNow();
  }, []);

  // 全局快捷键
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // 删除选中节点 / 连线（自行处理，保证一次撤销即可恢复整个删除操作）
      if ((e.key === 'Delete' || e.key === 'Backspace') && !isTypingTarget(e.target)) {
        const activeEl = document.activeElement;
        const canvasEl = document.getElementById('canvas-root');
        const focusOnCanvas = !activeEl || activeEl === document.body || Boolean(canvasEl && canvasEl.contains(activeEl));
        if (!focusOnCanvas) return;
        const store = useAppStore.getState();
        if (store.nodes.some((n) => n.selected) || store.edges.some((ed) => ed.selected)) {
          e.preventDefault();
          store.deleteSelected();
        }
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      const store = useAppStore.getState();
      if (key === 'enter') {
        e.preventDefault();
        if (!store.running) void store.runNow();
        return;
      }
      if (isTypingTarget(e.target)) return;
      if (key === 'z') {
        e.preventDefault();
        if (e.shiftKey) store.redo();
        else store.undo();
      } else if (key === 'y') {
        e.preventDefault();
        store.redo();
      } else if (key === 'c') {
        e.preventDefault();
        store.copySelected();
      } else if (key === 'v') {
        e.preventDefault();
        store.pasteClipboard();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div className="app-bg flex h-screen w-screen flex-col overflow-hidden">
      <Toolbar />
      <SubflowEditBanner />
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        <main className="relative min-w-0 flex-1">
          <Canvas />
        </main>
        <RightPanel />
      </div>
      <Toasts />
      <Modals />
    </div>
  );
}

export default function App() {
  return (
    <ReactFlowProvider>
      <Shell />
    </ReactFlowProvider>
  );
}

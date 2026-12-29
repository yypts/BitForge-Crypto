import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  Panel,
  ReactFlow,
  useReactFlow,
  type FinalConnectionState,
} from '@xyflow/react';
import { Boxes, MousePointer2, Play, Sparkles } from 'lucide-react';
import type { DataType, FlowEdge, FlowNode } from '@/types';
import { CATEGORY_MAP, TYPE_META } from '@/types';
import { getNodeDef } from '@/nodes/registry';
import { findPort, resolveInputs, resolveOutputs } from '@/nodes/types';
import { mergedParams } from '@/lib/engine';
import type { QuickAddRequest } from '@/lib/quickAdd';
import { parseSubflowTypeId } from '@/lib/subflowRuntime';
import { useAppStore } from '@/store';
import { ForgeNode } from '@/components/nodes/NodeShell';
import { DataEdge } from '@/components/DataEdge';
import { QuickAddMenu } from '@/components/QuickAddMenu';
import { DND_NODE_MIME } from '@/components/Sidebar';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';

const nodeTypes = { forge: ForgeNode };
const edgeTypes = { data: DataEdge };

const TYPE_ORDER: DataType[] = ['bytes', 'string', 'number', 'boolean', 'array', 'any'];

/** 从鼠标 / 触摸事件中提取屏幕坐标 */
function eventPoint(event: unknown): { x: number; y: number } | null {
  if (!event || typeof event !== 'object') return null;
  const e = event as {
    clientX?: number;
    clientY?: number;
    touches?: ArrayLike<{ clientX: number; clientY: number }>;
    changedTouches?: ArrayLike<{ clientX: number; clientY: number }>;
  };
  if (typeof e.clientX === 'number' && typeof e.clientY === 'number') return { x: e.clientX, y: e.clientY };
  const t = e.changedTouches?.[0] ?? e.touches?.[0];
  return t ? { x: t.clientX, y: t.clientY } : null;
}

interface ActiveConnection {
  kind: 'source' | 'target';
  type: DataType;
  label: string;
  nodeId: string;
}

interface ConnectStartInfo {
  clientX: number;
  clientY: number;
  nodeId: string;
  handleId: string;
  handleType: 'source' | 'target';
  type: DataType;
  label: string;
  nodeTitle: string;
}

export function Canvas() {
  const nodes = useAppStore((s) => s.nodes);
  const edges = useAppStore((s) => s.edges);
  const applyNodesChange = useAppStore((s) => s.applyNodesChange);
  const applyEdgesChange = useAppStore((s) => s.applyEdgesChange);
  const connect = useAppStore((s) => s.connect);
  const addNode = useAppStore((s) => s.addNode);
  const beginDrag = useAppStore((s) => s.beginDrag);
  const endDrag = useAppStore((s) => s.endDrag);
  const loadExample = useAppStore((s) => s.loadExample);
  const enterSubflowEditor = useAppStore((s) => s.enterSubflowEditor);
  const fitRequest = useAppStore((s) => s.fitRequest);
  const focusRequest = useAppStore((s) => s.focusRequest);
  const { fitView, screenToFlowPosition } = useReactFlow();
  const [active, setActive] = useState<ActiveConnection | null>(null);
  const [quickAdd, setQuickAdd] = useState<QuickAddRequest | null>(null);
  const connectStartRef = useRef<ConnectStartInfo | null>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);

  // 加载示例 / 导入后自适应视图
  useEffect(() => {
    if (fitRequest <= 0) return;
    const t = window.setTimeout(() => {
      void fitView({ padding: 0.16, duration: 380, maxZoom: 1 });
    }, 80);
    return () => window.clearTimeout(t);
  }, [fitRequest, fitView]);

  // 日志中点击某个节点时定位
  useEffect(() => {
    if (!focusRequest) return;
    const t = window.setTimeout(() => {
      void fitView({ nodes: [{ id: focusRequest.nodeId }], padding: 0.5, duration: 320, maxZoom: 1.1 });
    }, 40);
    return () => window.clearTimeout(t);
  }, [focusRequest, fitView]);

  const handleConnectStart = useCallback(
    (
      event: MouseEvent | TouchEvent,
      params: { nodeId: string | null; handleId: string | null; handleType: 'source' | 'target' | null },
    ) => {
      const { nodeId, handleId, handleType } = params;
      connectStartRef.current = null;
      setQuickAdd(null);
      if (!nodeId || !handleId || !handleType) {
        setActive(null);
        return;
      }
      const node = useAppStore.getState().nodes.find((n) => n.id === nodeId);
      if (!node) {
        setActive(null);
        return;
      }
      const def = getNodeDef(node.data.typeId);
      if (!def) {
        setActive(null);
        return;
      }
      const p = mergedParams(def, node.data.params);
      const port =
        handleType === 'source'
          ? findPort(resolveOutputs(def, p), handleId)
          : findPort(resolveInputs(def, p), handleId);
      if (!port) {
        setActive(null);
        return;
      }
      const point = eventPoint(event);
      connectStartRef.current = {
        clientX: point?.x ?? 0,
        clientY: point?.y ?? 0,
        nodeId,
        handleId,
        handleType,
        type: port.type,
        label: port.label,
        nodeTitle: node.data.label?.trim() || def.title,
      };
      setActive({ kind: handleType, type: port.type, label: port.label, nodeId });
    },
    [],
  );

  const handleConnectEnd = useCallback(
    (event: MouseEvent | TouchEvent, connectionState: FinalConnectionState) => {
      setActive(null);
      const start = connectStartRef.current;
      connectStartRef.current = null;
      // 未从有效端口开始拖拽（例如点击端口后松开）
      if (!start || !connectionState.fromHandle) return;
      // 已成功连线或释放到某个端口（无论是否有效）时不弹出选择框
      if (connectionState.toHandle) return;
      const end = eventPoint(event);
      const moved = end ? Math.hypot(end.x - start.clientX, end.y - start.clientY) : Infinity;
      if (moved < 14) return; // 只是点击端口，没有真正拉出连线
      const clientX = end?.x ?? start.clientX;
      const clientY = end?.y ?? start.clientY;
      const flow = screenToFlowPosition({ x: clientX, y: clientY });
      setQuickAdd({
        direction: start.handleType === 'source' ? 'downstream' : 'upstream',
        anchorNodeId: start.nodeId,
        anchorHandleId: start.handleId,
        anchorType: start.type,
        anchorLabel: start.label,
        anchorTitle: start.nodeTitle,
        clientX,
        clientY,
        flowX: flow.x,
        flowY: flow.y,
      });
    },
    [screenToFlowPosition],
  );

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (Array.from(e.dataTransfer.types).includes(DND_NODE_MIME)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    const typeId = e.dataTransfer.getData(DND_NODE_MIME);
    if (!typeId) return;
    e.preventDefault();
    e.stopPropagation();
    const def = getNodeDef(typeId);
    if (!def) return;
    const pos = screenToFlowPosition({ x: e.clientX, y: e.clientY });
    const width = def.width ?? 288;
    addNode(typeId, { x: pos.x - width / 2, y: pos.y - 22 });
  };

  const connectionLineStyle = useMemo(
    () => ({
      stroke: active ? TYPE_META[active.type].color : '#22d3ee',
      strokeWidth: 2.2,
      strokeDasharray: '7 5',
    }),
    [active],
  );

  const minimapNodeColor = useCallback((n: FlowNode) => {
    const def = getNodeDef(n.data.typeId);
    return def ? CATEGORY_MAP[def.category].color : '#64748b';
  }, []);

  const legend = (
    <div className="pointer-events-none rounded-xl border border-white/[0.07] bg-[#070d19]/85 px-3 py-2 shadow-lg backdrop-blur-md">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[10px] text-slate-400">
        <span className="font-medium text-slate-300">端口类型</span>
        {TYPE_ORDER.map((t) => (
          <span key={t} className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full" style={{ background: TYPE_META[t].color, boxShadow: `0 0 6px ${TYPE_META[t].color}88` }} />
            <span style={{ color: TYPE_META[t].color }}>{TYPE_META[t].label}</span>
          </span>
        ))}
      </div>
      <div className="mt-1.5 hidden items-center gap-1.5 text-[10px] text-slate-500 sm:flex">
        <MousePointer2 className="h-3 w-3 text-cyan-400/70" />
        拖拽端口连线 · 类型需一致（任意类型除外）· Shift 框选
      </div>
    </div>
  );

  const bannerText = (() => {
    if (!active) return null;
    const m = TYPE_META[active.type];
    if (active.kind === 'source') {
      return (
        <>
          正在从「{active.label}」连线 · 输出 <span style={{ color: m.color }}>{m.label}</span>
          <span className="text-slate-500"> → 可连接：</span>
          <span style={{ color: m.color }}>{active.type === 'any' ? '任意类型端口' : `${m.label} 或 任意`}</span>
        </>
      );
    }
    return (
      <>
        正在连接到「{active.label}」· 需要 <span style={{ color: m.color }}>{m.label}</span>
        <span className="text-slate-500"> ← 可接受：</span>
        <span style={{ color: m.color }}>{active.type === 'any' ? '任意类型输出' : `${m.label} 或 任意输出`}</span>
      </>
    );
  })();

  return (
    <div
      id="canvas-root"
      ref={wrapperRef}
      className="canvas-bg relative h-full w-full"
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      <ReactFlow<FlowNode, FlowEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={applyNodesChange}
        onEdgesChange={applyEdgesChange}
        onConnect={(c) => {
          connect(c);
        }}
        onConnectStart={handleConnectStart}
        onConnectEnd={handleConnectEnd}
        onNodeDragStart={() => beginDrag()}
        onNodeDragStop={() => endDrag()}
        onNodeDoubleClick={(_e, node) => {
          const sfId = parseSubflowTypeId(node.data.typeId);
          if (sfId) enterSubflowEditor(sfId);
        }}
        connectionLineStyle={connectionLineStyle}
        connectionRadius={28}
        fitView
        fitViewOptions={{ padding: 0.18, maxZoom: 1 }}
        minZoom={0.12}
        maxZoom={2.2}
        deleteKeyCode={null}
        multiSelectionKeyCode={['Meta', 'Control', 'Shift']}
        selectionKeyCode="Shift"
        panOnDrag
        zoomOnScroll
        elevateNodesOnSelect
        defaultEdgeOptions={{ type: 'data' }}
        proOptions={{ hideAttribution: false }}
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={1.25} color="#223047" />
        <Controls position="bottom-left" showInteractive={false} />
        <MiniMap
          position="bottom-right"
          className="!mb-7 !mr-2"
          nodeColor={minimapNodeColor}
          nodeStrokeWidth={0}
          nodeBorderRadius={3}
          maskColor="rgba(4, 8, 16, 0.72)"
          pannable
          zoomable
          style={{ width: 148, height: 92 }}
        />
        <Panel position="top-left" className="!m-3">
          {legend}
        </Panel>

        {bannerText && (
          <Panel position="top-center" className="!mt-3">
            <div
              className="animate-fade-in flex items-center gap-1.5 rounded-full border bg-[#070d19]/92 px-3.5 py-1.5 text-[11px] font-medium text-slate-200 shadow-xl backdrop-blur-md"
              style={{ borderColor: `${TYPE_META[active!.type].color}66`, boxShadow: `0 0 24px -8px ${TYPE_META[active!.type].color}99` }}
            >
              <span className="h-2 w-2 animate-pulse-dot rounded-full" style={{ background: TYPE_META[active!.type].color }} />
              <span>{bannerText}</span>
            </div>
          </Panel>
        )}

        {nodes.length === 0 && (
          <Panel position="top-center" className="!mt-24">
            <div className="animate-fade-in flex w-[360px] flex-col items-center gap-3 rounded-2xl border border-white/[0.08] bg-[#080e1b]/92 px-6 py-6 text-center shadow-2xl backdrop-blur">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-cyan-400/10 text-cyan-300">
                <Boxes className="h-5 w-5" />
              </div>
              <div>
                <div className="text-sm font-semibold text-slate-100">画布是空的</div>
                <div className="mt-1 text-[11px] leading-relaxed text-slate-500">
                  从左侧节点库拖入节点，或直接加载一个示例工作流开始探索。
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button size="sm" variant="default" onClick={() => loadExample('bit-demo')}>
                  <Sparkles className="h-3.5 w-3.5" /> 位操作示例
                </Button>
                <Button size="sm" variant="outline" onClick={() => loadExample('ctf-parse')}>
                  CTF 解析示例
                </Button>
                <Button size="sm" variant="outline" onClick={() => loadExample('crypto-aes')}>
                  AES 回环示例
                </Button>
              </div>
              <div className="text-[10px] text-slate-600">也可以使用顶部“运行”按钮执行空白或自行搭建的流程</div>
            </div>
          </Panel>
        )}
      </ReactFlow>
      {quickAdd && <QuickAddMenu request={quickAdd} onClose={() => setQuickAdd(null)} />}
    </div>
  );
}

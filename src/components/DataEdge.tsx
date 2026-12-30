import { BaseEdge, EdgeLabelRenderer, getBezierPath, useInternalNode, type EdgeProps } from '@xyflow/react';
import type { NodeData } from '@/types';
import { TYPE_META } from '@/types';
import { getNodeDef } from '@/nodes/registry';
import { mergedParams } from '@/lib/engine';
import { findPort, needsCoercion, resolveInputs, resolveOutputs, typesCompatible } from '@/nodes/types';
import { useAppStore } from '@/store';

/** 按源端口数据类型着色的连线；类型不再匹配（例如切换动态模式后）时以红色虚线警示 */
export function DataEdge({
  id,
  source,
  target,
  sourceHandleId,
  targetHandleId,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  selected,
  markerEnd,
}: EdgeProps) {
  // 子工作流端口变更后触发重新解析
  useAppStore((s) => s.subflowRevision);
  const srcNode = useInternalNode(source);
  const tgtNode = useInternalNode(target);
  const srcData = srcNode?.data as NodeData | undefined;
  const tgtData = tgtNode?.data as NodeData | undefined;
  const srcDef = srcData ? getNodeDef(srcData.typeId) : undefined;
  const tgtDef = tgtData ? getNodeDef(tgtData.typeId) : undefined;
  const srcPort = srcDef && srcData ? findPort(resolveOutputs(srcDef, mergedParams(srcDef, srcData.params)), sourceHandleId ?? null) : undefined;
  const tgtPort = tgtDef && tgtData ? findPort(resolveInputs(tgtDef, mergedParams(tgtDef, tgtData.params)), targetHandleId ?? null) : undefined;
  const valid = Boolean(srcPort && tgtPort && typesCompatible(srcPort.type, tgtPort.type));
  const coerced = Boolean(valid && srcPort && tgtPort && needsCoercion(srcPort.type, tgtPort.type));
  const color = !valid ? '#fb7185' : selected ? '#f8fafc' : TYPE_META[srcPort?.type ?? 'any'].color;

  const [path, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    curvature: 0.32,
  });

  return (
    <>
      <path d={path} fill="none" stroke={color} strokeOpacity={selected ? 0.22 : 0.09} strokeWidth={selected ? 11 : 6} pointerEvents="none" />
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        interactionWidth={22}
        style={{
          stroke: color,
          strokeWidth: selected ? 2.6 : 1.9,
          strokeDasharray: valid ? undefined : '6 4',
          filter: `drop-shadow(0 0 2.5px ${color}66)`,
        }}
      />
      {coerced && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
              pointerEvents: 'none',
            }}
            className="rounded-full border border-amber-400/40 bg-[#0b1222]/90 px-1.5 py-0.5 text-[9px] font-medium text-amber-300 shadow-sm"
            title={`自动类型转换：${srcPort?.type} → ${tgtPort?.type}`}
          >
            自动转换
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

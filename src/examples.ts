/** 内置示例工作流 */
import type { FlowEdge, FlowNode, NodeData, Params } from './types';
import { getNodeDef } from './nodes/registry';

function makeNode(id: string, typeId: string, x: number, y: number, overrides: Params = {}, label?: string): FlowNode {
  const def = getNodeDef(typeId);
  if (!def) throw new Error(`示例引用了未知节点类型：${typeId}`);
  const data: NodeData = { typeId, params: { ...def.defaultParams, ...overrides }, ...(label ? { label } : {}) };
  return { id, type: 'forge', position: { x, y }, data };
}

function makeEdge(id: string, source: string, sourceHandle: string, target: string, targetHandle: string): FlowEdge {
  return { id, source, sourceHandle, target, targetHandle, type: 'data' };
}

export interface ExampleWorkflow {
  id: string;
  name: string;
  description: string;
  build: () => { nodes: FlowNode[]; edges: FlowEdge[] };
}

export const EXAMPLE_WORKFLOWS: ExampleWorkflow[] = [
  {
    id: 'bit-demo',
    name: '位操作演示 · 提取与掩码',
    description: '位提取 + 按位与，配合二进制可视化自动高亮受影响的位',
    build: () => ({
      nodes: [
        makeNode('data', 'text-input', 180, 0, { mode: 'hex', value: 'DE AD BE EF' }, '原始数据 DEADBEEF'),
        makeNode('extract', 'bit-extract', 540, 0, { start: 4, length: 16 }, '提取 bit 4..19'),
        makeNode('mask', 'text-input', 180, 330, { mode: 'hex', value: '0F 0F' }, '掩码 0F0F'),
        makeNode('and', 'bit-and', 540, 340, {}, '按位与'),
        makeNode('view-extract', 'bit-view', 900, 0, { autoHighlight: true, manualStart: -1, manualLength: 8 }, '提取结果可视化'),
        makeNode('view-and', 'bit-view', 900, 390, { autoHighlight: true, manualStart: -1, manualLength: 8 }, '掩码结果可视化'),
      ],
      edges: [
        makeEdge('e1', 'data', 'out', 'extract', 'data'),
        makeEdge('e2', 'extract', 'out', 'view-extract', 'in'),
        makeEdge('e3', 'data', 'out', 'and', 'a'),
        makeEdge('e4', 'mask', 'out', 'and', 'b'),
        makeEdge('e5', 'and', 'out', 'view-and', 'in'),
      ],
    }),
  },
  {
    id: 'ctf-parse',
    name: 'CTF 结构解析',
    description: '结构体映射、固定长度切片、字节序转换与输出展示',
    build: () => ({
      nodes: [
        makeNode('raw', 'text-input', 150, 120, { mode: 'hex', value: '50 4B 03 04 00 02 2A 00 00 00 01 46 4C 41 47 7B' }, '样本字节流（16 字节）'),
        makeNode('struct', 'struct-map', 520, 0, {}, '结构体映射'),
        makeNode('dbg', 'debug-print', 890, 0, { label: '结构体文本', detail: false }, '调试打印'),
        makeNode('json', 'output-display', 890, 240, {}, '结构体 JSON'),
        makeNode('slice', 'fixed-slice', 520, 480, { unit: '4', count: 4, endian: 'big' }, '按双字切分'),
        makeNode('endian', 'bit-endian', 890, 660, { from: 'big', to: 'little' }, '第 4 段 → 小端'),
        makeNode('shown', 'output-display', 1240, 660, {}, '最终输出'),
      ],
      edges: [
        makeEdge('e1', 'raw', 'out', 'struct', 'data'),
        makeEdge('e2', 'struct', 'text', 'dbg', 'in'),
        makeEdge('e3', 'struct', 'json', 'json', 'in'),
        makeEdge('e4', 'raw', 'out', 'slice', 'data'),
        makeEdge('e5', 'slice', 'part4', 'endian', 'data'),
        makeEdge('e6', 'endian', 'out', 'shown', 'in'),
      ],
    }),
  },
  {
    id: 'crypto-aes',
    name: 'AES-CBC 加解密回环',
    description: '文本 → UTF-8 → AES-CBC 加密 → 调试打印 → 解密 → UTF-8 解码 → 输出',
    build: () => ({
      nodes: [
        makeNode('plain', 'text-input', 140, 60, { mode: 'text', value: 'BitForge 加密演示 · 完全本地' }, '明文'),
        makeNode('utf8enc', 'utf8-codec', 480, 60, { mode: 'encode' }, 'UTF-8 编码'),
        makeNode('enc', 'aes-crypt', 810, 60, { mode: 'CBC', direction: 'encrypt' }, 'AES-128-CBC 加密'),
        makeNode('dbg', 'debug-print', 1150, 60, { label: 'AES 密文', detail: true }, '查看密文'),
        makeNode('dec', 'aes-crypt', 480, 380, { mode: 'CBC', direction: 'decrypt' }, 'AES-128-CBC 解密'),
        makeNode('utf8dec', 'utf8-codec', 820, 380, { mode: 'decode', fatal: true }, 'UTF-8 解码'),
        makeNode('shown', 'output-display', 1150, 380, {}, '还原结果'),
      ],
      edges: [
        makeEdge('e1', 'plain', 'out', 'utf8enc', 'in'),
        makeEdge('e2', 'utf8enc', 'out', 'enc', 'data'),
        makeEdge('e3', 'enc', 'out', 'dbg', 'in'),
        makeEdge('e4', 'dbg', 'out', 'dec', 'data'),
        makeEdge('e5', 'dec', 'out', 'utf8dec', 'in'),
        makeEdge('e6', 'utf8dec', 'out', 'shown', 'in'),
      ],
    }),
  },
];

export function getExampleWorkflow(id: string): ExampleWorkflow {
  return EXAMPLE_WORKFLOWS.find((e) => e.id === id) ?? EXAMPLE_WORKFLOWS[0];
}

export const DEFAULT_EXAMPLE_ID = 'bit-demo';

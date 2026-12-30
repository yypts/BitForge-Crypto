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
  {
    id: 'base64-xor',
    name: 'Base64 → XOR 解密',
    description: '把 Base64 密文解码为原始字节后，与重复密钥做流式异或并按 UTF-8 还原明文。',
    build: () => ({
      nodes: [
        makeNode('b64in', 'text-input', 40, 120, { mode: 'text', value: 'JCMhJjsuKCc9Pzc=' }, 'Base64 密文'),
        makeNode('b64dec', 'base64-codec', 380, 120, { mode: 'decode', dataMode: 'bytes' }, 'Base64 解码（字节）'),
        makeNode('xor', 'xor-stream', 720, 120, { keyEncoding: 'hex', key: '42' }, '单字节 XOR 解密'),
        makeNode('utf8', 'utf8-codec', 1050, 120, { mode: 'decode', fatal: false }, 'UTF-8 解码'),
        makeNode('out', 'output-display', 1380, 120, {}, '明文输出'),
      ],
      edges: [
        makeEdge('e1', 'b64in', 'out', 'b64dec', 'in'),
        makeEdge('e2', 'b64dec', 'out', 'xor', 'data'),
        makeEdge('e3', 'xor', 'out', 'utf8', 'in'),
        makeEdge('e4', 'utf8', 'out', 'out', 'in'),
      ],
    }),
  },
  {
    id: 'pbkdf2-aes',
    name: 'PBKDF2 派生密钥 → AES-CBC 回环',
    description: '使用 PBKDF2 派生 16 字节密钥，通过可连线参数端口直接覆盖 AES-CBC 的密钥并完成加解密回环。',
    build: () => ({
      nodes: [
        makeNode('kdf', 'pbkdf2', 40, 40, { password: 'ctf-password', salt: 'bitforge-salt', saltEncoding: 'text', iterations: 10000, hash: 'SHA-256', length: 16 }, 'PBKDF2 派生密钥'),
        makeNode('plain', 'text-input', 40, 320, { mode: 'text', value: 'flag{pbkdf2_param_port}' }, '明文输入'),
        makeNode('utf8enc', 'utf8-codec', 380, 320, { mode: 'encode' }, 'UTF-8 编码'),
        makeNode('enc', 'aes-crypt', 720, 160, { mode: 'CBC', direction: 'encrypt', iv: '00112233445566778899AABBCCDDEEFF' }, 'AES-CBC 加密'),
        makeNode('dec', 'aes-crypt', 1060, 160, { mode: 'CBC', direction: 'decrypt', iv: '00112233445566778899AABBCCDDEEFF' }, 'AES-CBC 解密'),
        makeNode('utf8dec', 'utf8-codec', 1400, 160, { mode: 'decode', fatal: true }, 'UTF-8 解码'),
        makeNode('out', 'output-display', 1720, 160, {}, '还原结果'),
      ],
      edges: [
        makeEdge('e1', 'plain', 'out', 'utf8enc', 'in'),
        makeEdge('e2', 'utf8enc', 'out', 'enc', 'data'),
        makeEdge('e3', 'kdf', 'derived', 'enc', 'param:key'),
        makeEdge('e4', 'enc', 'out', 'dec', 'data'),
        makeEdge('e5', 'kdf', 'derived', 'dec', 'param:key'),
        makeEdge('e6', 'dec', 'out', 'utf8dec', 'in'),
        makeEdge('e7', 'utf8dec', 'out', 'out', 'in'),
      ],
    }),
  },
  {
    id: 'crack-score',
    name: '单字节 XOR 爆破 → 候选评分',
    description: '对未知单字节异或密文自动爆破，恢复最佳密钥与可读明文。',
    build: () => ({
      nodes: [
        makeNode('ct', 'text-input', 40, 120, { mode: 'hex', value: '37 3A 3F 36 2A 34 39 21 3C 3D 25 2B' }, '未知 XOR 密文'),
        makeNode('brute', 'xor-brute', 390, 120, {}, 'XOR 密钥爆破'),
        makeNode('outKey', 'output-display', 760, 40, {}, '最佳密钥'),
        makeNode('outPlain', 'output-display', 760, 260, {}, '最佳明文'),
      ],
      edges: [
        makeEdge('e1', 'ct', 'out', 'brute', 'data'),
        makeEdge('e2', 'brute', 'bestKey', 'outKey', 'in'),
        makeEdge('e3', 'brute', 'best', 'outPlain', 'in'),
      ],
    }),
  },
  {
    id: 'while-multi-xor',
    name: '多节点循环 + 数值转字节 → XOR',
    description: '主画布循环逐字节取出数据，结合循环外预计算常量与数值加法（number 自动转为 bytes），再与数据按位异或并拼接还原。',
    build: () => ({
      nodes: [
        makeNode('src', 'text-input', 40, 120, { mode: 'hex', value: '66 6C 61 67' }, '输入字节'),
        makeNode('baseKey', 'text-input', 40, 340, { mode: 'hex', value: '05' }, '外部常量（基础偏移）'),
        makeNode('loop', 'loop-batch', 380, 120, { doneMode: 'concat' }, '循环批次'),
        makeNode('add', 'numeric-calc', 740, 260, { op: 'add', a: '0', b: '0' }, '索引 + 常量'),
        makeNode('xor', 'bit-xor', 1080, 120, {}, '按位异或（自动转换）'),
        makeNode('out', 'output-display', 740, 20, {}, '循环汇总输出'),
      ],
      edges: [
        makeEdge('e1', 'src', 'out', 'loop', 'in'),
        makeEdge('e2', 'loop', 'loop', 'xor', 'a'),
        makeEdge('e3', 'loop', 'index', 'add', 'a'),
        makeEdge('e4', 'baseKey', 'out', 'add', 'b'),
        makeEdge('e5', 'add', 'result', 'xor', 'b'),
        makeEdge('e6', 'xor', 'out', 'loop', 'loop'),
        makeEdge('e7', 'loop', 'done', 'out', 'in'),
      ],
    }),
  },
];

export function getExampleWorkflow(id: string): ExampleWorkflow {
  return EXAMPLE_WORKFLOWS.find((e) => e.id === id) ?? EXAMPLE_WORKFLOWS[0];
}

export const DEFAULT_EXAMPLE_ID = 'bit-demo';

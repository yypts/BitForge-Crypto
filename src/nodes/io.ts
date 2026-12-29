import { Binary, MonitorPlay, Type } from 'lucide-react';
import type { NodeDefinition, RunContext } from './types';
import { fieldString } from './types';
import type { PortDef } from '../types';
import { UserError, bigIntToBytes, bytesToHex, hexToBytes, parseBigIntFlexible } from '../lib/bytes';
import { bytesValue, formatValueShort, getBytesInput, stringValue } from '../lib/values';

function textInputOutputs(params: Record<string, string | number | boolean>): PortDef[] {
  const mode = fieldString(params, 'mode', 'hex');
  return [
    {
      id: 'out',
      label: '输出',
      type: mode === 'text' ? 'string' : 'bytes',
      description: mode === 'hex' ? '解析后的字节数组' : mode === 'number' ? '大端无符号整数字节' : '原样字符串',
    },
  ];
}

export const ioNodes: NodeDefinition[] = [
  {
    type: 'text-input',
    title: '文本输入',
    category: 'io',
    description: '工作流的起点。支持 Hex、文本或数字三种输入模式，实时提供数据。',
    tags: ['输入', 'source', 'hex', '文本', '数字', '常量'],
    icon: Type,
    width: 300,
    inputs: [],
    outputs: textInputOutputs,
    fields: [
      {
        key: 'mode',
        label: '输入模式',
        kind: 'select',
        options: [
          { value: 'hex', label: 'Hex 十六进制' },
          { value: 'text', label: '文本（UTF-8 字符串）' },
          { value: 'number', label: '数字（十进制 / 0x 前缀）' },
        ],
        hint: 'Hex 模式输出字节数组（奇数位自动在左侧补 0）；文本模式输出字符串；数字模式输出大端无符号字节。',
      },
      {
        key: 'value',
        label: '输入内容',
        kind: 'textarea',
        rows: 3,
        mono: true,
        placeholder: '例如：DE AD BE EF 或 0xDEADBEEF',
      },
    ],
    defaultParams: { mode: 'hex', value: 'DE AD BE EF' },
    run(ctx: RunContext) {
      const mode = fieldString(ctx.params, 'mode', 'hex');
      const raw = fieldString(ctx.params, 'value', '');
      if (mode === 'text') {
        const v = stringValue(raw);
        ctx.log(`文本输入：${raw.length} 个字符`);
        return { outputs: { out: v } };
      }
      if (mode === 'number') {
        let n: bigint;
        try {
          n = parseBigIntFlexible(raw);
        } catch (e) {
          throw new UserError(e instanceof Error ? e.message : String(e));
        }
        if (n < 0n) throw new UserError('数字输入模式仅支持非负整数；负数请使用文本模式配合进制转换节点');
        const bytes = bigIntToBytes(n);
        ctx.log(`数字输入：${raw.trim()} → ${bytes.length} 字节（${bytesToHex(bytes, true, ' ')}）`);
        return { outputs: { out: bytesValue(bytes) } };
      }
      const bytes = hexToBytes(raw, { padOdd: true });
      ctx.log(`Hex 输入：${bytes.length} 字节（${raw.trim() === '' ? '空' : bytesToHex(bytes, true, ' ')}）`);
      return { outputs: { out: bytesValue(bytes) } };
    },
  },
  {
    type: 'output-display',
    title: '输出显示',
    category: 'io',
    description: '同时以 Hex、二进制、十进制与文本预览展示输入数据，并可一键复制。',
    tags: ['输出', 'sink', '显示', 'hex', '二进制', '十进制'],
    icon: MonitorPlay,
    width: 360,
    inputs: [{ id: 'in', label: '输入', type: 'any', description: '任意类型的值' }],
    outputs: [],
    fields: [],
    defaultParams: {},
    run(ctx: RunContext) {
      const v = ctx.inputs.in;
      if (!v) throw new UserError('缺少输入');
      ctx.log(`输出预览：${formatValueShort(v)}`);
      return { notes: [`已展示输入：${formatValueShort(v)}`] };
    },
  },
  {
    type: 'bit-view',
    title: '二进制可视化',
    category: 'io',
    description: '用彩色方格逐位展示字节数据（最高位在左），支持自动高亮上游位操作影响的位，也可手动标注位偏移区段。',
    tags: ['可视化', '二进制', '位', 'bit', '高亮', 'bitview'],
    icon: Binary,
    width: 500,
    inputs: [{ id: 'in', label: '字节输入', type: 'bytes', description: '要逐位查看的字节数组' }],
    outputs: [],
    fields: [
      { key: 'autoHighlight', label: '自动高亮上游标记的位', kind: 'toggle', hint: '高亮由位提取、移位、掩码、位域设置等节点写入的受影响位。' },
      { key: 'manualStart', label: '手动高亮起始位（-1 关闭）', kind: 'number', min: -1, hint: '位偏移自最低有效位 (LSB) 起算，0 表示最右边的位。' },
      { key: 'manualLength', label: '手动高亮长度（位）', kind: 'number', min: 0, hint: '从手动起始位向高位方向连续高亮若干位。' },
    ],
    defaultParams: { autoHighlight: true, manualStart: -1, manualLength: 8 },
    run(ctx: RunContext) {
      const bytes = getBytesInput(ctx.inputs, 'in', '字节输入');
      const auto = ctx.params.autoHighlight !== false;
      const inVal = ctx.inputs.in;
      const meta = inVal && inVal.kind === 'bytes' ? inVal.meta : undefined;
      const parts: string[] = [`共 ${bytes.length} 字节 / ${bytes.length * 8} 位`];
      if (auto && meta?.highlightRanges?.length) {
        parts.push(meta.highlightRanges.map((r) => `${r.label ? r.label + ' ' : ''}[${r.start}..${r.start + r.length - 1}]`).join('、'));
      } else if (auto && meta?.highlightMask?.length) {
        parts.push('掩码为 1 的位');
      }
      if (meta?.note) parts.push(meta.note);
      return { notes: parts };
    },
  },
];

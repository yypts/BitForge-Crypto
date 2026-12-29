import { Bug, CirclePause, GitBranch, GitCompareArrows } from 'lucide-react';
import type { NodeDefinition, RunContext } from './types';
import { fieldBool, fieldString, selectOptions } from './types';
import { UserError, parseBigIntFlexible } from '../lib/bytes';
import { bytesValue, compareNumbers, compareValues, formatNumber, formatValueDetailed, stringValue, tryNumeric, valueLength, valueTypeName } from '../lib/values';

type CompareOp = 'eq' | 'ne' | 'gt' | 'gte' | 'lt' | 'lte';

const OP_OPTIONS = selectOptions([
  ['eq', '等于 =='],
  ['ne', '不等于 !='],
  ['gt', '大于 >'],
  ['gte', '大于等于 ≥'],
  ['lt', '小于 <'],
  ['lte', '小于等于 ≤'],
]);

function applyOp(cmp: -1 | 0 | 1, op: CompareOp): boolean {
  switch (op) {
    case 'eq':
      return cmp === 0;
    case 'ne':
      return cmp !== 0;
    case 'gt':
      return cmp > 0;
    case 'gte':
      return cmp >= 0;
    case 'lt':
      return cmp < 0;
    case 'lte':
      return cmp <= 0;
  }
}

function parseTargetNumber(text: string): number | bigint {
  try {
    return parseBigIntFlexible(text);
  } catch {
    const n = Number(text.trim());
    if (text.trim() !== '' && Number.isFinite(n)) return n;
    throw new UserError(`比较目标 “${text}” 不是有效的数值`);
  }
}

export const flowNodes: NodeDefinition[] = [
  {
    type: 'condition',
    title: '条件分支',
    category: 'flow',
    description: '根据数值大小或数据长度判断条件，把输入值路由到“为真”或“为假”输出之一；未命中的分支下游节点会被自动跳过。',
    tags: ['条件', '分支', 'if', 'condition', '判断', '路由', 'switch'],
    icon: GitBranch,
    inputs: [{ id: 'value', label: '输入值', type: 'any' }],
    outputs: [
      { id: 'true', label: '为真时输出', type: 'any' },
      { id: 'false', label: '为假时输出', type: 'any' },
    ],
    fields: [
      {
        key: 'mode',
        label: '判断对象',
        kind: 'select',
        options: selectOptions([['number', '输入值（按数值）'], ['length', '输入长度（字节数 / 字符数）']]),
        hint: '数值模式：字节数组按大端无符号整数解析，字符串按整数或小数解析。长度模式：字节数组取字节数，字符串取 Unicode 字符数。',
      },
      { key: 'operator', label: '比较运算', kind: 'select', options: OP_OPTIONS },
      { key: 'target', label: '比较目标值', kind: 'text', mono: true, placeholder: '例如：0、16、0x100 或 3.5' },
    ],
    defaultParams: { mode: 'number', operator: 'gt', target: '0' },
    run(ctx: RunContext) {
      const value = ctx.inputs.value;
      if (!value) throw new UserError('缺少输入值');
      const mode = fieldString(ctx.params, 'mode', 'number');
      const op = fieldString(ctx.params, 'operator', 'gt') as CompareOp;
      const targetText = fieldString(ctx.params, 'target', '0');
      let subject: number | bigint;
      let target: number | bigint;
      let subjectLabel: string;
      if (mode === 'length') {
        if (value.kind === 'number') throw new UserError('长度模式只支持字节数组或字符串输入，当前输入为数值');
        subject = BigInt(valueLength(value));
        const t = parseBigIntFlexible(targetText);
        target = t;
        subjectLabel = value.kind === 'bytes' ? `${value.bytes.length} 字节` : `${valueLength(value)} 个字符`;
      } else {
        const n = tryNumeric(value);
        if (n === null) throw new UserError(`输入值无法解析为数值：${formatValueDetailed(value, 40)}`);
        subject = n;
        target = parseTargetNumber(targetText);
        subjectLabel = formatNumber(subject);
      }
      const cmp = compareNumbers(subject, target);
      const pass = applyOp(cmp, op);
      const opLabel = OP_OPTIONS.find((o) => o.value === op)?.label ?? op;
      const note = `条件判断：${mode === 'length' ? '长度 ' : '数值 '}${subjectLabel} ${opLabel} ${formatNumber(target)} → ${pass ? '真（走“为真”分支）' : '假（走“为假”分支）'}`;
      ctx.log(note);
      return {
        outputs: pass ? { true: value, false: undefined } : { true: undefined, false: value },
        notes: [note],
      };
    },
  },
  {
    type: 'compare',
    title: '比较节点',
    category: 'flow',
    description: '比较两个输入是否相等，输出 1/0、差异详情与差异掩码（XOR）。差异掩码接入“二进制可视化”会自动高亮所有不同的位。',
    tags: ['比较', 'compare', '相等', '差异', 'diff', 'equal'],
    icon: GitCompareArrows,
    width: 320,
    inputs: [
      { id: 'a', label: '输入 A', type: 'any' },
      { id: 'b', label: '输入 B', type: 'any' },
    ],
    outputs: [
      { id: 'equal', label: '是否相等（1/0）', type: 'number' },
      { id: 'detail', label: '差异详情', type: 'string' },
      { id: 'mask', label: '差异掩码（XOR）', type: 'bytes' },
    ],
    fields: [],
    defaultParams: {},
    run(ctx: RunContext) {
      const a = ctx.inputs.a;
      const b = ctx.inputs.b;
      if (!a) throw new UserError('缺少输入 A');
      if (!b) throw new UserError('缺少输入 B');
      const r = compareValues(a, b);
      const note = `比较结果：${r.equal ? '相等' : '不相等'}（${r.detail}）`;
      ctx.log(note);
      const mask = bytesValue(r.mask, r.mask.length > 0 ? { highlightMask: r.mask, note: '差异掩码：为 1 的位表示两输入在该位不同' } : undefined);
      return {
        outputs: {
          equal: { kind: 'number', value: r.equal ? 1 : 0 },
          detail: stringValue(r.detail),
          mask,
        },
        notes: [note],
      };
    },
  },
  {
    type: 'debug-print',
    title: '调试打印',
    category: 'flow',
    description: '把流经的数据原样透传，同时强制把中间结果写入右侧执行日志，便于观察任意位置的中间值。',
    tags: ['调试', 'debug', '打印', 'print', '日志', 'log', '探针'],
    icon: Bug,
    inputs: [{ id: 'in', label: '输入', type: 'any' }],
    outputs: [{ id: 'out', label: '输出（原样透传）', type: 'any' }],
    fields: [
      { key: 'label', label: '日志标签', kind: 'text', placeholder: '例如：XOR 之后' },
      { key: 'detail', label: '打印完整内容（最多 1024 字符）', kind: 'toggle', hint: '关闭时仅打印简短预览；开启后会追加详细值。' },
    ],
    defaultParams: { label: '调试输出', detail: false },
    run(ctx: RunContext) {
      const v = ctx.inputs.in;
      if (!v) throw new UserError('缺少输入');
      const label = fieldString(ctx.params, 'label', '调试输出') || '调试输出';
      const full = fieldBool(ctx.params, 'detail', false);
      const preview = full ? formatValueDetailed(v, 1024) : formatValueShortForLog(v);
      ctx.log(`[调试] [${label}] (${valueTypeName(v)}) ${preview}`);
      return { outputs: { out: v } };
    },
  },
  {
    type: 'breakpoint',
    title: '断点',
    category: 'flow',
    description: '执行到此节点时暂停，展示当前数据并阻断下游；在节点卡片或属性面板点击“继续执行”后才会向下游传递数据。',
    tags: ['断点', 'breakpoint', '暂停', 'pause', '调试'],
    icon: CirclePause,
    inputs: [{ id: 'in', label: '输入', type: 'any' }],
    outputs: [{ id: 'out', label: '输出（暂停后放行）', type: 'any' }],
    fields: [
      { key: 'enabled', label: '启用断点（取消勾选则直接透传）', kind: 'toggle' },
      { key: 'note', label: '断点备注', kind: 'text', placeholder: '可选，例如：检查解密结果' },
    ],
    defaultParams: { enabled: true, note: '' },
    isBreakpoint: true,
    run(ctx: RunContext) {
      const v = ctx.inputs.in;
      if (!v) throw new UserError('缺少输入');
      const note = fieldString(ctx.params, 'note', '');
      ctx.log(`[断点]${note ? `「${note}」` : ''}当前数据：${formatValueShortForLog(v)}`);
      return { outputs: { out: v } };
    },
  },
];

function formatValueShortForLog(v: Parameters<typeof formatValueDetailed>[0]): string {
  if (!v) return '—';
  if (v.kind === 'bytes') {
    const shown = formatValueDetailed({ kind: 'bytes', bytes: v.bytes.subarray(0, 24) }, 200);
    return `${shown.replace(/\n[\s\S]*$/, '')}${v.bytes.length > 24 ? ' …' : ''} (${v.bytes.length} 字节)`;
  }
  if (v.kind === 'string') return JSON.stringify(v.text);
  if (v.kind === 'boolean') return v.value ? 'true' : 'false';
  if (v.kind === 'array') return `[数组：${v.items.length} 项]`;
  return formatNumber(v.value);
}

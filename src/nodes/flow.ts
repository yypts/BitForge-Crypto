import { Bug, CirclePause, GitBranch, GitCompareArrows } from 'lucide-react';
import type { NodeDefinition, RunContext } from './types';
import { fieldBool, fieldString, selectOptions } from './types';
import { UserError, bytesEqual, bytesToHex, hexToBytes, parseBigIntFlexible, utf8Decode, utf8Encode } from '../lib/bytes';
import { booleanValue, bytesValue, compareNumbers, compareValues, formatNumber, formatValueDetailed, stringValue, tryNumeric, valueLength, valueTypeName } from '../lib/values';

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
        options: selectOptions([
          ['number', '输入值（按数值）'],
          ['length', '输入长度（字节数 / 字符数）'],
          ['text', '文本比较（等于/包含/前缀）'],
          ['bytes', '字节比较（Hex 等于/包含/前缀）'],
          ['boolean', '布尔真假'],
        ]),
        hint: '数值/长度模式按数字比较；文本/字节模式支持判断 magic 或 flag 前缀；布尔模式按真值路由。',
      },
      {
        key: 'operator',
        label: '比较运算',
        kind: 'select',
        showIf: (p) => fieldString(p, 'mode', 'number') !== 'boolean',
        options: selectOptions([
          ['eq', '等于 =='],
          ['ne', '不等于 !='],
          ['gt', '大于 >'],
          ['gte', '大于等于 >='],
          ['lt', '小于 <'],
          ['lte', '小于等于 <='],
          ['contains', '包含 (contains)'],
          ['startsWith', '前缀匹配 (startsWith)'],
          ['endsWith', '后缀匹配 (endsWith)'],
        ]),
      },
      {
        key: 'target',
        label: '比较目标值',
        kind: 'text',
        mono: true,
        connectable: true,
        showIf: (p) => fieldString(p, 'mode', 'number') !== 'boolean',
        placeholder: '数值支持 0x/0b；字节模式填 Hex（如 7F454C46）',
      },
    ],
    defaultParams: { mode: 'number', operator: 'gt', target: '0' },
    run(ctx: RunContext) {
      const value = ctx.inputs.value;
      if (!value) throw new UserError('缺少输入值');
      const mode = fieldString(ctx.params, 'mode', 'number');
      const op = fieldString(ctx.params, 'operator', 'gt');
      const targetText = fieldString(ctx.params, 'target', '0');
      let pass = false;
      let note = '';

      if (mode === 'boolean') {
        if (value.kind === 'boolean') pass = value.value;
        else if (value.kind === 'number') pass = value.value !== 0 && value.value !== 0n;
        else if (value.kind === 'string') {
          const s = value.text.trim().toLowerCase();
          pass = s !== '' && s !== 'false' && s !== '0';
        } else if (value.kind === 'bytes') pass = value.bytes.length > 0 && value.bytes.some((b) => b !== 0);
        else pass = value.items.length > 0;
        note = `布尔判断 → ${pass ? '真（走“为真”分支）' : '假（走“为假”分支）'}`;
      } else if (mode === 'text') {
        const text =
          value.kind === 'string'
            ? value.text
            : value.kind === 'bytes'
              ? utf8Decode(value.bytes)
              : value.kind === 'number'
                ? formatNumber(value.value)
                : value.kind === 'boolean'
                  ? String(value.value)
                  : '';
        if (op === 'eq') pass = text === targetText;
        else if (op === 'ne') pass = text !== targetText;
        else if (op === 'contains') pass = text.includes(targetText);
        else if (op === 'startsWith') pass = text.startsWith(targetText);
        else if (op === 'endsWith') pass = text.endsWith(targetText);
        else if (op === 'gt') pass = text > targetText;
        else if (op === 'gte') pass = text >= targetText;
        else if (op === 'lt') pass = text < targetText;
        else if (op === 'lte') pass = text <= targetText;
        else throw new UserError(`文本比较不支持运算符：${op}`);
        note = `文本条件：“${text.slice(0, 24)}” ${op} “${targetText.slice(0, 24)}” → ${pass ? '真（走“为真”分支）' : '假（走“为假”分支）'}`;
      } else if (mode === 'bytes') {
        const actual =
          value.kind === 'bytes'
            ? value.bytes
            : value.kind === 'string'
              ? utf8Encode(value.text)
              : null;
        if (!actual) throw new UserError(`字节比较需要字节数组或字符串，当前为${valueTypeName(value)}`);
        const expected = hexToBytes(targetText, { padOdd: true });
        if (op === 'eq') pass = bytesEqual(actual, expected);
        else if (op === 'ne') pass = !bytesEqual(actual, expected);
        else if (op === 'startsWith') pass = actual.length >= expected.length && expected.every((b, i) => actual[i] === b);
        else if (op === 'endsWith') {
          pass = actual.length >= expected.length && expected.every((b, i) => actual[actual.length - expected.length + i] === b);
        } else if (op === 'contains') {
          pass = expected.length === 0;
          for (let i = 0; !pass && i <= actual.length - expected.length; i++) {
            if (expected.every((b, j) => actual[i + j] === b)) pass = true;
          }
        } else {
          throw new UserError(`字节比较不支持运算符：${op}`);
        }
        note = `字节条件（${op} ${bytesToHex(expected, true, '')}）→ ${pass ? '真（走“为真”分支）' : '假（走“为假”分支）'}`;
      } else {
        let subject: number | bigint;
        let target: number | bigint;
        let subjectLabel: string;
        if (mode === 'length') {
          if (value.kind === 'number') throw new UserError('长度模式只支持字节数组或字符串输入，当前输入为数值');
          subject = BigInt(valueLength(value));
          target = parseBigIntFlexible(targetText);
          subjectLabel = value.kind === 'bytes' ? `${value.bytes.length} 字节` : `${valueLength(value)} 个字符`;
        } else {
          const n = tryNumeric(value);
          if (n === null) throw new UserError(`输入值无法解析为数值：${formatValueDetailed(value, 40)}`);
          subject = n;
          target = parseTargetNumber(targetText);
          subjectLabel = formatNumber(subject);
        }
        const cmp = compareNumbers(subject, target);
        pass = applyOp(cmp, op as CompareOp);
        const opLabel = OP_OPTIONS.find((o) => o.value === op)?.label ?? op;
        note = `条件判断：${mode === 'length' ? '长度 ' : '数值 '}${subjectLabel} ${opLabel} ${formatNumber(target)} → ${pass ? '真（走“为真”分支）' : '假（走“为假”分支）'}`;
      }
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
      { id: 'bool', label: '是否相等（布尔）', type: 'boolean' },
      { id: 'detail', label: '差异详情', type: 'string' },
      { id: 'mask', label: '差异掩码（XOR）', type: 'bytes' },
    ],
    fields: [
      {
        key: 'mode',
        label: '比较模式',
        kind: 'select',
        options: selectOptions([
          ['strict', '标准比较（区分大小写）'],
          ['hex-ci', '文本/Hex 忽略大小写'],
          ['hex-bytes', 'Hex 文本与原始字节等价'],
        ]),
      },
    ],
    defaultParams: { mode: 'strict' },
    run(ctx: RunContext) {
      const a = ctx.inputs.a;
      const b = ctx.inputs.b;
      if (!a) throw new UserError('缺少输入 A');
      if (!b) throw new UserError('缺少输入 B');
      const mode = fieldString(ctx.params, 'mode', 'strict');
      let lhs = a;
      let rhs = b;
      if (mode === 'hex-ci' && a.kind === 'string' && b.kind === 'string') {
        lhs = stringValue(a.text.trim().toLowerCase());
        rhs = stringValue(b.text.trim().toLowerCase());
      } else if (mode === 'hex-bytes') {
        if (a.kind === 'string' && b.kind === 'bytes') {
          try { lhs = bytesValue(hexToBytes(a.text, { padOdd: true })); } catch { /* fallback */ }
        } else if (a.kind === 'bytes' && b.kind === 'string') {
          try { rhs = bytesValue(hexToBytes(b.text, { padOdd: true })); } catch { /* fallback */ }
        } else if (a.kind === 'string' && b.kind === 'string') {
          lhs = stringValue(a.text.replace(/\s+/g, '').toLowerCase());
          rhs = stringValue(b.text.replace(/\s+/g, '').toLowerCase());
        }
      }
      const r = compareValues(lhs, rhs);
      const note = `比较结果：${r.equal ? '相等' : '不相等'}（${r.detail}）`;
      ctx.log(note);
      const mask = bytesValue(r.mask, r.mask.length > 0 ? { highlightMask: r.mask, note: '差异掩码：为 1 的位表示两输入在该位不同' } : undefined);
      return {
        outputs: {
          equal: { kind: 'number', value: r.equal ? 1 : 0 },
          bool: booleanValue(r.equal),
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

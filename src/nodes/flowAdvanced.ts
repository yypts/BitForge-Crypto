import { Binary, GitCompareArrows, PlusCircle, Repeat, Variable } from 'lucide-react';
import type { NodeDefinition, RunContext } from './types';
import { fieldBool, fieldString, requireInt, selectOptions } from './types';
import type { PortDef, Params, PortValue, VariableScope, VariableType } from '../types';
import { UserError, concatBytes, parseBigIntFlexible } from '../lib/bytes';
import {
  arrayValue,
  booleanValue,
  bytesValue,
  compareNumbers,
  compareValues,
  formatNumber,
  formatValueShort,
  numberValue,
  stringValue,
  tryNumeric,
  valueToBigInt,
  valueTypeName,
} from '../lib/values';
import {
  isValidVariableName,
  parseTypedValue,
  scopeLabel,
  variableValueToText,
} from '../lib/variables';

const SCOPE_OPTIONS = selectOptions([
  ['global', '全局变量（本轮运行内共享，循环 / 子工作流均可读写）'],
  ['local', '局部变量（当前作用域：循环每轮 / 子工作流内独立）'],
]);

const TYPE_OPTIONS = selectOptions([
  ['string', '字符串'],
  ['number', '数字'],
  ['bytes', '字节数组（Hex）'],
  ['boolean', '布尔值（true / false）'],
]);

function parseScope(params: Params): VariableScope {
  return fieldString(params, 'scope', 'global') === 'local' ? 'local' : 'global';
}

function parseVarType(params: Params, key: string, fallback: VariableType = 'string'): VariableType {
  const raw = fieldString(params, key, fallback);
  return raw === 'number' || raw === 'bytes' || raw === 'boolean' || raw === 'string' ? raw : fallback;
}

function requireVarName(params: Params, key = 'name', label = '变量名'): string {
  const raw = fieldString(params, key, '').trim();
  if (!raw) throw new UserError(`${label}不能为空`);
  if (!isValidVariableName(raw)) {
    throw new UserError(`${label} “${raw}” 不合法：需以字母、下划线或中文开头，只能包含字母、数字、下划线与中文，且不能包含空格`);
  }
  return raw;
}

function compareOpLabel(op: string): string {
  return { eq: '==', ne: '!=', gt: '>', gte: '≥', lt: '<', lte: '≤' }[op] ?? op;
}

function applyCompareOp(cmp: -1 | 0 | 1, op: string): boolean {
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
    default:
      throw new UserError(`未知的比较运算符：${op}`);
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

function parseInitialInput(raw: string): PortValue | undefined {
  const t = raw.trim();
  if (t === '') return undefined;
  try {
    return numberValue(parseBigIntFlexible(t));
  } catch {
    return stringValue(raw);
  }
}

function operandFromParam(params: Params, typeKey: string, valueKey: string, label: string): PortValue {
  const type = parseVarType(params, typeKey, 'string');
  const raw = fieldString(params, valueKey, '');
  return parseTypedValue(type, raw, label);
}

/* ------------------------------------------------------------------ */
/* 变量节点                                                             */
/* ------------------------------------------------------------------ */

export const varSetNode: NodeDefinition = {
  type: 'var-set',
  title: '变量设置',
  category: 'flow',
  description: '给全局或局部变量直接赋值（字符串 / 数字 / 字节数组 / 布尔值）。连接值输入端口时以端口值为准，否则解析参数中的默认值。',
  tags: ['变量', '设置', '赋值', 'variable', 'set', '全局', '局部'],
  icon: PlusCircle,
  width: 300,
  inputs: [{ id: 'value', label: '值（可选，优先）', type: 'any', optional: true }],
  outputs: [{ id: 'value', label: '写入的值', type: 'any' }],
  fields: [
    { key: 'name', label: '变量名', kind: 'text', mono: true, placeholder: '例如：counter' },
    { key: 'scope', label: '作用域', kind: 'select', options: SCOPE_OPTIONS, hint: '全局变量可在分支、循环与子工作流之间共享；局部变量在循环每轮 / 子工作流调用内独立。' },
    { key: 'varType', label: '默认值类型（未连接输入时）', kind: 'select', options: TYPE_OPTIONS },
    { key: 'value', label: '默认值', kind: 'textarea', rows: 2, mono: true, hint: '按所选类型解析：数字支持 0x 前缀；字节数组填写 Hex；布尔值填写 true / false。' },
  ],
  defaultParams: { name: 'counter', scope: 'global', varType: 'number', value: '0' },
  varWrites: (p) => [fieldString(p, 'name', '').trim()].filter(Boolean),
  run(ctx: RunContext) {
    const name = requireVarName(ctx.params);
    const scope = parseScope(ctx.params);
    let value: PortValue;
    if (ctx.inputs.value) value = ctx.inputs.value;
    else value = parseTypedValue(parseVarType(ctx.params, 'varType', 'string'), fieldString(ctx.params, 'value', ''), `变量“${name}”的默认值`);
    ctx.vars.set(name, value, scope);
    const msg = `设置${scopeLabel(scope)}变量 ${name} = ${formatValueShort(value, 12)}（${valueTypeName(value)}）`;
    ctx.log(msg);
    return { outputs: { value }, notes: [msg] };
  },
};

export const varGetNode: NodeDefinition = {
  type: 'var-get',
  title: '变量读取',
  category: 'flow',
  description: '读取全局或局部变量的当前值。局部作用域会优先查找当前循环 / 子工作流帧（其中包括循环索引 i、index、iteration 等），再回退到全局变量。',
  tags: ['变量', '读取', 'get', 'variable', '循环索引', 'index', 'i'],
  icon: Variable,
  width: 300,
  inputs: [],
  outputs: [{ id: 'value', label: '变量值', type: 'any' }],
  fields: [
    { key: 'name', label: '变量名', kind: 'text', mono: true, placeholder: '例如：counter、i、index' },
    { key: 'scope', label: '作用域', kind: 'select', options: SCOPE_OPTIONS, hint: '“局部”作用域从最内层局部帧向外查找并回退到全局；在循环体子工作流中可读取 i / index / iteration（当前迭代索引）与 item / value（当前循环输入）。' },
    { key: 'defaultType', label: '变量不存在时的默认值类型', kind: 'select', options: TYPE_OPTIONS, hint: '默认值留空且变量不存在时会报错，便于发现拼写错误。' },
    { key: 'defaultValue', label: '变量不存在时的默认值（可留空）', kind: 'text', mono: true },
  ],
  defaultParams: { name: 'counter', scope: 'local', defaultType: 'number', defaultValue: '' },
  varReads: (p) => [fieldString(p, 'name', '').trim()].filter(Boolean),
  run(ctx: RunContext) {
    const name = requireVarName(ctx.params);
    const scope = parseScope(ctx.params);
    let value = ctx.vars.get(name, scope);
    let from = `${scopeLabel(scope)}变量`;
    if (value === undefined && scope === 'local' && ctx.vars.get(name, 'global') !== undefined) {
      from = '局部未定义，回退到全局变量';
    }
    if (value === undefined) {
      const raw = fieldString(ctx.params, 'defaultValue', '');
      if (raw !== '') {
        value = parseTypedValue(parseVarType(ctx.params, 'defaultType', 'string'), raw, `变量“${name}”的默认值`);
        from = '变量未定义，使用默认值';
      } else {
        throw new UserError(
          `变量 “${name}” 未定义（作用域：${scopeLabel(scope)}）。请先使用“变量设置 / 变量运算”初始化，或在参数中填写默认值。`,
        );
      }
    }
    const msg = `读取${from} ${name} = ${formatValueShort(value, 12)}（${valueTypeName(value)}）`;
    ctx.log(msg);
    return { outputs: { value }, notes: [msg] };
  },
};

export const varOpNode: NodeDefinition = {
  type: 'var-op',
  title: '变量运算',
  category: 'flow',
  description: '对已有数值变量执行加、减、乘、整除、取模、自增、自减并将结果写回变量，适合在循环中累加、计数。',
  tags: ['变量', '运算', '累加', '计数', '自增', 'variable', 'op', 'inc', 'dec'],
  icon: GitCompareArrows,
  width: 300,
  inputs: [{ id: 'operand', label: '操作数（可选，优先）', type: 'any', optional: true }],
  outputs: [
    { id: 'value', label: '运算后的值', type: 'any' },
    { id: 'previous', label: '运算前的值', type: 'any' },
  ],
  fields: [
    { key: 'name', label: '变量名', kind: 'text', mono: true, placeholder: '例如：counter' },
    { key: 'scope', label: '作用域', kind: 'select', options: SCOPE_OPTIONS },
    {
      key: 'op',
      label: '运算类型',
      kind: 'select',
      options: selectOptions([
        ['add', '加 +'],
        ['sub', '减 −'],
        ['mul', '乘 ×'],
        ['div', '整除 ÷（向零截断）'],
        ['mod', '取模 mod'],
        ['inc', '自增 +1'],
        ['dec', '自减 −1'],
      ]),
    },
    { key: 'operandType', label: '操作数类型（未连接输入时）', kind: 'select', options: TYPE_OPTIONS, hint: '运算会把变量与操作数都转换为整数（BigInt）后计算，仅支持整数。' },
    { key: 'operand', label: '操作数默认值（自增 / 自减时忽略）', kind: 'text', mono: true, placeholder: '例如：1 或 0x10' },
  ],
  defaultParams: { name: 'counter', scope: 'global', op: 'inc', operandType: 'number', operand: '1' },
  varReads: (p) => [fieldString(p, 'name', '').trim()].filter(Boolean),
  varWrites: (p) => [fieldString(p, 'name', '').trim()].filter(Boolean),
  run(ctx: RunContext) {
    const name = requireVarName(ctx.params);
    const scope = parseScope(ctx.params);
    const op = fieldString(ctx.params, 'op', 'inc');
    if (scope === 'local' && !ctx.vars.hasOwn(name, 'local') && ctx.vars.hasOwn(name, 'global')) {
      throw new UserError(
        `局部变量 “${name}” 未在局部作用域初始化，但存在同名全局变量；若要修改全局变量请将作用域改为“全局”，或先用「变量设置（局部）」初始化`,
      );
    }
    const previous = ctx.vars.get(name, scope);
    if (previous === undefined) {
      throw new UserError(`变量 “${name}” 未定义，无法进行运算（请先使用“变量设置”初始化该变量）`);
    }
    const prevNum = valueToBigInt(previous, `变量 “${name}”`);
    let operand: bigint;
    if (op === 'inc' || op === 'dec') {
      operand = 1n;
    } else if (ctx.inputs.operand) {
      operand = valueToBigInt(ctx.inputs.operand, '操作数输入');
    } else {
      const raw = fieldString(ctx.params, 'operand', '0').trim();
      try {
        operand = parseBigIntFlexible(raw);
      } catch {
        const n = Number(raw);
        if (raw !== '' && Number.isFinite(n) && Number.isInteger(n)) operand = BigInt(n);
        else throw new UserError(`操作数默认值 “${raw}” 无法解析为整数`);
      }
    }
    let result: bigint;
    let symbol: string;
    switch (op) {
      case 'add':
      case 'inc':
        result = prevNum + operand;
        symbol = '+';
        break;
      case 'sub':
      case 'dec':
        result = prevNum - operand;
        symbol = '−';
        break;
      case 'mul':
        result = prevNum * operand;
        symbol = '×';
        break;
      case 'div':
        if (operand === 0n) throw new UserError('变量运算的除数不能为 0');
        result = prevNum / operand;
        symbol = '÷';
        break;
      case 'mod':
        if (operand === 0n) throw new UserError('变量运算的模数不能为 0');
        result = prevNum % operand;
        symbol = 'mod';
        break;
      default:
        throw new UserError(`未知的变量运算类型：${op}`);
    }
    const next = numberValue(result);
    ctx.vars.set(name, next, scope);
    const msg = `${scopeLabel(scope)}变量 ${name}：${prevNum.toString()} ${symbol} ${operand.toString()} = ${result.toString()}`;
    ctx.log(msg);
    return { outputs: { value: next, previous }, notes: [msg] };
  },
};

export const varConcatNode: NodeDefinition = {
  type: 'var-concat',
  title: '变量拼接',
  category: 'flow',
  description: '把操作数拼接到已有变量末尾：变量与操作数均为字节数组时执行字节拼接，否则转换为文本（字节数组按大写 Hex）执行字符串拼接。',
  tags: ['变量', '拼接', 'concat', 'append', '字节拼接', '字符串拼接'],
  icon: Binary,
  width: 300,
  inputs: [{ id: 'operand', label: '拼接内容（可选，优先）', type: 'any', optional: true }],
  outputs: [{ id: 'value', label: '拼接后的值', type: 'any' }],
  fields: [
    { key: 'name', label: '变量名', kind: 'text', mono: true, placeholder: '例如：result' },
    { key: 'scope', label: '作用域', kind: 'select', options: SCOPE_OPTIONS },
    { key: 'operandType', label: '拼接内容类型（未连接输入时）', kind: 'select', options: TYPE_OPTIONS },
    { key: 'operand', label: '拼接内容默认值', kind: 'text', mono: true, hint: '字节数组类型填写 Hex；两侧均为字节数组时结果仍为字节数组，否则按文本拼接（字节数组转大写 Hex）。' },
  ],
  defaultParams: { name: 'result', scope: 'global', operandType: 'string', operand: '!' },
  varReads: (p) => [fieldString(p, 'name', '').trim()].filter(Boolean),
  varWrites: (p) => [fieldString(p, 'name', '').trim()].filter(Boolean),
  run(ctx: RunContext) {
    const name = requireVarName(ctx.params);
    const scope = parseScope(ctx.params);
    const current = ctx.vars.get(name, scope);
    if (current === undefined) throw new UserError(`变量 “${name}” 未定义，无法拼接（请先使用“变量设置”初始化该变量）`);
    const operand = ctx.inputs.operand ?? operandFromParam(ctx.params, 'operandType', 'operand', '拼接内容');
    let result: PortValue;
    let modeLabel: string;
    if (current.kind === 'bytes' && operand.kind === 'bytes') {
      result = bytesValue(concatBytes(current.bytes, operand.bytes));
      modeLabel = `字节数组拼接（${current.bytes.length} + ${operand.bytes.length} 字节）`;
    } else {
      const s = variableValueToText(current) + variableValueToText(operand);
      result = stringValue(s);
      modeLabel = `字符串拼接（${s.length} 个字符）`;
    }
    ctx.vars.set(name, result, scope);
    const msg = `${scopeLabel(scope)}变量 ${name} 拼接：${modeLabel} → ${formatValueShort(result, 14)}`;
    ctx.log(msg);
    return { outputs: { value: result }, notes: [msg] };
  },
};

export const varCompareNode: NodeDefinition = {
  type: 'var-compare',
  title: '变量比较',
  category: 'flow',
  description: '把变量与操作数比较（等于 / 不等于 / 大于 / 小于等），输出布尔结果。两侧均可解析为数值时按数值比较，字节数组按无符号字典序，其余按文本比较。',
  tags: ['变量', '比较', 'compare', '布尔', 'boolean', '条件'],
  icon: GitCompareArrows,
  width: 300,
  inputs: [{ id: 'operand', label: '比较对象（可选，优先）', type: 'any', optional: true }],
  outputs: [{ id: 'result', label: '比较结果（布尔值）', type: 'boolean' }],
  fields: [
    { key: 'name', label: '变量名', kind: 'text', mono: true, placeholder: '例如：counter' },
    { key: 'scope', label: '作用域', kind: 'select', options: SCOPE_OPTIONS },
    {
      key: 'operator',
      label: '比较运算',
      kind: 'select',
      options: selectOptions([
        ['eq', '等于 =='],
        ['ne', '不等于 !='],
        ['gt', '大于 >'],
        ['gte', '大于等于 ≥'],
        ['lt', '小于 <'],
        ['lte', '小于等于 ≤'],
      ]),
    },
    { key: 'operandType', label: '比较对象类型（未连接输入时）', kind: 'select', options: TYPE_OPTIONS },
    { key: 'operand', label: '比较对象默认值', kind: 'text', mono: true, placeholder: '例如：5 或 true' },
  ],
  defaultParams: { name: 'counter', scope: 'global', operator: 'lt', operandType: 'number', operand: '5' },
  varReads: (p) => [fieldString(p, 'name', '').trim()].filter(Boolean),
  run(ctx: RunContext) {
    const name = requireVarName(ctx.params);
    const scope = parseScope(ctx.params);
    const current = ctx.vars.get(name, scope);
    if (current === undefined) throw new UserError(`变量 “${name}” 未定义，无法比较`);
    const operand = ctx.inputs.operand ?? operandFromParam(ctx.params, 'operandType', 'operand', '比较对象');
    const op = fieldString(ctx.params, 'operator', 'eq');
    let result: boolean;
    if (op === 'eq') result = compareValues(current, operand).equal;
    else if (op === 'ne') result = !compareValues(current, operand).equal;
    else {
      const na = tryNumeric(current);
      const nb = tryNumeric(operand);
      if (na !== null && nb !== null) {
        result = applyCompareOp(compareNumbers(na, nb), op);
      } else if (current.kind === 'bytes' && operand.kind === 'bytes') {
        const len = Math.max(current.bytes.length, operand.bytes.length);
        let cmp: -1 | 0 | 1 = 0;
        for (let i = 0; i < len; i++) {
          const a = i < current.bytes.length ? current.bytes[i] : -1;
          const b = i < operand.bytes.length ? operand.bytes[i] : -1;
          if (a !== b) {
            cmp = a < b ? -1 : 1;
            break;
          }
        }
        result = applyCompareOp(cmp, op);
      } else {
        const sa = variableValueToText(current);
        const sb = variableValueToText(operand);
        result = applyCompareOp(sa < sb ? -1 : sa > sb ? 1 : 0, op);
      }
    }
    const msg = `${scopeLabel(scope)}变量 ${name}（${formatValueShort(current, 8)}） ${compareOpLabel(op)} ${formatValueShort(operand, 8)} → ${result ? 'true（真）' : 'false（假）'}`;
    ctx.log(msg);
    return { outputs: { result: booleanValue(result) }, notes: [msg] };
  },
};

/* ------------------------------------------------------------------ */
/* 循环节点                                                             */
/* ------------------------------------------------------------------ */

export const MAX_LOOP_HISTORY = 500;

const loopNode: NodeDefinition = {
  type: 'loop',
  title: '循环（子工作流·旧版）',
  category: 'flow',
  description: 'For（指定次数）或 While（基于条件）循环：把上游输入作为循环体输入，循环体可选内置预设或自定义子工作流（内部通过变量读取 i / index / iteration / item 访问当前迭代索引与输入），支持反馈、最大迭代上限保护与最后 / 全部结果输出。',
  tags: ['循环', 'loop', 'for', 'while', '迭代', 'iteration', '循环体'],
  icon: Repeat,
  width: 340,
  inputs: (params) => {
    const extra = Math.max(0, Math.min(8, Math.trunc(Number(params.extraInputs ?? 0) || 0)));
    const ports: PortDef[] = [
      { id: 'in', label: '循环输入（可选）', type: 'any', optional: true, description: '作为循环体的初始输入；未连接时使用参数“初始输入”' },
    ];
    for (let i = 1; i <= extra; i++) {
      ports.push({
        id: `in${i + 1}`,
        label: `附加输入 ${i + 1}（透传不变量）`,
        type: 'any',
        optional: true,
        description: `对应循环体子工作流的第 ${i + 1} 个输入端口`,
      });
    }
    return ports;
  },
  outputs: [
    { id: 'result', label: '循环结果（最后 / 全部）', type: 'any' },
    { id: 'iterations', label: '实际迭代次数', type: 'number' },
    { id: 'index', label: '最后索引', type: 'number' },
    { id: 'extras', label: '附加输出数组', type: 'array' },
    { id: 'history', label: '迭代历史（文本）', type: 'string' },
  ],
  fields: [
    { key: 'loopType', label: '循环类型', kind: 'select', options: selectOptions([['for', 'For 循环（指定次数）'], ['while', 'While 循环（基于条件）']]) },
    { key: 'count', label: 'For 循环次数', kind: 'number', min: 0, connectable: true, showIf: (p) => fieldString(p, 'loopType', 'for') === 'for', hint: '次数不能超过最大迭代上限；支持连线覆盖。' },
    { key: 'whileSubject', label: 'While 条件判断对象', kind: 'select', options: selectOptions([['index', '下一轮迭代索引（0 起）'], ['variable', '变量当前值']]), showIf: (p) => fieldString(p, 'loopType', 'for') === 'while' },
    { key: 'whileVariable', label: 'While 条件变量名', kind: 'text', mono: true, placeholder: '例如：counter', showIf: (p) => fieldString(p, 'loopType', 'for') === 'while' && fieldString(p, 'whileSubject', 'index') === 'variable', hint: '每轮开始前读取该变量（局部优先并回退全局）并与目标值比较；可在循环体子工作流中用“变量运算”修改它。' },
    { key: 'whileOperator', label: 'While 比较运算', kind: 'select', options: selectOptions([['lt', '小于 <'], ['lte', '小于等于 ≤'], ['gt', '大于 >'], ['gte', '大于等于 ≥'], ['eq', '等于 =='], ['ne', '不等于 !=']]), showIf: (p) => fieldString(p, 'loopType', 'for') === 'while' },
    { key: 'whileTarget', label: 'While 比较目标值', kind: 'text', mono: true, connectable: true, placeholder: '例如：5', showIf: (p) => fieldString(p, 'loopType', 'for') === 'while' },
    { key: 'maxIterations', label: '最大迭代次数上限（保护）', kind: 'number', min: 1, max: 1000000, hint: 'While 条件始终为真时到达上限后自动停止并在日志中提示，防止死循环；For 次数超过上限会直接报错。' },
    {
      key: 'bodySource',
      label: '循环体来源',
      kind: 'select',
      options: selectOptions([
        ['increment', '内置：数值输入每轮 +1'],
        ['counter', '内置：计数器（第 k 轮输出 k）'],
        ['subflow', '自定义：使用子工作流作为循环体'],
      ]),
      hint: '自定义循环体请选择已封装的子工作流：它最多有 1 个输入端口（接收本轮输入）与至少 1 个输出端口（首个输出作为本轮结果）。',
    },
    {
      key: 'extraInputs',
      label: '附加输入端口数（透传给子工作流）',
      kind: 'number',
      min: 0,
      max: 8,
      showIf: (p) => fieldString(p, 'bodySource', 'increment') === 'subflow',
      hint: '为多输入循环体子工作流开放 in2、in3… 端口，透传密钥/常量等循环不变量。',
    },
    {
      key: 'initialType',
      label: '初始输入类型',
      kind: 'select',
      options: selectOptions([['auto', '自动推断'], ['number', '数字'], ['string', '文本'], ['hex', '字节（Hex）'], ['boolean', '布尔']]),
      hint: '指定未连接输入端口时“初始输入”参数的解析类型。',
    },
    {
      key: 'bodySubflow',
      label: '循环体子工作流',
      kind: 'subflow',
      showIf: (p) => fieldString(p, 'bodySource', 'increment') === 'subflow',
      hint: '在循环体内部可用“变量读取”访问局部变量：i / index（0 起索引）、iteration（1 起序号）、item / value（本轮输入）；用“变量运算（全局）”可对全局计数器累加。',
    },
    { key: 'feedback', label: '将本轮结果反馈为下一轮输入', kind: 'toggle', hint: '开启时下一轮输入 = 本轮输出（适合累加 / 迭代变换）；关闭时每轮都使用同一初始输入（适合并行尝试不同索引）。' },
    { key: 'outputMode', label: '结果输出方式', kind: 'select', options: selectOptions([['last', '只输出最后一次迭代结果'], ['all', '输出所有迭代结果的数组']]), hint: '选择“全部”时 result 输出数组类型，可连接“输出显示 / 候选评分筛选”等节点。' },
    { key: 'initial', label: '初始输入（未连接输入端口时）', kind: 'text', mono: true, placeholder: '例如：0 或 hello', hint: '整数会解析为数值，其余按字符串处理；计数器模式忽略此项。' },
    { key: 'logIterations', label: '记录每轮迭代日志', kind: 'toggle', hint: '开启后逐轮记录“当前输入 → 当前输出”，并附带循环体子工作流的前几条内部日志。' },
  ],
  defaultParams: {
    loopType: 'for',
    extraInputs: 0,
    initialType: 'auto',
    count: 3,
    whileSubject: 'index',
    whileVariable: 'counter',
    whileOperator: 'lt',
    whileTarget: '5',
    maxIterations: 1000,
    bodySource: 'increment',
    bodySubflow: '',
    feedback: true,
    outputMode: 'last',
    initial: '0',
    logIterations: true,
  },
  varReads: (p) => (fieldString(p, 'loopType', 'for') === 'while' && fieldString(p, 'whileSubject', 'index') === 'variable' ? [fieldString(p, 'whileVariable', '').trim()].filter(Boolean) : []),
  varWrites: () => ['*'],
  async run(ctx: RunContext) {
    const loopType = fieldString(ctx.params, 'loopType', 'for') === 'while' ? 'while' : 'for';
    const maxIter = requireInt(ctx.params, 'maxIterations', '最大迭代次数上限');
    if (maxIter < 1 || maxIter > 1_000_000) throw new UserError('最大迭代次数上限必须在 1–1000000 之间');
    const bodySource = fieldString(ctx.params, 'bodySource', 'increment');
    const feedback = fieldBool(ctx.params, 'feedback', true);
    const outputMode = fieldString(ctx.params, 'outputMode', 'last') === 'all' ? 'all' : 'last';
    const logIterations = fieldBool(ctx.params, 'logIterations', true);

    let countFor = 0;
    if (loopType === 'for') {
      countFor = requireInt(ctx.params, 'count', 'For 循环次数');
      if (countFor < 0) throw new UserError('For 循环次数不能为负数');
      if (countFor > maxIter) throw new UserError(`For 循环次数（${countFor}）超过最大迭代上限（${maxIter}），已被保护性拒绝，请提高上限或减少次数`);
    }
    const whileSubject = fieldString(ctx.params, 'whileSubject', 'index') === 'variable' ? 'variable' : 'index';
    const whileVariable = fieldString(ctx.params, 'whileVariable', 'counter').trim();
    const whileOperator = fieldString(ctx.params, 'whileOperator', 'lt');
    const whileTargetText = fieldString(ctx.params, 'whileTarget', '5');

    let subflowId = '';
    let subMeta: ReturnType<RunContext['getSubflowDef']>;
    if (bodySource === 'subflow') {
      subflowId = fieldString(ctx.params, 'bodySubflow', '').trim();
      if (!subflowId) throw new UserError('循环体来源选择了“子工作流”，但尚未选择循环体子工作流');
      subMeta = ctx.getSubflowDef(subflowId);
      if (!subMeta) throw new UserError(`找不到循环体子工作流（ID：${subflowId}），请先在“子工作流”面板中创建或选择`);
      // 支持多输入子工作流：第 1 个端口为本轮迭代状态，其余端口从 in2/in3... 透传或自动注入 index/iteration
      if (subMeta.outputs.length < 1) {
        throw new UserError(`循环体子工作流「${subMeta.name}」至少需要定义 1 个输出端口（首个输出端口作为本轮迭代结果）`);
      }
    } else if (bodySource !== 'increment' && bodySource !== 'counter') {
      throw new UserError(`未知的循环体来源：${bodySource}`);
    }

    const initialType = fieldString(ctx.params, 'initialType', 'auto');
    const initialRaw = fieldString(ctx.params, 'initial', '0');
    let initial: PortValue | undefined = ctx.inputs.in;
    if (initial === undefined) {
      if (initialType === 'auto') {
        initial = parseInitialInput(initialRaw);
      } else if (initialRaw.trim() !== '' || initialType === 'string') {
        initial = parseTypedValue(initialType as 'string' | 'number' | 'bytes' | 'boolean', initialRaw, '初始输入');
      }
    }
    let current: PortValue | undefined = initial;
    const results: PortValue[] = [];
    const history: string[] = [];
    let historyTruncated = 0;
    let lastExtras: PortValue[] = [];
    let iteration = 0;
    let protectedStop = false;
    const condDesc = loopType === 'while'
      ? `${whileSubject === 'variable' ? whileVariable : 'index'} ${compareOpLabel(whileOperator)} ${whileTargetText}`
      : '';
    ctx.log(
      `${loopType === 'for' ? `For 循环开始：计划 ${countFor} 次` : `While 循环开始：条件 ${condDesc}`}，最大迭代上限 ${maxIter}；循环体：${
        bodySource === 'increment' ? '内置“数值 +1”' : bodySource === 'counter' ? '内置计数器' : `子工作流「${subMeta!.name}」`
      }；${feedback ? '开启结果反馈' : '关闭结果反馈'}；输出：${outputMode === 'all' ? '全部迭代结果数组' : '最后一次结果'}；初始输入：${initial !== undefined ? formatValueShort(initial, 10) : '(无)'}`,
    );

    while (true) {
      if (ctx.isCancelled()) break;
      let shouldRun: boolean;
      if (loopType === 'for') {
        shouldRun = iteration < countFor;
      } else {
        if (iteration >= maxIter) {
          protectedStop = true;
          break;
        }
        let subject: number | bigint;
        let subjLabel: string;
        if (whileSubject === 'variable') {
          if (!isValidVariableName(whileVariable)) throw new UserError('While 条件变量名不合法或为空');
          const v = ctx.vars.get(whileVariable, 'local');
          if (v === undefined) throw new UserError(`While 条件变量 “${whileVariable}” 未定义，请先用变量节点设置或在工作流变量定义中初始化`);
          const n = tryNumeric(v);
          if (n === null) throw new UserError(`While 条件变量 “${whileVariable}” 不是数值（当前为${valueTypeName(v)}），无法比较`);
          subject = n;
          subjLabel = `${whileVariable}=${formatNumber(n)}`;
        } else {
          subject = BigInt(iteration);
          subjLabel = `下一轮索引 ${iteration}`;
        }
        const target = parseTargetNumber(whileTargetText);
        shouldRun = applyCompareOp(compareNumbers(subject, target), whileOperator);
        if (logIterations) ctx.log(`While 条件判断（第 ${iteration + 1} 轮之前）：${subjLabel} ${compareOpLabel(whileOperator)} ${formatNumber(target)} → ${shouldRun ? '真，继续迭代' : '假，结束循环'}`);
      }
      if (!shouldRun) break;

      const idx = iteration;
      const totalLabel = loopType === 'for' ? countFor : maxIter;
      ctx.report({
        text: `第 ${idx + 1}${loopType === 'for' ? ` / ${countFor}` : ''} 次迭代${current !== undefined ? ` · 当前输入 ${formatValueShort(current, 6)}` : ''}`,
        iteration: idx + 1,
        total: totalLabel,
        ratio: loopType === 'for' && countFor > 0 ? idx / countFor : undefined,
      });

      let iterationResult: PortValue | undefined;
      let bodyLogs: string[] = [];
      // descriptions below

      if (bodySource === 'subflow') {
        const meta = subMeta!;
        const subInputs: Record<string, PortValue | undefined> = {};
        if (meta.inputs.length >= 1) subInputs[meta.inputs[0].id] = current;
        for (let k = 1; k < meta.inputs.length; k++) {
          const sp = meta.inputs[k];
          const extraVal = ctx.inputs[`in${k + 1}`] ?? ctx.inputs[sp.id];
          if (extraVal !== undefined) {
            subInputs[sp.id] = extraVal;
          } else {
            const nameLower = (sp.label || sp.id).trim().toLowerCase();
            if (nameLower === 'i' || nameLower === 'index' || sp.id === 'index' || sp.id === 'i') {
              subInputs[sp.id] = numberValue(BigInt(idx));
            } else if (nameLower === 'iteration' || sp.id === 'iteration') {
              subInputs[sp.id] = numberValue(BigInt(idx + 1));
            }
          }
        }
        const locals: Record<string, PortValue> = {
          i: numberValue(BigInt(idx)),
          index: numberValue(BigInt(idx)),
          iteration: numberValue(BigInt(idx + 1)),
        };
        if (current !== undefined) {
          locals.item = current;
          locals.value = current;
          locals.loop_input = current;
        }
        const r = await ctx.runSubflow(subflowId, subInputs, { locals });
        bodyLogs = r.logs.flatMap((l) => l.messages.map((m) => `${l.title}：${m}`));
        if (!r.ok) {
          throw new UserError(`循环体子工作流「${meta.name}」在第 ${idx + 1} 次迭代失败：${r.error ?? '未知错误'}`);
        }
        const firstOut = meta.outputs[0];
        iterationResult = r.outputs[firstOut.id];
        if (meta.outputs.length > 1) {
          lastExtras = meta.outputs
            .slice(1)
            .map((o) => r.outputs[o.id])
            .filter((x): x is PortValue => x !== undefined);
        }
      } else if (bodySource === 'increment') {
        if (current === undefined) throw new UserError('循环体“数值 +1”需要数值输入：请连接“循环输入”端口或设置“初始输入”');
        const next = valueToBigInt(current, '循环输入') + 1n;
        iterationResult = numberValue(next);
      } else {
        iterationResult = numberValue(BigInt(idx + 1));
      }

      const inputDesc = current !== undefined ? formatValueShort(current, 8) : '(无)';
      const outputDesc = iterationResult !== undefined ? formatValueShort(iterationResult, 12) : '(无输出)';
      if (history.length < MAX_LOOP_HISTORY) {
        history.push(`第 ${idx + 1} 次迭代${loopType === 'for' ? ` / ${countFor}` : ''}：输入 ${inputDesc} → 输出 ${outputDesc}`);
      } else {
        historyTruncated++;
      }
      if (iterationResult !== undefined) results.push(iterationResult);
      if (logIterations) {
        ctx.log(`第 ${idx + 1} 次迭代${loopType === 'for' ? ` / ${countFor}` : ''}：输入 ${inputDesc} → 输出 ${outputDesc}`);
        for (const m of bodyLogs.slice(0, 8)) ctx.log(`  ↳ ${m}`);
        if (bodyLogs.length > 8) ctx.log(`  ↳ … 其余 ${bodyLogs.length - 8} 条循环体内部日志已省略`);
      }
      if (feedback && iterationResult !== undefined) current = iterationResult;
      iteration++;
      // 让出事件循环：子工作流 / While 每轮一次，内置 For 每 16 轮一次
      if (bodySource === 'subflow' || loopType === 'while') await ctx.yieldToUI();
      else if (iteration % 16 === 0) await ctx.yieldToUI();
    }

    let resultVal: PortValue | undefined;
    if (outputMode === 'all') resultVal = arrayValue(results);
    else resultVal = results.length > 0 ? results[results.length - 1] : current;

    const cancelled = ctx.isCancelled();
    const summary = `${loopType === 'for' ? `For 循环（计划 ${countFor} 次）` : `While 循环（条件 ${condDesc}）`}：实际执行 ${iteration} 次迭代${protectedStop ? `；已达到最大迭代次数上限 ${maxIter} 并保护性终止` : ''}${cancelled ? '；已被用户中断（显示中断前的部分结果）' : ''}；输出方式：${outputMode === 'all' ? `全部结果数组（${results.length} 项）` : '最后一次结果'}`;
    ctx.report({ text: `循环结束：共 ${iteration} 次迭代${protectedStop ? '（达到最大迭代上限保护）' : ''}${cancelled ? '（已中断）' : ''}`, iteration, total: loopType === 'for' ? countFor : maxIter, ratio: 1 });
    ctx.log(summary);
    if (!logIterations && history.length > 0) {
      ctx.log(history.slice(0, 16).join('\n') + (history.length > 16 ? `\n… 其余 ${history.length - 16} 条迭代历史已省略` : ''));
    }
    if (protectedStop) ctx.log(`保护提示：While 循环达到最大迭代上限 ${maxIter} 后停止，请检查条件变量是否在循环体内被正确修改。`);
    const historyText =
      historyTruncated > 0
        ? [...history, `… 其余 ${historyTruncated} 条历史记录已截断（上限 ${MAX_LOOP_HISTORY} 条）`].join('\n')
        : history.join('\n');
    return {
      outputs: {
        result: resultVal,
        iterations: numberValue(BigInt(iteration)),
        index: numberValue(BigInt(Math.max(0, iteration - 1))),
        extras: arrayValue(lastExtras),
        history: stringValue(historyText),
      },
      notes: [summary],
    };
  },
};

export const flowAdvancedNodes: NodeDefinition[] = [loopNode, varSetNode, varGetNode, varOpNode, varConcatNode, varCompareNode];

export { variableValueToText };

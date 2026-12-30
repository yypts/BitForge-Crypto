import { RefreshCw } from 'lucide-react';
import type { NodeDefinition, RunContext } from './types';
import { fieldString, selectOptions } from './types';
import { UserError } from '../lib/bytes';

/**
 * n8n Loop Over Items 风格的“主画布循环”节点：
 *  - 循环体节点直接摆在主画布上，不需要封装成子工作流；
 *  - “循环输出”每轮把当前值沿连线送入循环体；
 *  - 循环体末尾连接到“回环输入”，其值作为本轮结果并可反馈为下一轮输入；
 *  - 全部结束后从“完成输出”继续下游。
 * 实际迭代由执行引擎的循环调度器（engine.ts 中的 batch loop runner）完成，本定义只提供端口、参数与卡片信息。
 */
export const loopBatchNode: NodeDefinition = {
  type: 'loop-batch',
  title: '循环批次（n8n 风格）',
  category: 'flow',
  description:
    '类似 n8n “Loop Over Items” 的主画布循环：输入数据后，每轮由“循环输出”把当前值沿主画布连线送入循环体节点，循环体末尾接回“回环输入”，全部完成后再从“完成输出”继续。循环体直接摆在画布上，无需封装子工作流；支持遍历字节数组 / 数组元素、For 次数与 While 变量条件，循环体节点可用局部变量 i / index / iteration / item / value 访问当前索引与输入。',
  tags: ['循环', 'loop', 'n8n', '循环批次', 'Loop Over Items', '回环', '遍历', '数组', '迭代', '主画布循环'],
  icon: RefreshCw,
  width: 350,
  inputs: [
    {
      id: 'in',
      label: '输入 / 启动数据',
      type: 'any',
      description: '启动循环的数据：遍历模式下为要遍历的字节数组或数组；For / While 模式下为初始循环值',
    },
    {
      id: 'loop',
      label: '回环输入（循环体末尾接回）',
      type: 'any',
      optional: true,
      description: '把循环体末尾节点的输出连接到此处；每轮该值作为本轮结果并（开启反馈时）作为下一轮循环输出',
    },
  ],
  outputs: [
    { id: 'loop', label: '循环输出（送往循环体）', type: 'any', description: '每轮把当前值送入循环体；连通循环体节点后会在回环输入处收回结果' },
    { id: 'index', label: '当前索引（0 起）', type: 'number', description: '每轮同步输出当前迭代索引，可连接循环体节点作为索引使用' },
    { id: 'done', label: '完成输出', type: 'any', description: '循环全部结束后输出：全部迭代结果数组 / 字节拼接 / 最后一次结果（由“完成输出方式”决定）' },
    { id: 'count', label: '实际迭代次数', type: 'number', description: '循环结束后输出实际执行的迭代次数' },
  ],
  fields: [
    {
      key: 'loopMode',
      label: '循环方式',
      kind: 'select',
      options: selectOptions([
        ['items', '遍历数组 / 字节元素（每轮一个元素）'],
        ['for', 'For 循环（指定次数）'],
        ['while', 'While 循环（基于变量条件）'],
      ]),
      hint: '遍历模式：输入为字节数组时每轮送出 1 字节字节数组，输入为数组类型时每轮送出对应元素，迭代次数 = 元素个数（自动适配任意长度）。',
    },
    { key: 'count', label: 'For 循环次数', kind: 'number', min: 0, showIf: (p) => fieldString(p, 'loopMode', 'items') === 'for', hint: '超过最大迭代上限会直接报错。' },
    { key: 'whileSubject', label: 'While 条件判断对象', kind: 'select', options: selectOptions([['index', '下一轮迭代索引（0 起）'], ['variable', '变量当前值']]), showIf: (p) => fieldString(p, 'loopMode', 'items') === 'while' },
    { key: 'whileVariable', label: 'While 条件变量名', kind: 'text', mono: true, placeholder: '例如：bits', showIf: (p) => fieldString(p, 'loopMode', 'items') === 'while' && fieldString(p, 'whileSubject', 'index') === 'variable', hint: '每轮循环体执行完后重新读取该变量（局部优先、回退全局）；可在循环体内用“变量运算（全局）”修改它。' },
    { key: 'whileOperator', label: 'While 比较运算', kind: 'select', options: selectOptions([['lt', '小于 <'], ['lte', '小于等于 ≤'], ['gt', '大于 >'], ['gte', '大于等于 ≥'], ['eq', '等于 =='], ['ne', '不等于 !=']]), showIf: (p) => fieldString(p, 'loopMode', 'items') === 'while' },
    { key: 'whileTarget', label: 'While 比较目标值', kind: 'text', mono: true, placeholder: '例如：0', showIf: (p) => fieldString(p, 'loopMode', 'items') === 'while' },
    { key: 'maxIterations', label: '最大迭代次数上限（保护）', kind: 'number', min: 1, max: 1000000, hint: 'While 条件始终为真时到达上限后保护性终止；For 次数或遍历元素个数超过上限会报错。' },
    { key: 'feedback', label: '将本轮回环结果反馈为下一轮循环输入', kind: 'toggle', showIf: (p) => fieldString(p, 'loopMode', 'items') !== 'items', hint: 'For / While 模式有效：开启时下一轮“循环输出”= 本轮回环输入值；关闭时每轮都输出同一个初始输入。遍历模式每轮自动输出下一个元素。' },
    {
      key: 'doneMode',
      label: '完成输出方式',
      kind: 'select',
      options: selectOptions([
        ['all', '全部迭代结果数组（数组类型）'],
        ['concat', '字节拼接（要求每轮结果是字节数组）'],
        ['last', '最后一次迭代结果（0 次迭代时输出初始输入）'],
      ]),
      hint: '全部迭代结果数组：每轮回环输入值收集为数组；字节拼接：把每轮回环的字节数组首尾拼接成一个字节数组（逐字节输入时如需接 UTF-8 解码请选“字节拼接”）。',
    },
    { key: 'logIterations', label: '记录每轮循环日志', kind: 'toggle', hint: '开启后逐轮记录“当前循环输出 / 回环结果”，并附带循环体节点前几条内部日志（每轮最多 8 条）。' },
  ],
  defaultParams: {
    loopMode: 'items',
    count: 3,
    whileSubject: 'index',
    whileVariable: 'bits',
    whileOperator: 'gt',
    whileTarget: '0',
    maxIterations: 1000,
    feedback: true,
    doneMode: 'all',
    logIterations: true,
  },
  varReads: (p) => (fieldString(p, 'loopMode', 'items') === 'while' && fieldString(p, 'whileSubject', 'index') === 'variable' ? [fieldString(p, 'whileVariable', '').trim()].filter(Boolean) : []),
  varWrites: () => ['*'],
  run(_ctx: RunContext) {
    throw new UserError('“循环批次（n8n 风格）”节点需要由执行引擎结合主画布上的循环体连线一起运行，请直接运行整个工作流');
  },
};

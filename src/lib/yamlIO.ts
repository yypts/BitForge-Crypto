/** 工作流 YAML 导入 / 导出（比 JSON 更易读、易手动修改；容错导入并返回警告） */
import { parseDocument, stringify } from 'yaml';
import type { FlowEdge, FlowNode, SubflowDef, VariableDef } from '../types';
import { buildWorkflowFile, parseWorkflowData, type ExportOptions, type ParsedWorkflow } from './workflowIO';

export function workflowToYAML(
  nodes: FlowNode[],
  edges: FlowEdge[],
  variables: VariableDef[] = [],
  subflows: SubflowDef[] = [],
  options: ExportOptions = {},
): string {
  const file = buildWorkflowFile(nodes, edges, variables, subflows, options);
  const header = '# BitForge Crypto 工作流（YAML 格式）\n# 可手动编辑节点、参数、连线、变量定义与子工作流；导入时会进行校验并对缺失的非关键字段给出警告。\n';
  return (
    header +
    stringify(file, {
      lineWidth: 0,
      indent: 2,
      minContentWidth: 0,
    })
  );
}

/**
 * 解析 YAML 工作流：
 *  - 语法错误 → 抛出带行列信息的中文错误；
 *  - 缺失非关键字段（app / version / exportedAt / position / params / 连线端口等）→ 自动补全并记录警告；
 *  - 关键结构错误（缺少节点类型、未知节点类型、非法连线等）→ 抛出明确中文错误。
 */
export function parseWorkflowYAML(text: string): ParsedWorkflow {
  if (text.trim() === '') throw new Error('YAML 内容为空，无法导入工作流');
  const doc = parseDocument(text, { prettyErrors: false, uniqueKeys: false });
  if (doc.errors.length > 0) {
    const err = doc.errors[0];
    const pos = err.linePos?.[0];
    const where = pos ? `（第 ${pos.line} 行，第 ${pos.col} 列）` : '';
    const msg = String(err.message).split('\n')[0];
    throw new Error(`YAML 语法错误${where}：${msg}`);
  }
  let data: unknown;
  try {
    data = doc.toJS();
  } catch (e) {
    throw new Error(`YAML 内容解析失败：${e instanceof Error ? e.message : String(e)}`);
  }
  if (data === null || data === undefined) throw new Error('YAML 内容为空（或只有注释），缺少工作流定义');
  return parseWorkflowData(data, { lenient: true });
}

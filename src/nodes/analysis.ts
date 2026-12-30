import { ChartColumn, Gauge, GitCompare } from 'lucide-react';
import type { NodeDefinition, RunContext } from './types';
import { bytesToHex } from '../lib/bytes';
import { diffBytes } from '../lib/bits';
import { bytesValue, getBytesInput, numberValue, valueToBytes } from '../lib/values';

export const analysisNodes: NodeDefinition[] = [
  {
    type: 'entropy',
    title: '熵值计算',
    category: 'analysis',
    description: '计算字节序列的香农熵（bit / 字节），并估算无损编码的理论最小字节数。随机加密数据的熵接近 8.0。',
    tags: ['熵', 'entropy', '香农', '随机性', '分析'],
    icon: Gauge,
    width: 320,
    inputs: [{ id: 'data', label: '数据', type: 'bytes' }],
    outputs: [
      { id: 'entropy', label: '香农熵（bit/字节）', type: 'number' },
      { id: 'size', label: '理论最小字节数', type: 'number' },
    ],
    fields: [],
    defaultParams: {},
    run(ctx: RunContext) {
      const data = getBytesInput(ctx.inputs, 'data');
      const counts = new Uint32Array(256);
      for (let i = 0; i < data.length; i++) counts[data[i]]++;
      let entropy = 0;
      let unique = 0;
      for (let i = 0; i < 256; i++) {
        if (counts[i] === 0) continue;
        unique++;
        const p = counts[i] / data.length;
        entropy -= p * Math.log2(p);
      }
      if (data.length === 0) entropy = 0;
      const est = (entropy * data.length) / 8;
      const note = `香农熵 = ${entropy.toFixed(4)} bit/字节（${data.length} 字节，${unique} 种不同字节，理论最小 ${Math.ceil(est)} 字节）`;
      ctx.log(note);
      return { outputs: { entropy: numberValue(entropy), size: numberValue(Math.ceil(est)) }, notes: [note] };
    },
  },
  {
    type: 'freq-analysis',
    title: '频率分析',
    category: 'analysis',
    description: '统计每个字节值（0x00–0xFF）的出现次数并绘制直方图，适合发现单字节 XOR、替换密码或填充规律。',
    tags: ['频率', 'frequency', '直方图', 'histogram', '统计', '字节分布'],
    icon: ChartColumn,
    width: 440,
    inputs: [{ id: 'data', label: '数据', type: 'bytes' }],
    outputs: [
      { id: 'mostCommon', label: '最常见字节值', type: 'number' },
      { id: 'count', label: '出现次数', type: 'number' },
      { id: 'unique', label: '不同字节种类', type: 'number' },
    ],
    fields: [],
    defaultParams: {},
    run(ctx: RunContext) {
      const data = getBytesInput(ctx.inputs, 'data');
      const counts = new Uint32Array(256);
      for (let i = 0; i < data.length; i++) counts[data[i]]++;
      let top = -1;
      let topCount = 0;
      let unique = 0;
      for (let i = 0; i < 256; i++) {
        if (counts[i] > 0) unique++;
        if (counts[i] > topCount) {
          top = i;
          topCount = counts[i];
        }
      }
      let note: string;
      if (data.length === 0) note = '输入为空，无字节分布数据';
      else note = `共 ${data.length} 字节，${unique} 种不同字节；最常见字节 0x${top.toString(16).padStart(2, '0').toUpperCase()} 出现 ${topCount} 次（${((topCount / data.length) * 100).toFixed(1)}%）`;
      ctx.log(note);
      return {
        outputs: {
          mostCommon: numberValue(top),
          count: numberValue(topCount),
          unique: numberValue(unique),
        },
        notes: [note],
      };
    },
  },
  {
    type: 'diff-compare',
    title: '差分对比',
    category: 'analysis',
    description: '并排对比两个数据流的字节差异并高亮不同字节，输出差异字节数、差异位数与差异掩码。',
    tags: ['差分', 'diff', '对比', '差异', 'visual', 'xor'],
    icon: GitCompare,
    width: 480,
    inputs: [
      { id: 'a', label: '数据 A', type: 'any' },
      { id: 'b', label: '数据 B', type: 'any' },
    ],
    outputs: [
      { id: 'diffBytes', label: '差异字节数', type: 'number' },
      { id: 'diffBits', label: '差异位数', type: 'number' },
      { id: 'mask', label: '差异掩码（XOR）', type: 'bytes' },
    ],
    fields: [],
    defaultParams: {},
    run(ctx: RunContext) {
      const a = ctx.inputs.a;
      const b = ctx.inputs.b;
      if (!a) throw new Error('缺少输入 A');
      if (!b) throw new Error('缺少输入 B');
      if (a.kind === 'array' || b.kind === 'array') {
        throw new Error('差分对比不支持直接比较数组（避免误把缩略文本当作字节）；请先用「数组取值」取出单个元素或用「类型转换」拼接为字节');
      }
      const ab = valueToBytes(a);
      const bb = valueToBytes(b);
      const d = diffBytes(ab, bb);
      const mask = bytesValue(d.mask, d.mask.length > 0 ? { highlightMask: d.mask, note: '差异掩码：为 1 的位表示两输入在该位不同' } : undefined);
      let note: string;
      if (d.diffBytes === 0 && ab.length === bb.length) {
        note = `两段数据完全一致（${ab.length} 字节，逐位相同）`;
      } else {
        const parts = [`A=${ab.length} 字节，B=${bb.length} 字节`];
        if (ab.length !== bb.length) parts.push(`长度相差 ${Math.abs(ab.length - bb.length)} 字节`);
        parts.push(`${d.diffBytes} 个字节不同，共 ${d.diffBits} 位不同`);
        note = parts.join('；');
      }
      ctx.log(note);
      return {
        outputs: {
          diffBytes: numberValue(d.diffBytes),
          diffBits: numberValue(d.diffBits),
          mask,
        },
        notes: [note],
      };
    },
  },
];

export { bytesToHex };

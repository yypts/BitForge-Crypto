import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  ArrowUpDown,
  CircleDot,
  Combine,
  FlipVertical2,
  ListTree,
  RotateCcw,
  RotateCw,
  Scissors,
  Search,
  Sigma,
  SlidersHorizontal,
  ToggleLeft,
} from 'lucide-react';
import type { NodeDefinition, RunContext } from './types';
import { fieldString, requireInt, selectOptions } from './types';
import type { Params, PortDef } from '../types';
import { UserError, bytesToBigInt, bytesToHex, hexToBytes } from '../lib/bytes';
import {
  applyBitMask,
  bitShiftArithmeticRight,
  bitShiftLeft,
  bitShiftLogicalRight,
  bitStats,
  bitwiseBinary,
  bitwiseNot,
  concatBitSegments,
  extractBits,
  findSetBits,
  multiExtractBits,
  reverseBits,
  rotateLeft,
  rotateRight,
  setBitField,
  swapEndian,
  type BitSegment,
  type MaskMode,
} from '../lib/bits';
import { bytesValue, getBytesInput, numberValue } from '../lib/values';

const BYTE_OUT: PortDef[] = [{ id: 'out', label: '结果', type: 'bytes' }];
const DATA_IN: PortDef = { id: 'data', label: '数据', type: 'bytes' };

function parseSegmentsSpec(spec: string): BitSegment[] {
  const s = spec.trim();
  if (s === '') throw new UserError('请填写提取段，格式如：0:4, 8:4, 16:8');
  const tokens = s.split(/[\s,;，；]+/).filter(Boolean);
  const segments: BitSegment[] = [];
  for (const token of tokens) {
    const m = token.match(/^(\d+)[:：/](\d+)$/);
    if (!m) throw new UserError(`提取段 “${token}” 格式错误，应为“起始位:长度”，例如 0:4, 8:4`);
    segments.push({ start: Number(m[1]), length: Number(m[2]) });
  }
  return segments;
}

function concatInputs(params: Params): PortDef[] {
  const raw = Number(fieldString(params, 'count', '2'));
  const count = Math.min(32, Math.max(2, Number.isFinite(raw) ? Math.trunc(raw) : 2));
  return Array.from({ length: count }, (_, i) => ({
    id: `s${i + 1}`,
    label: `段 ${i + 1}`,
    type: 'bytes' as const,
  }));
}

export const bitNodes: NodeDefinition[] = [
  {
    type: 'bit-shl',
    title: '左移 <<',
    category: 'bit',
    description: '逻辑左移：整体向高位移动 k 位，低位补 0，超出容器的高位丢弃。保持输入字节长度。',
    tags: ['位移', '左移', 'shl', 'shift', '<<'],
    icon: ArrowLeft,
    inputs: [DATA_IN],
    outputs: BYTE_OUT,
    fields: [{ key: 'amount', label: '左移位数 k', kind: 'number', min: 0, connectable: true, hint: '超过数据总位宽时结果全为 0。' }],
    defaultParams: { amount: 4 },
    run(ctx: RunContext) {
      const data = getBytesInput(ctx.inputs, 'data');
      const res = bitShiftLeft(data, requireInt(ctx.params, 'amount', '左移位数 k'));
      ctx.log(res.meta?.note ?? '');
      return { outputs: { out: bytesValue(res.bytes, res.meta) }, notes: res.meta?.note ? [res.meta.note] : [] };
    },
  },
  {
    type: 'bit-lsr',
    title: '逻辑右移 >>>',
    category: 'bit',
    description: '无符号逻辑右移：整体向低位移动 k 位，高位补 0。保持输入字节长度。',
    tags: ['位移', '右移', 'lsr', 'shr', 'shift', '>>>'],
    icon: ArrowRight,
    inputs: [DATA_IN],
    outputs: BYTE_OUT,
    fields: [{ key: 'amount', label: '右移位数 k', kind: 'number', min: 0, connectable: true }],
    defaultParams: { amount: 4 },
    run(ctx: RunContext) {
      const data = getBytesInput(ctx.inputs, 'data');
      const res = bitShiftLogicalRight(data, requireInt(ctx.params, 'amount', '右移位数 k'));
      ctx.log(res.meta?.note ?? '');
      return { outputs: { out: bytesValue(res.bytes, res.meta) }, notes: res.meta?.note ? [res.meta.note] : [] };
    },
  },
  {
    type: 'bit-asr',
    title: '算术右移 >>',
    category: 'bit',
    description: '将数据视为二补码有符号大端整数并右移 k 位，高位补符号位。支持任意字节长度。',
    tags: ['位移', '算术右移', 'asr', 'sar', '有符号', '>>'],
    icon: ArrowRight,
    inputs: [DATA_IN],
    outputs: BYTE_OUT,
    fields: [{ key: 'amount', label: '右移位数 k', kind: 'number', min: 0, connectable: true, hint: '最高字节的最高位为符号位：1 表示负数，右移高位补 1。' }],
    defaultParams: { amount: 4 },
    run(ctx: RunContext) {
      const data = getBytesInput(ctx.inputs, 'data');
      const res = bitShiftArithmeticRight(data, requireInt(ctx.params, 'amount', '右移位数 k'));
      ctx.log(res.meta?.note ?? '');
      return { outputs: { out: bytesValue(res.bytes, res.meta) }, notes: res.meta?.note ? [res.meta.note] : [] };
    },
  },
  {
    type: 'bit-rol',
    title: '循环左移 ROL',
    category: 'bit',
    description: '在输入的总位宽内循环左移 k 位：移出的高位回卷到低位。移动次数自动对总位宽取模。',
    tags: ['位移', '循环左移', 'rol', 'rotate'],
    icon: RotateCcw,
    inputs: [DATA_IN],
    outputs: BYTE_OUT,
    fields: [{ key: 'amount', label: '循环左移位数 k', kind: 'number', min: 0, connectable: true, hint: '按输入总位宽取模，例如 0x12 循环左移 1 位 → 0x24。' }],
    defaultParams: { amount: 1 },
    run(ctx: RunContext) {
      const data = getBytesInput(ctx.inputs, 'data');
      const res = rotateLeft(data, requireInt(ctx.params, 'amount', '循环左移位数 k'));
      ctx.log(res.meta?.note ?? '');
      return { outputs: { out: bytesValue(res.bytes, res.meta) }, notes: res.meta?.note ? [res.meta.note] : [] };
    },
  },
  {
    type: 'bit-ror',
    title: '循环右移 ROR',
    category: 'bit',
    description: '在输入的总位宽内循环右移 k 位：移出的低位回卷到高位。移动次数自动对总位宽取模。',
    tags: ['位移', '循环右移', 'ror', 'rotate'],
    icon: RotateCw,
    inputs: [DATA_IN],
    outputs: BYTE_OUT,
    fields: [{ key: 'amount', label: '循环右移位数 k', kind: 'number', min: 0, connectable: true }],
    defaultParams: { amount: 1 },
    run(ctx: RunContext) {
      const data = getBytesInput(ctx.inputs, 'data');
      const res = rotateRight(data, requireInt(ctx.params, 'amount', '循环右移位数 k'));
      ctx.log(res.meta?.note ?? '');
      return { outputs: { out: bytesValue(res.bytes, res.meta) }, notes: res.meta?.note ? [res.meta.note] : [] };
    },
  },
  {
    type: 'bit-and',
    title: '按位与 AND',
    category: 'bit',
    description: '逐位与。两输入按大端右对齐（较短者左侧补 0），结果长度取较长输入的字节数。',
    tags: ['逻辑', '与', 'and', '&'],
    icon: CircleDot,
    inputs: [
      { id: 'a', label: '数据 A', type: 'bytes' },
      { id: 'b', label: '数据 B（掩码）', type: 'bytes' },
    ],
    outputs: BYTE_OUT,
    fields: [],
    defaultParams: {},
    run(ctx: RunContext) {
      const res = bitwiseBinary(getBytesInput(ctx.inputs, 'a', '数据 A'), getBytesInput(ctx.inputs, 'b', '数据 B（掩码）'), 'and');
      ctx.log(res.meta?.note ?? '');
      return { outputs: { out: bytesValue(res.bytes, res.meta) }, notes: res.meta?.note ? [res.meta.note] : [] };
    },
  },
  {
    type: 'bit-or',
    title: '按位或 OR',
    category: 'bit',
    description: '逐位或。两输入按大端右对齐（较短者左侧补 0），结果长度取较长输入的字节数。',
    tags: ['逻辑', '或', 'or', '|'],
    icon: Combine,
    inputs: [
      { id: 'a', label: '数据 A', type: 'bytes' },
      { id: 'b', label: '数据 B（掩码）', type: 'bytes' },
    ],
    outputs: BYTE_OUT,
    fields: [],
    defaultParams: {},
    run(ctx: RunContext) {
      const res = bitwiseBinary(getBytesInput(ctx.inputs, 'a', '数据 A'), getBytesInput(ctx.inputs, 'b', '数据 B（掩码）'), 'or');
      ctx.log(res.meta?.note ?? '');
      return { outputs: { out: bytesValue(res.bytes, res.meta) }, notes: res.meta?.note ? [res.meta.note] : [] };
    },
  },
  {
    type: 'bit-xor',
    title: '按位异或 XOR',
    category: 'bit',
    description: '逐位异或。两输入按大端右对齐（较短者左侧补 0），结果长度取较长输入的字节数。',
    tags: ['逻辑', '异或', 'xor', '^'],
    icon: ArrowLeftRight,
    inputs: [
      { id: 'a', label: '数据 A', type: 'bytes' },
      { id: 'b', label: '数据 B（掩码）', type: 'bytes' },
    ],
    outputs: BYTE_OUT,
    fields: [],
    defaultParams: {},
    run(ctx: RunContext) {
      const res = bitwiseBinary(getBytesInput(ctx.inputs, 'a', '数据 A'), getBytesInput(ctx.inputs, 'b', '数据 B（掩码）'), 'xor');
      ctx.log(res.meta?.note ?? '');
      return { outputs: { out: bytesValue(res.bytes, res.meta) }, notes: res.meta?.note ? [res.meta.note] : [] };
    },
  },
  {
    type: 'bit-not',
    title: '按位取反 NOT',
    category: 'bit',
    description: '逐位翻转输入的全部位（0 ↔ 1），保持字节长度与位宽不变。',
    tags: ['逻辑', '取反', 'not', '~'],
    icon: FlipVertical2,
    inputs: [DATA_IN],
    outputs: BYTE_OUT,
    fields: [],
    defaultParams: {},
    run(ctx: RunContext) {
      const res = bitwiseNot(getBytesInput(ctx.inputs, 'data'));
      ctx.log(res.meta?.note ?? '');
      return { outputs: { out: bytesValue(res.bytes, res.meta) }, notes: res.meta?.note ? [res.meta.note] : [] };
    },
  },
  {
    type: 'bit-extract',
    title: '位提取',
    category: 'bit',
    description: '从指定起始位开始提取指定长度的连续位段，结果右对齐放入最短字节数组（高位补 0），同时输出无符号数值。',
    tags: ['提取', '位段', 'extract', 'field', 'ctf'],
    icon: Scissors,
    inputs: [DATA_IN],
    outputs: [
      { id: 'out', label: '结果（字节）', type: 'bytes' },
      { id: 'num', label: '无符号数值', type: 'number' },
    ],
    fields: [
      { key: 'start', label: '起始位（自 LSB=0）', kind: 'number', min: 0, connectable: true, hint: '0 表示最低有效位；例如 0x1234 的 bit 4 = 1、bit 7..4 = 0x3。' },
      { key: 'length', label: '提取长度（位）', kind: 'number', min: 1, connectable: true, hint: '超出输入位宽的部分按 0 填充。结果字节数 = ⌈长度 / 8⌉。' },
    ],
    defaultParams: { start: 4, length: 8 },
    run(ctx: RunContext) {
      const data = getBytesInput(ctx.inputs, 'data');
      const res = extractBits(data, requireInt(ctx.params, 'start', '起始位'), requireInt(ctx.params, 'length', '提取长度'));
      const num = bytesToBigInt(res.bytes);
      const note = res.meta?.note ?? '';
      ctx.log(`${note} → ${bytesToHex(res.bytes, true, ' ')}（数值 ${num.toString()}）`);
      return { outputs: { out: bytesValue(res.bytes, res.meta), num: numberValue(num) }, notes: [note] };
    },
  },
  {
    type: 'bit-concat',
    title: '位拼接',
    category: 'bit',
    description: '把多段字节输入按顺序拼接成一个数：第一段位于最高位，最后一段位于最低位。可为每段指定位宽。',
    tags: ['拼接', 'concat', 'combine', 'join', '位段'],
    icon: Combine,
    inputs: concatInputs,
    outputs: BYTE_OUT,
    fields: [
      { key: 'count', label: '拼接段数（2–32）', kind: 'number', min: 2, max: 32, step: 1 },
      {
        key: 'widths',
        label: '各段位宽（逗号分隔，0=自动）',
        kind: 'text',
        placeholder: '例如：4, 8, 0',
        connectable: true,
        hint: '按输入顺序逐个对应。0 表示使用该输入的完整位宽（字节数×8）；指定宽度小于输入时截取低位，大于输入时高位补 0；总位宽不足整字节时高位左侧补 0。',
      },
    ],
    defaultParams: { count: '2', widths: '0, 0' },
    run(ctx: RunContext) {
      const inputs = concatInputs(ctx.params);
      const parts = inputs.map((p) => getBytesInput(ctx.inputs, p.id, p.label));
      const spec = fieldString(ctx.params, 'widths', '');
      const tokens = spec.split(/[\s,;，；]+/).filter(Boolean);
      if (tokens.length > inputs.length) {
        throw new UserError(`宽度列表有 ${tokens.length} 项，但当前只拼接 ${inputs.length} 段`);
      }
      const widths = tokens.map((t) => {
        if (!/^\d+$/.test(t)) throw new UserError(`宽度 “${t}” 不是非负整数`);
        return Number(t);
      });
      while (widths.length < inputs.length) widths.push(0);
      const res = concatBitSegments(parts, widths);
      const note = res.meta?.note ?? '';
      ctx.log(`${note} → ${bytesToHex(res.bytes, true, ' ')}`);
      return { outputs: { out: bytesValue(res.bytes, res.meta) }, notes: [note] };
    },
  },
  {
    type: 'bit-reverse',
    title: '位反转 bit reverse',
    category: 'bit',
    description: '把整个输入的全部位按相反顺序重排：bit i 移动到 bit (总位数 - 1 - i)。常用于 CRC / 混淆。',
    tags: ['位反转', 'reverse', 'bitrev', '翻转'],
    icon: FlipVertical2,
    inputs: [DATA_IN],
    outputs: BYTE_OUT,
    fields: [],
    defaultParams: {},
    run(ctx: RunContext) {
      const res = reverseBits(getBytesInput(ctx.inputs, 'data'));
      ctx.log(res.meta?.note ?? '');
      return { outputs: { out: bytesValue(res.bytes, res.meta) }, notes: res.meta?.note ? [res.meta.note] : [] };
    },
  },
  {
    type: 'bit-endian',
    title: '字节序转换',
    category: 'bit',
    description: '在大端与小端之间转换：把字节数组整体逆序。输入与输出字节序相同时保持不变。',
    tags: ['字节序', '大小端', 'endian', 'bswap', 'swap'],
    icon: ArrowUpDown,
    inputs: [DATA_IN],
    outputs: BYTE_OUT,
    fields: [
      { key: 'from', label: '当前字节序', kind: 'select', options: selectOptions([['big', '大端 Big-endian'], ['little', '小端 Little-endian']]) },
      { key: 'to', label: '目标字节序', kind: 'select', options: selectOptions([['big', '大端 Big-endian'], ['little', '小端 Little-endian']]) },
      {
        key: 'wordSize',
        label: '反转粒度（字长）',
        kind: 'select',
        options: selectOptions([
          ['0', '整体逆序'],
          ['2', '每 2 字节 (16-bit Word)'],
          ['4', '每 4 字节 (32-bit DWord)'],
          ['8', '每 8 字节 (64-bit QWord)'],
        ]),
      },
    ],
    defaultParams: { from: 'big', to: 'little', wordSize: '0' },
    run(ctx: RunContext) {
      const data = getBytesInput(ctx.inputs, 'data');
      const from = fieldString(ctx.params, 'from', 'big');
      const to = fieldString(ctx.params, 'to', 'little');
      const wordSize = Number(fieldString(ctx.params, 'wordSize', '0')) || 0;
      if (from === to) {
        ctx.log('当前字节序与目标字节序相同，数据保持不变');
        return { outputs: { out: bytesValue(data.slice(), { note: '字节序相同，未做转换' }) }, notes: ['字节序相同，未做转换'] };
      }
      const res = swapEndian(data, wordSize);
      const note = `${from === 'big' ? '大端' : '小端'} → ${to === 'big' ? '大端' : '小端'}：${data.length} 字节逆序`;
      ctx.log(`${note} → ${bytesToHex(res.bytes, true, ' ')}`);
      return { outputs: { out: bytesValue(res.bytes, res.meta) }, notes: [note] };
    },
  },
  {
    type: 'bit-mask',
    title: '位掩码应用',
    category: 'bit',
    description: '使用掩码对数据进行保留 (AND)、置位 (OR)、翻转 (XOR) 或清除 (AND NOT)。掩码可由参数填写或由“掩码”输入端口提供。',
    tags: ['掩码', 'mask', 'and', 'or', 'xor', 'clear', '位运算'],
    icon: SlidersHorizontal,
    inputs: [
      DATA_IN,
      { id: 'mask', label: '掩码（可选，优先）', type: 'bytes', optional: true, description: '连接后覆盖参数中的掩码' },
    ],
    outputs: BYTE_OUT,
    fields: [
      {
        key: 'mode',
        label: '操作模式',
        kind: 'select',
        options: selectOptions([
          ['and', '保留掩码位（AND）'],
          ['or', '置位掩码位（OR）'],
          ['xor', '翻转掩码位（XOR）'],
          ['clear', '清除掩码位（AND NOT）'],
        ]),
      },
      { key: 'maskHex', label: '掩码（Hex）', kind: 'text', mono: true, placeholder: '例如：0F 0F 或 FF00', hint: '未连接“掩码”输入时使用；掩码按大端与数据右对齐。' },
    ],
    defaultParams: { mode: 'and', maskHex: '0F 0F' },
    run(ctx: RunContext) {
      const data = getBytesInput(ctx.inputs, 'data');
      let mask: Uint8Array;
      let maskFromPort = false;
      if (ctx.inputs.mask) {
        if (ctx.inputs.mask.kind !== 'bytes') throw new UserError('掩码输入需要字节数组');
        mask = ctx.inputs.mask.bytes;
        maskFromPort = true;
      } else {
        mask = hexToBytes(fieldString(ctx.params, 'maskHex', ''), { padOdd: true });
      }
      // 参数掩码为空时报错；连接了掩码端口时允许空字节（用于空数据或逐字节生成掩码的场景）
      if (mask.length === 0 && !maskFromPort) throw new UserError('掩码为空，请填写掩码 Hex 或连接掩码输入');
      const mode = fieldString(ctx.params, 'mode', 'and') as MaskMode;
      const res = applyBitMask(data, mask, ['and', 'or', 'xor', 'clear'].includes(mode) ? mode : 'and');
      const note = res.meta?.note ?? '';
      ctx.log(`${note} → ${bytesToHex(res.bytes, true, ' ')}`);
      return { outputs: { out: bytesValue(res.bytes, res.meta) }, notes: [note] };
    },
  },
  {
    type: 'bit-field',
    title: '位域设置 / 清除',
    category: 'bit',
    description: '把指定起始位与长度的连续位域强制设为 1（置位）或 0（清除），其余位保持不变。',
    tags: ['位域', 'bitfield', 'set', 'clear', '字段'],
    icon: ToggleLeft,
    inputs: [DATA_IN],
    outputs: BYTE_OUT,
    fields: [
      { key: 'start', label: '起始位（自 LSB=0）', kind: 'number', min: 0 },
      { key: 'length', label: '位域长度（位）', kind: 'number', min: 1 },
      { key: 'value', label: '强制设置为', kind: 'select', options: selectOptions([['1', '1（置位）'], ['0', '0（清除）']]) },
    ],
    defaultParams: { start: 4, length: 4, value: '1' },
    run(ctx: RunContext) {
      const data = getBytesInput(ctx.inputs, 'data');
      const v = fieldString(ctx.params, 'value', '1') === '0' ? 0 : 1;
      const res = setBitField(
        data,
        requireInt(ctx.params, 'start', '起始位'),
        requireInt(ctx.params, 'length', '位域长度'),
        v,
      );
      const note = res.meta?.note ?? '';
      ctx.log(`${note} → ${bytesToHex(res.bytes, true, ' ')}`);
      return { outputs: { out: bytesValue(res.bytes, res.meta) }, notes: [note] };
    },
  },
  {
    type: 'bit-stats',
    title: '位统计',
    category: 'bit',
    description: '统计 1 的个数（popcount）、前导零与尾随零的个数。全 0 数据的前导零与尾随零均等于总位数。',
    tags: ['统计', 'popcount', '前导零', '尾随零', 'clz', 'ctz', '汉明重量'],
    icon: Sigma,
    inputs: [DATA_IN],
    outputs: [
      { id: 'popcount', label: '1 的个数 popcount', type: 'number' },
      { id: 'leadingZeros', label: '前导零 clz', type: 'number' },
      { id: 'trailingZeros', label: '尾随零 ctz', type: 'number' },
      { id: 'totalBits', label: '总位数', type: 'number' },
    ],
    fields: [],
    defaultParams: {},
    run(ctx: RunContext) {
      const data = getBytesInput(ctx.inputs, 'data');
      const s = bitStats(data);
      ctx.log(`总位数 ${s.totalBits}，1 的个数 ${s.popcount}，前导零 ${s.leadingZeros}，尾随零 ${s.trailingZeros}`);
      return {
        outputs: {
          popcount: numberValue(s.popcount),
          leadingZeros: numberValue(s.leadingZeros),
          trailingZeros: numberValue(s.trailingZeros),
          totalBits: numberValue(s.totalBits),
        },
        notes: [`popcount=${s.popcount}，clz=${s.leadingZeros}，ctz=${s.trailingZeros}`],
      };
    },
  },
  {
    type: 'bit-find',
    title: '位查找',
    category: 'bit',
    description: '查找第一个 1（自低位起最低的置位）与最后一个 1（自低位起最高的置位）的位置，无 1 时输出 -1。',
    tags: ['查找', 'find', 'first', 'last', '位扫描', 'bsf', 'bsr'],
    icon: Search,
    inputs: [DATA_IN],
    outputs: [
      { id: 'first', label: '第一个 1（自低位）', type: 'number' },
      { id: 'last', label: '最后一个 1（自低位）', type: 'number' },
    ],
    fields: [],
    defaultParams: {},
    run(ctx: RunContext) {
      const data = getBytesInput(ctx.inputs, 'data');
      const r = findSetBits(data);
      const note = r.firstOne < 0 ? '数据中没有为 1 的位' : `第一个 1 位于 bit ${r.firstOne}，最后一个 1 位于 bit ${r.lastOne}（共 ${r.totalBits} 位）`;
      ctx.log(note);
      return { outputs: { first: numberValue(r.firstOne), last: numberValue(r.lastOne) }, notes: [note] };
    },
  },
  {
    type: 'multi-extract',
    title: '多段提取',
    category: 'bit',
    description: '一次提取多个不连续的位段并按列出顺序拼接成一个数（首段在最高位）。适合解析位标志、协议头字段。',
    tags: ['提取', '多段', '位段', 'flags', '字段', 'midextract'],
    icon: ListTree,
    inputs: [DATA_IN],
    outputs: BYTE_OUT,
    fields: [
      {
        key: 'segments',
        connectable: true,
        label: '提取段列表（起始位:长度）',
        kind: 'text',
        mono: true,
        placeholder: '例如：0:4, 8:4, 16:8',
        hint: '用逗号或空格分隔多段，位偏移自 LSB=0 起算。第一段放到结果最高位，最后一段放到最低位；总位数不足一字节时在最低位右侧补 0。',
      },
    ],
    defaultParams: { segments: '0:4, 8:4, 16:8' },
    run(ctx: RunContext) {
      const data = getBytesInput(ctx.inputs, 'data');
      const segs = parseSegmentsSpec(fieldString(ctx.params, 'segments', ''));
      const res = multiExtractBits(data, segs);
      const note = res.meta?.note ?? '';
      ctx.log(`${note} → ${bytesToHex(res.bytes, true, ' ')}`);
      return { outputs: { out: bytesValue(res.bytes, res.meta) }, notes: [note] };
    },
  },
];

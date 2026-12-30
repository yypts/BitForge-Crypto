import {
  Binary,
  Calculator,
  CaseSensitive,
  FileArchive,
  FileCode2,
  Globe,
  Hash,
  Percent,
  Replace,
  Shuffle,
  WholeWord,
} from 'lucide-react';
import { Inflate, deflate, gzip } from 'pako';
import type { NodeDefinition, RunContext } from './types';
import { fieldBool, fieldNumber, fieldString, selectOptions } from './types';
import type { Params, PortDef } from '../types';
import {
  UserError,
  base64ToBytes,
  bytesToBase64,
  bytesToHex,
  formatByteCount,
  hexToBytes,
  parseBigIntFlexible,
  parseInBase,
  utf16Decode,
  utf16Encode,
  utf8Decode,
  utf8Encode,
} from '../lib/bytes';
import { gbkDecode, gbkEncode } from '../lib/gbk';
import { bytesValue, formatNumber, getBytesInput, getStringInput, numberValue, packNumberToBytes, stringValue, valueToBigInt } from '../lib/values';

/* ------------------------- 动态端口辅助 ------------------------- */

function pairPorts(
  mode: string,
  textModes: string[],
  bytesModes: string[],
  inLabelText: string,
  inLabelBytes: string,
  outLabel: string,
): { inputs: PortDef[]; outputs: PortDef[] } {
  const isTextIn = textModes.includes(mode);
  const isTextOut = bytesModes.includes(mode);
  return {
    inputs: [
      isTextIn
        ? { id: 'in', label: inLabelText, type: 'string' }
        : { id: 'in', label: inLabelBytes, type: 'bytes' },
    ],
    outputs: [isTextOut ? { id: 'out', label: outLabel, type: 'string' } : { id: 'out', label: outLabel, type: 'bytes' }],
  };
}

const ENCODING_MODES = {
  hex: {
    textIn: ['hex-to-bytes'],
    textOut: ['bytes-to-hex'],
  },
  base64: {
    textIn: ['encode'],
    textOut: ['encode', 'decode'],
  },
  utf8: {
    textIn: ['encode'],
    textOut: ['decode'],
  },
  url: {
    textIn: ['encode', 'decode'],
    textOut: ['encode', 'decode'],
  },
  unicode: {
    textIn: ['encode'],
    textOut: ['decode'],
  },
  charset: {
    textIn: ['utf8-encode', 'gbk-encode'],
    textOut: ['utf8-decode', 'gbk-decode'],
  },
};

export const encodingNodes: NodeDefinition[] = [
  {
    type: 'hex-codec',
    title: 'Hex 编解码',
    category: 'encoding',
    description: '在 Hex 文本与字节数组之间转换。解析时自动忽略空格、冒号、逗号、下划线与 0x 前缀；编码时可选大写与分隔符。',
    tags: ['hex', '十六进制', '编码', '解码', 'bytes'],
    icon: Binary,
    inputs: (p) =>
      pairPorts(fieldString(p, 'mode', 'hex-to-bytes'), ENCODING_MODES.hex.textIn, ENCODING_MODES.hex.textOut, 'Hex 文本', '字节输入', '输出').inputs,
    outputs: (p) =>
      pairPorts(fieldString(p, 'mode', 'hex-to-bytes'), ENCODING_MODES.hex.textIn, ENCODING_MODES.hex.textOut, 'Hex 文本', '字节输入', '输出').outputs,
    fields: [
      {
        key: 'mode',
        label: '转换方向',
        kind: 'select',
        options: selectOptions([['hex-to-bytes', 'Hex 文本 → 字节数组'], ['bytes-to-hex', '字节数组 → Hex 文本']]),
        hint: '解析 Hex 文本时自动忽略空格、冒号、下划线与 0x 前缀；十六进制位数必须为偶数（如需自动补零请使用“文本输入”的 Hex 模式）。',
      },
      { key: 'uppercase', label: '输出大写', kind: 'toggle', showIf: (p) => fieldString(p, 'mode') === 'bytes-to-hex' },
      {
        key: 'sep',
        label: '输出分隔符',
        kind: 'select',
        showIf: (p) => fieldString(p, 'mode') === 'bytes-to-hex',
        options: selectOptions([['', '无分隔（DEADBEEF）'], [' ', '空格（DE AD BE EF）'], [':', '冒号（DE:AD:BE:EF）']]),
      },
    ],
    defaultParams: { mode: 'hex-to-bytes', uppercase: true, sep: '' },
    run(ctx: RunContext) {
      const mode = fieldString(ctx.params, 'mode', 'hex-to-bytes');
      if (mode === 'hex-to-bytes') {
        const text = getStringInput(ctx.inputs, 'in', 'Hex 文本');
        const bytes = hexToBytes(text, { padOdd: fieldBool(ctx.params, 'padOdd', false) });
        ctx.log(`Hex 解析：${text.trim() === '' ? '空' : text.trim()} → ${bytes.length} 字节`);
        return { outputs: { out: bytesValue(bytes) }, notes: [`解析得到 ${bytes.length} 字节`] };
      }
      const bytes = getBytesInput(ctx.inputs, 'in', '字节输入');
      const upper = fieldBool(ctx.params, 'uppercase', true);
      const sep = fieldString(ctx.params, 'sep', '');
      const text = bytesToHex(bytes, upper, sep);
      ctx.log(`Hex 编码：${bytes.length} 字节 → ${text || '(空字符串)'}`);
      return { outputs: { out: stringValue(text) }, notes: [`输出 ${text.length} 个字符`] };
    },
  },
  {
    type: 'base64-codec',
    title: 'Base64 编解码',
    category: 'encoding',
    description: 'Base64 编码与解码，支持文本模式（UTF-8）与原始字节模式（无损处理二进制数据，不产生 U+FFFD），支持 URL 安全字母表与无填充模式。',
    tags: ['base64', 'b64', '编码', '解码', 'base64url', 'binary'],
    icon: FileCode2,
    inputs: (p) => {
      const mode = fieldString(p, 'mode', 'encode');
      const dataMode = fieldString(p, 'dataMode', 'text');
      if (mode === 'encode') {
        return [{ id: 'in', label: dataMode === 'bytes' ? '原始字节' : '文本（UTF-8）', type: dataMode === 'bytes' ? 'bytes' : 'string' }];
      }
      return [{ id: 'in', label: 'Base64 文本', type: 'string' }];
    },
    outputs: (p) => {
      const mode = fieldString(p, 'mode', 'encode');
      const dataMode = fieldString(p, 'dataMode', 'text');
      if (mode === 'encode') {
        return [{ id: 'out', label: 'Base64 文本', type: 'string' }];
      }
      return [{ id: 'out', label: dataMode === 'bytes' ? '原始字节' : '解码文本', type: dataMode === 'bytes' ? 'bytes' : 'string' }];
    },
    fields: [
      { key: 'mode', label: '转换方向', kind: 'select', options: selectOptions([['encode', '编码：数据 → Base64'], ['decode', '解码：Base64 → 数据']]) },
      { key: 'dataMode', label: '数据类型', kind: 'select', options: selectOptions([['text', 'UTF-8 文本'], ['bytes', '原始字节（二进制无损）']]) },
      { key: 'urlSafe', label: 'URL 安全字母表（- _）', kind: 'toggle', hint: '使用 RFC 4648 §5 的 URL 安全字母表（- 和 _ 代替 + 和 /）。解码时自动识别两种字母表。' },
      { key: 'padding', label: '保留 = 填充', kind: 'toggle', showIf: (p) => fieldString(p, 'mode') === 'encode' },
    ],
    defaultParams: { mode: 'encode', dataMode: 'text', urlSafe: false, padding: true },
    run(ctx: RunContext) {
      const mode = fieldString(ctx.params, 'mode', 'encode');
      const dataMode = fieldString(ctx.params, 'dataMode', 'text');
      const urlSafe = fieldBool(ctx.params, 'urlSafe', false);
      if (mode === 'encode') {
        const bytes = dataMode === 'bytes'
          ? getBytesInput(ctx.inputs, 'in', '原始字节')
          : utf8Encode(getStringInput(ctx.inputs, 'in', '文本'));
        const out = bytesToBase64(bytes, urlSafe, fieldBool(ctx.params, 'padding', true));
        ctx.log(`Base64 编码：${bytes.length} 字节 → ${out.length} 个字符`);
        return { outputs: { out: stringValue(out) }, notes: [`Base64 结果：${out || '(空)'}`] };
      }
      const text = getStringInput(ctx.inputs, 'in', 'Base64 文本');
      const bytes = base64ToBytes(text);
      if (dataMode === 'bytes') {
        ctx.log(`Base64 二进制解码：${text.replace(/\s+/g, '').length} 个字符 → ${bytes.length} 字节`);
        return { outputs: { out: bytesValue(bytes) }, notes: [`解码得到 ${bytes.length} 字节（原始二进制）`] };
      }
      const out = utf8Decode(bytes, false);
      ctx.log(`Base64 解码：${text.replace(/\s+/g, '').length} 个字符 → ${bytes.length} 字节`);
      return { outputs: { out: stringValue(out) }, notes: [`解码得到 ${bytes.length} 字节，文本：${JSON.stringify(out)}`] };
    },
  },
  {
    type: 'utf8-codec',
    title: 'UTF-8 编解码',
    category: 'encoding',
    description: 'UTF-8 文本编码为字节数组，或将字节数组解码为 UTF-8 文本。可开启严格模式拒绝非法字节序列。',
    tags: ['utf-8', 'utf8', '文本', '编码', '解码', 'text'],
    icon: WholeWord,
    inputs: (p) =>
      pairPorts(fieldString(p, 'mode', 'encode'), ENCODING_MODES.utf8.textIn, ENCODING_MODES.utf8.textOut, '文本', 'UTF-8 字节', '输出').inputs,
    outputs: (p) =>
      pairPorts(fieldString(p, 'mode', 'encode'), ENCODING_MODES.utf8.textIn, ENCODING_MODES.utf8.textOut, '文本', 'UTF-8 字节', '输出').outputs,
    fields: [
      { key: 'mode', label: '转换方向', kind: 'select', options: selectOptions([['encode', '编码：文本 → UTF-8 字节'], ['decode', '解码：UTF-8 字节 → 文本']]) },
      { key: 'fatal', label: '严格模式（非法 UTF-8 时报错）', kind: 'toggle', showIf: (p) => fieldString(p, 'mode') === 'decode' },
    ],
    defaultParams: { mode: 'encode', fatal: false },
    run(ctx: RunContext) {
      const mode = fieldString(ctx.params, 'mode', 'encode');
      if (mode === 'encode') {
        const text = getStringInput(ctx.inputs, 'in', '文本');
        const bytes = utf8Encode(text);
        ctx.log(`UTF-8 编码：${Array.from(text).length} 个字符 → ${bytes.length} 字节（${bytesToHex(bytes, true, ' ')}）`);
        return { outputs: { out: bytesValue(bytes) }, notes: [`编码得到 ${bytes.length} 字节`] };
      }
      const bytes = getBytesInput(ctx.inputs, 'in', 'UTF-8 字节');
      const text = utf8Decode(bytes, fieldBool(ctx.params, 'fatal', false));
      ctx.log(`UTF-8 解码：${bytes.length} 字节 → ${Array.from(text).length} 个字符：${JSON.stringify(text)}`);
      return { outputs: { out: stringValue(text) }, notes: [`解码结果：${JSON.stringify(text)}`] };
    },
  },
  {
    type: 'url-codec',
    title: 'URL 编解码',
    category: 'encoding',
    description: 'URL 百分号编码（encodeURIComponent）与解码（decodeURIComponent）。',
    tags: ['url', 'uri', '百分号', 'percent', '编码', '解码'],
    icon: Percent,
    inputs: [{ id: 'in', label: '文本', type: 'string' }],
    outputs: [{ id: 'out', label: '输出文本', type: 'string' }],
    fields: [
      { key: 'mode', label: '转换方向', kind: 'select', options: selectOptions([['encode', '编码：文本 → %XX'], ['decode', '解码：%XX → 文本']]) },
    ],
    defaultParams: { mode: 'encode' },
    run(ctx: RunContext) {
      const mode = fieldString(ctx.params, 'mode', 'encode');
      const text = getStringInput(ctx.inputs, 'in', '文本');
      if (mode === 'encode') {
        let out: string;
        try {
          out = encodeURIComponent(text);
        } catch {
          throw new UserError('URL 编码失败：文本包含无法编码的孤立代理项');
        }
        ctx.log(`URL 编码：${JSON.stringify(text)} → ${out}`);
        return { outputs: { out: stringValue(out) }, notes: [`编码结果：${out}`] };
      }
      let out: string;
      try {
        out = decodeURIComponent(text);
      } catch {
        throw new UserError('URL 解码失败：包含非法的百分号转义序列（例如不完整的 %E4%B8 或错误的 UTF-8 序列）');
      }
      ctx.log(`URL 解码：${text} → ${JSON.stringify(out)}`);
      return { outputs: { out: stringValue(out) }, notes: [`解码结果：${JSON.stringify(out)}`] };
    },
  },
  {
    type: 'unicode-codec',
    title: 'Unicode UTF-16 编解码',
    category: 'encoding',
    description: 'UTF-16LE / UTF-16BE 文本与字节互转，可选写入或识别 BOM（FF FE / FE FF）。',
    tags: ['unicode', 'utf-16', 'utf16', 'utf-16le', 'utf-16be', '宽字符', '编码'],
    icon: Globe,
    inputs: (p) =>
      pairPorts(fieldString(p, 'mode', 'encode'), ENCODING_MODES.unicode.textIn, ENCODING_MODES.unicode.textOut, '文本', 'UTF-16 字节', '输出').inputs,
    outputs: (p) =>
      pairPorts(fieldString(p, 'mode', 'encode'), ENCODING_MODES.unicode.textIn, ENCODING_MODES.unicode.textOut, '文本', 'UTF-16 字节', '输出').outputs,
    fields: [
      { key: 'mode', label: '转换方向', kind: 'select', options: selectOptions([['encode', '编码：文本 → UTF-16 字节'], ['decode', '解码：UTF-16 字节 → 文本']]) },
      { key: 'endian', label: '字节序', kind: 'select', options: selectOptions([['little', 'UTF-16LE 小端'], ['big', 'UTF-16BE 大端']]) },
      { key: 'bom', label: '写入 BOM', kind: 'toggle', showIf: (p) => fieldString(p, 'mode') === 'encode' },
      { key: 'detectBom', label: '自动识别并去除 BOM', kind: 'toggle', showIf: (p) => fieldString(p, 'mode') === 'decode' },
    ],
    defaultParams: { mode: 'encode', endian: 'little', bom: false, detectBom: true },
    run(ctx: RunContext) {
      const mode = fieldString(ctx.params, 'mode', 'encode');
      const endian = fieldString(ctx.params, 'endian', 'little') === 'big' ? 'big' : 'little';
      if (mode === 'encode') {
        const text = getStringInput(ctx.inputs, 'in', '文本');
        const bytes = utf16Encode(text, endian, fieldBool(ctx.params, 'bom', false));
        ctx.log(`UTF-16${endian === 'little' ? 'LE' : 'BE'} 编码：${text.length} 个 UTF-16 码元 → ${bytes.length} 字节（${bytesToHex(bytes, true, ' ')}）`);
        return { outputs: { out: bytesValue(bytes) }, notes: [`编码得到 ${bytes.length} 字节`] };
      }
      const bytes = getBytesInput(ctx.inputs, 'in', 'UTF-16 字节');
      const text = utf16Decode(bytes, endian, fieldBool(ctx.params, 'detectBom', true));
      ctx.log(`UTF-16${endian === 'little' ? 'LE' : 'BE'} 解码：${bytes.length} 字节 → ${JSON.stringify(text)}`);
      return { outputs: { out: stringValue(text) }, notes: [`解码结果：${JSON.stringify(text)}`] };
    },
  },
  {
    type: 'radix-convert',
    title: '进制转换',
    category: 'encoding',
    description: '在 2 / 8 / 10 / 16 进制之间转换任意精度整数。字节数组按大端无符号整数解释，数值直接使用，字符串按“输入进制”解析。',
    tags: ['进制', 'radix', 'base', 'hex', '二进制', '八进制', '十进制', '转换'],
    icon: Hash,
    inputs: [{ id: 'in', label: '输入值', type: 'any', description: '字节数组（大端无符号）/ 数值 / 字符串' }],
    outputs: [{ id: 'out', label: '转换结果', type: 'string' }],
    fields: [
      {
        key: 'inputBase',
        label: '输入进制（仅字符串输入）',
        kind: 'select',
        options: selectOptions([['10', '十进制 (10)'], ['16', '十六进制 (16)'], ['2', '二进制 (2)'], ['8', '八进制 (8)']]),
        hint: '当输入为字符串时按其解析（自动识别 0x / 0b / 0o 前缀，允许负号）。字节与数值输入不受此项影响。',
      },
      { key: 'outputBase', label: '输出进制', kind: 'select', options: selectOptions([['16', '十六进制 (16)'], ['10', '十进制 (10)'], ['2', '二进制 (2)'], ['8', '八进制 (8)']]), hint: '非十进制输出带 0x / 0b / 0o 前缀，十进制不带前缀；负数保留负号。' },
      { key: 'uppercase', label: '十六进制大写', kind: 'toggle', showIf: (p) => fieldString(p, 'outputBase', '16') === '16' },
    ],
    defaultParams: { inputBase: '10', outputBase: '16', uppercase: true },
    run(ctx: RunContext) {
      const v = ctx.inputs.in;
      if (!v) throw new UserError('缺少输入值');
      let n: bigint;
      let sourceDesc: string;
      if (v.kind === 'number') {
        if (typeof v.value === 'number' && !Number.isInteger(v.value)) throw new UserError('进制转换仅支持整数，浮点数请先取整');
        n = typeof v.value === 'bigint' ? v.value : BigInt(v.value);
        sourceDesc = '数值';
      } else if (v.kind === 'bytes') {
        n = v.bytes.reduce((acc, b) => (acc << 8n) | BigInt(b), 0n);
        sourceDesc = `${v.bytes.length} 字节大端无符号整数`;
      } else if (v.kind === 'string') {
        const base = Number(fieldString(ctx.params, 'inputBase', '10')) as 2 | 8 | 10 | 16;
        n = parseInBase(v.text, base);
        sourceDesc = `字符串（${base} 进制）`;
      } else {
        throw new UserError(`进制转换不支持${v.kind === 'boolean' ? '布尔值' : '数组'}输入，请连接字节数组、数值或字符串`);
      }
      const outBase = Number(fieldString(ctx.params, 'outputBase', '16')) as 2 | 8 | 10 | 16;
      let out: string;
      if (outBase === 10) out = n.toString(10);
      else {
        const neg = n < 0n;
        const abs = neg ? -n : n;
        let digits = abs.toString(outBase);
        if (outBase === 16 && fieldBool(ctx.params, 'uppercase', true)) digits = digits.toUpperCase();
        out = (neg ? '-' : '') + (outBase === 16 ? '0x' : outBase === 2 ? '0b' : '0o') + digits;
      }
      ctx.log(`进制转换（${sourceDesc} → ${outBase} 进制）：${out}`);
      return { outputs: { out: stringValue(out) }, notes: [`结果：${out}`] };
    },
  },
  {
    type: 'charset-convert',
    title: '字符集转换',
    category: 'encoding',
    description: 'UTF-8 与 GBK / CP936 之间的编码、解码与直接转码。GBK 映射表内置于前端，完全离线运行。',
    tags: ['字符集', 'gbk', 'cp936', 'utf-8', '转码', '中文', '编码'],
    icon: CaseSensitive,
    inputs: (p) =>
      pairPorts(fieldString(p, 'mode', 'utf8-encode'), ENCODING_MODES.charset.textIn, ENCODING_MODES.charset.textOut, '文本', '输入字节', '输出').inputs,
    outputs: (p) =>
      pairPorts(fieldString(p, 'mode', 'utf8-encode'), ENCODING_MODES.charset.textIn, ENCODING_MODES.charset.textOut, '文本', '输入字节', '输出').outputs,
    fields: [
      {
        key: 'mode',
        label: '转换模式',
        kind: 'select',
        options: selectOptions([
          ['utf8-encode', '文本 → UTF-8 字节'],
          ['utf8-decode', 'UTF-8 字节 → 文本'],
          ['gbk-encode', '文本 → GBK 字节'],
          ['gbk-decode', 'GBK 字节 → 文本'],
          ['utf8-to-gbk', 'UTF-8 字节 → GBK 字节'],
          ['gbk-to-utf8', 'GBK 字节 → UTF-8 字节'],
        ]),
      },
    ],
    defaultParams: { mode: 'gbk-encode' },
    run(ctx: RunContext) {
      const mode = fieldString(ctx.params, 'mode', 'utf8-encode');
      switch (mode) {
        case 'utf8-encode': {
          const text = getStringInput(ctx.inputs, 'in', '文本');
          const bytes = utf8Encode(text);
          ctx.log(`文本 → UTF-8：${bytes.length} 字节（${bytesToHex(bytes, true, ' ')}）`);
          return { outputs: { out: bytesValue(bytes) }, notes: [`UTF-8 共 ${bytes.length} 字节`] };
        }
        case 'utf8-decode': {
          const bytes = getBytesInput(ctx.inputs, 'in', '字节');
          const text = utf8Decode(bytes, true);
          ctx.log(`UTF-8 → 文本：${JSON.stringify(text)}`);
          return { outputs: { out: stringValue(text) }, notes: [`解码结果：${JSON.stringify(text)}`] };
        }
        case 'gbk-encode': {
          const text = getStringInput(ctx.inputs, 'in', '文本');
          const bytes = gbkEncode(text);
          ctx.log(`文本 → GBK：${bytes.length} 字节（${bytesToHex(bytes, true, ' ')}）`);
          return { outputs: { out: bytesValue(bytes) }, notes: [`GBK 共 ${bytes.length} 字节`] };
        }
        case 'gbk-decode': {
          const bytes = getBytesInput(ctx.inputs, 'in', '字节');
          const text = gbkDecode(bytes);
          ctx.log(`GBK → 文本：${JSON.stringify(text)}`);
          return { outputs: { out: stringValue(text) }, notes: [`解码结果：${JSON.stringify(text)}`] };
        }
        case 'utf8-to-gbk': {
          const bytes = getBytesInput(ctx.inputs, 'in', '字节');
          const text = utf8Decode(bytes, true);
          const out = gbkEncode(text);
          ctx.log(`UTF-8 → GBK 转码：${text.length} 个字符，${bytes.length} 字节 → ${out.length} 字节（${bytesToHex(out, true, ' ')}）`);
          return { outputs: { out: bytesValue(out) }, notes: [`转码结果：${bytesToHex(out, true, ' ')}`] };
        }
        case 'gbk-to-utf8': {
          const bytes = getBytesInput(ctx.inputs, 'in', '字节');
          const text = gbkDecode(bytes);
          const out = utf8Encode(text);
          ctx.log(`GBK → UTF-8 转码：${text.length} 个字符，${bytes.length} 字节 → ${out.length} 字节（${bytesToHex(out, true, ' ')}）`);
          return { outputs: { out: bytesValue(out) }, notes: [`转码结果：${bytesToHex(out, true, ' ')}`] };
        }
        default:
          throw new UserError(`未知的字符集转换模式：${mode}`);
      }
    },
  },
  {
    type: 'string-ops',
    title: '字符串处理',
    category: 'encoding',
    description: '对字符串执行反转、切片或替换（按 Unicode 码点处理，不会截断 Emoji 等代理对字符）。',
    tags: ['字符串', 'string', '反转', '切片', '替换', 'replace', 'slice', 'reverse'],
    icon: Replace,
    inputs: [{ id: 'in', label: '输入字符串', type: 'string' }],
    outputs: [{ id: 'out', label: '结果字符串', type: 'string' }],
    fields: [
      { key: 'mode', label: '操作', kind: 'select', options: selectOptions([['reverse', '反转'], ['slice', '切片'], ['replace', '替换']]) },
      { key: 'start', label: '起始位置（负值从末尾计）', kind: 'number', showIf: (p) => fieldString(p, 'mode') === 'slice' },
      { key: 'count', label: '截取长度（-1 表示到末尾）', kind: 'number', showIf: (p) => fieldString(p, 'mode') === 'slice' },
      { key: 'search', label: '查找内容', connectable: true, kind: 'text', mono: true, showIf: (p) => fieldString(p, 'mode') === 'replace' },
      { key: 'replacement', label: '替换为', connectable: true, kind: 'text', mono: true, showIf: (p) => fieldString(p, 'mode') === 'replace' },
      { key: 'replaceAll', label: '替换全部匹配项', kind: 'toggle', showIf: (p) => fieldString(p, 'mode') === 'replace' },
    ],
    defaultParams: { mode: 'reverse', start: 0, count: -1, search: '', replacement: '', replaceAll: true },
    run(ctx: RunContext) {
      const text = getStringInput(ctx.inputs, 'in', '输入字符串');
      const chars = Array.from(text);
      const mode = fieldString(ctx.params, 'mode', 'reverse');
      let out: string;
      if (mode === 'reverse') {
        out = chars.reverse().join('');
        ctx.log(`字符串反转：${JSON.stringify(text)} → ${JSON.stringify(out)}`);
      } else if (mode === 'slice') {
        const startRaw = Math.trunc(fieldNumber(ctx.params, 'start', 0));
        const countRaw = Math.trunc(fieldNumber(ctx.params, 'count', -1));
        const len = chars.length;
        let start = startRaw < 0 ? len + startRaw : startRaw;
        start = Math.max(0, Math.min(len, start));
        const end = countRaw < 0 ? len : Math.max(start, Math.min(len, start + countRaw));
        out = chars.slice(start, end).join('');
        ctx.log(`字符串切片 [${startRaw}${countRaw < 0 ? ':末尾' : `:+${countRaw}`}] → 实际 [${start}, ${end})，结果：${JSON.stringify(out)}`);
      } else {
        const search = fieldString(ctx.params, 'search', '');
        const replacement = fieldString(ctx.params, 'replacement', '');
        if (search === '') throw new UserError('替换操作的“查找内容”不能为空');
        if (fieldBool(ctx.params, 'replaceAll', true)) out = text.split(search).join(replacement);
        else out = text.replace(search, () => replacement);
        const occurrences = text.split(search).length - 1;
        ctx.log(`字符串替换：找到 ${occurrences} 处 “${search}”，${fieldBool(ctx.params, 'replaceAll', true) ? '全部替换' : '仅替换第一处'} → ${JSON.stringify(out)}`);
      }
      return { outputs: { out: stringValue(out) }, notes: [`结果：${JSON.stringify(out)}`] };
    },
  },
  {
    type: 'numeric-calc',
    title: '数值运算',
    category: 'encoding',
    description: '任意精度整数加、减、乘、整除、取模。输入端口优先于参数默认值；除法向零截断，除以 0 时报错。',
    tags: ['数值', '计算', '加减乘除', 'math', 'bigint', '算术', 'mod'],
    icon: Calculator,
    inputs: [
      { id: 'a', label: '操作数 A（可选，优先）', type: 'any', optional: true },
      { id: 'b', label: '操作数 B（可选，优先）', type: 'any', optional: true },
    ],
    outputs: [
      { id: 'result', label: '结果（数值）', type: 'number' },
      { id: 'bytes', label: '结果（字节）', type: 'bytes' },
      { id: 'hex', label: '结果 Hex 文本', type: 'string' },
    ],
    fields: [
      {
        key: 'op',
        label: '运算符',
        kind: 'select',
        options: selectOptions([['add', '加 +'], ['sub', '减 −'], ['mul', '乘 ×'], ['div', '整除 ÷（向零截断）'], ['mod', '取模 mod']]),
      },
      { key: 'a', label: '操作数 A（默认值）', kind: 'text', mono: true, placeholder: '10 或 0x10' },
      { key: 'b', label: '操作数 B（默认值）', kind: 'text', mono: true, placeholder: '3 或 0x03' },
      {
        key: 'byteWidth',
        label: '字节输出宽度',
        kind: 'select',
        options: selectOptions([
          ['auto', '自动最短宽度'],
          ['1', '1 字节'],
          ['2', '2 字节'],
          ['4', '4 字节'],
          ['8', '8 字节'],
        ]),
      },
      {
        key: 'endian',
        label: '字节输出字节序',
        kind: 'select',
        options: selectOptions([
          ['big', '大端 (Big-Endian)'],
          ['little', '小端 (Little-Endian)'],
        ]),
      },
    ],
    defaultParams: { op: 'add', a: '10', b: '3', byteWidth: 'auto', endian: 'big' },
    run(ctx: RunContext) {
      const resolve = (id: 'a' | 'b', label: string): bigint => {
        if (ctx.inputs[id]) return valueToBigInt(ctx.inputs[id]!, `操作数 ${label.toUpperCase()}`);
        try {
          return parseBigIntFlexible(fieldString(ctx.params, id, '0'));
        } catch (e) {
          throw new UserError(`操作数 ${label.toUpperCase()} 无法解析：${e instanceof Error ? e.message : String(e)}`);
        }
      };
      const a = resolve('a', 'A');
      const b = resolve('b', 'B');
      const op = fieldString(ctx.params, 'op', 'add');
      let r: bigint;
      let symbol: string;
      switch (op) {
        case 'add':
          r = a + b;
          symbol = '+';
          break;
        case 'sub':
          r = a - b;
          symbol = '−';
          break;
        case 'mul':
          r = a * b;
          symbol = '×';
          break;
        case 'div':
          if (b === 0n) throw new UserError('除数不能为 0');
          r = a / b;
          symbol = '÷';
          break;
        case 'mod':
          if (b === 0n) throw new UserError('模数不能为 0');
          r = a % b;
          symbol = 'mod';
          break;
        default:
          throw new UserError(`未知的运算符：${op}`);
      }
      const hex = (r < 0n ? '-0x' : '0x') + (r < 0n ? -r : r).toString(16).toUpperCase();
      ctx.log(`${a.toString()} ${symbol} ${b.toString()} = ${r.toString()}（${hex}）`);
      const wRaw = fieldString(ctx.params, 'byteWidth', 'auto');
      const width = wRaw === 'auto' ? 'auto' : (Number(wRaw) as 1 | 2 | 4 | 8);
      const endian = fieldString(ctx.params, 'endian', 'big') === 'little' ? 'little' : 'big';
      let bytesOut: ReturnType<typeof bytesValue> | undefined;
      try {
        bytesOut = bytesValue(packNumberToBytes(r, { width, endian, signed: r < 0n }, '运算结果'));
      } catch {
        bytesOut = undefined;
      }
      return { outputs: { result: numberValue(r), bytes: bytesOut, hex: stringValue(hex) }, notes: [`${a} ${symbol} ${b} = ${r}`] };
    },
  },
  {
    type: 'compression',
    title: '压缩 / 解压',
    category: 'encoding',
    description: '使用 pako 在本机执行 zlib（deflate）或 gzip 压缩与解压。',
    tags: ['压缩', '解压', 'zlib', 'gzip', 'pako', 'deflate', 'inflate'],
    icon: FileArchive,
    inputs: [{ id: 'data', label: '数据', type: 'bytes' }],
    outputs: [{ id: 'out', label: '结果', type: 'bytes' }],
    fields: [
      { key: 'format', label: '格式', kind: 'select', options: selectOptions([['zlib', 'zlib（RFC 1950）'], ['gzip', 'gzip（RFC 1952）']]) },
      { key: 'mode', label: '操作', kind: 'select', options: selectOptions([['compress', '压缩'], ['decompress', '解压']]) },
    ],
    defaultParams: { format: 'zlib', mode: 'compress' },
    run(ctx: RunContext) {
      const data = getBytesInput(ctx.inputs, 'data');
      const format = fieldString(ctx.params, 'format', 'zlib') === 'gzip' ? 'gzip' : 'zlib';
      const mode = fieldString(ctx.params, 'mode', 'compress');
      const MAX_DECOMPRESS_BYTES = 64 * 1024 * 1024;
      let result: Uint8Array;
      try {
        if (mode === 'compress') {
          const out = format === 'gzip' ? gzip(data) : deflate(data);
          result = out instanceof Uint8Array ? out : new Uint8Array(out);
        } else {
          if (data.length === 0) throw new UserError('输入为空，无法解压');
          // 流式解压：分块送入并在每个输出块回调中立即检查 64 MB 上限，防止解压炸弹耗尽内存
          const chunks: Uint8Array[] = [];
          let totalBytes = 0;
          let exceeded = false;
          let ended = false;
          let endStatus = 0;
          const inflator = new Inflate({ windowBits: format === 'gzip' ? 31 : 15 });
          inflator.onEnd = (status: number) => {
            ended = true;
            endStatus = status;
          };
          inflator.onData = (chunk: Uint8Array) => {
            totalBytes += chunk.length;
            if (totalBytes > MAX_DECOMPRESS_BYTES) {
              exceeded = true;
              throw new UserError('解压结果超过 64 MB 安全上限，已中止');
            }
            chunks.push(chunk.slice());
          };
          const FEED_CHUNK = 65536;
          for (let pos = 0; pos < data.length; pos += FEED_CHUNK) {
            const isLast = pos + FEED_CHUNK >= data.length;
            inflator.push(data.subarray(pos, Math.min(pos + FEED_CHUNK, data.length)), isLast);
            if (exceeded) throw new UserError('解压结果超过 64 MB 安全上限，已中止');
            if (inflator.err) {
              throw new Error(inflator.msg || `pako error ${inflator.err}`);
            }
          }
          if (!ended || endStatus !== 0) {
            throw new Error(inflator.msg || '压缩流不完整或格式错误');
          }
          result = new Uint8Array(totalBytes);
          let offset = 0;
          for (const c of chunks) {
            result.set(c, offset);
            offset += c.length;
          }
        }
      } catch (e) {
        if (e instanceof UserError) throw e;
        const msg = e instanceof Error ? e.message : String(e);
        throw new UserError(`${format === 'gzip' ? 'gzip' : 'zlib'} ${mode === 'compress' ? '压缩' : '解压'}失败：${msg || '数据格式无效或已损坏'}`);
      }
      const note = `${format.toUpperCase()} ${mode === 'compress' ? '压缩' : '解压'}：${formatByteCount(data.length)} → ${formatByteCount(result.length)}`;
      ctx.log(note);
      return { outputs: { out: bytesValue(result) }, notes: [note] };
    },
  },
];

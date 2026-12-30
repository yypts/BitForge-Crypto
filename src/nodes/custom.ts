import { Cpu, Grid3X3, LockKeyhole } from 'lucide-react';
import type { NodeDefinition, RunContext } from './types';
import { fieldBool, fieldString, requireInt, selectOptions } from './types';
import {
  UserError,
  bigIntToBytes,
  bytesToBigInt,
  bytesToHex,
  parseBigIntFlexible,
} from '../lib/bytes';
import {
  AES_SBOX,
  AES_SBOX_HEX_STRING,
  applySbox,
  invertSbox,
  parseDelta,
  parseSboxSpec,
  teaFamilyTransform,
  validateSbox,
  type TeaMode,
} from '../lib/customCrypto';
import {
  bitShiftArithmeticRight,
  bitShiftLeft,
  bitShiftLogicalRight,
  bitwiseNot,
  reverseBits,
  rotateLeft,
  rotateRight,
  swapEndian,
} from '../lib/bits';
import { bytesValue, getBytesInput } from '../lib/values';
import { decodeKeyMaterial } from './crypto';

export const KEY_ENCODING_FIELD_OPTIONS = [
  { value: 'hex', label: 'Hex 十六进制' },
  { value: 'text', label: 'UTF-8 文本' },
  { value: 'base64', label: 'Base64' },
];

function shortHex(bytes: Uint8Array, maxBytes = 24): string {
  const hex = bytesToHex(bytes.subarray(0, maxBytes), true, ' ');
  return bytes.length > maxBytes ? `${hex} …（共 ${bytes.length} 字节）` : hex || '(空)';
}

/* ------------------------------------------------------------------ */
/* 1. 自定义 S 盒                                                       */
/* ------------------------------------------------------------------ */

export const sboxNode: NodeDefinition = {
  type: 'sbox',
  title: '自定义 S 盒',
  category: 'custom',
  description: '使用 256 字节 S 盒对数据进行正向或逆向字节替换，自动校验长度与双射性并生成逆 S 盒；支持指定替换轮数。',
  tags: ['sbox', 's 盒', '替换', '代换', 'spn', '自定义', 'ctf', '逆 s 盒'],
  icon: Grid3X3,
  width: 310,
  inputs: [
    { id: 'data', label: '数据', type: 'bytes' },
    { id: 'sbox', label: 'S 盒（可选，优先）', type: 'bytes', optional: true, description: '连接 256 字节 S 盒后覆盖参数中的 S 盒' },
  ],
  outputs: [
    { id: 'out', label: '替换结果', type: 'bytes' },
    { id: 'inverse', label: '逆 S 盒（自动生成）', type: 'bytes' },
  ],
  fields: [
    {
      key: 'sboxInput',
      label: 'S 盒定义（256 字节）',
      kind: 'textarea',
      rows: 4,
      mono: true,
      hint: '支持 512 位 Hex 字符串（可带 0x 前缀与分隔符）或 256 个 0–255 整数组成的数组（JSON / 逗号 / 空格分隔）。长度必须为 256 字节且为双射（每个值恰好出现一次）。默认填入 AES S 盒。',
    },
    {
      key: 'direction',
      label: '替换方向',
      kind: 'select',
      options: selectOptions([
        ['forward', '正向替换 S[x]'],
        ['inverse', '逆向替换 S⁻¹[x]（自动求逆）'],
      ]),
      hint: '逆向替换会先校验 S 盒为双射，再自动生成逆 S 盒进行查表。',
    },
    { key: 'rounds', label: '替换轮数', kind: 'number', min: 1, max: 100000, hint: '每轮对所有字节重复执行同一替换表。' },
  ],
  defaultParams: { sboxInput: AES_SBOX_HEX_STRING, direction: 'forward', rounds: 1 },
  run(ctx: RunContext) {
    const data = getBytesInput(ctx.inputs, 'data');
    let sbox: Uint8Array;
    let source: string;
    if (ctx.inputs.sbox) {
      if (ctx.inputs.sbox.kind !== 'bytes') throw new UserError('S 盒输入需要字节数组');
      sbox = ctx.inputs.sbox.bytes;
      source = 'S 盒输入端口';
    } else {
      sbox = parseSboxSpec(fieldString(ctx.params, 'sboxInput', ''));
      source = '参数定义';
    }
    validateSbox(sbox);
    const inverse = invertSbox(sbox);
    const direction = fieldString(ctx.params, 'direction', 'forward') === 'inverse' ? 'inverse' : 'forward';
    const rounds = requireInt(ctx.params, 'rounds', '替换轮数');
    if (rounds < 1) throw new UserError('替换轮数必须为正整数');
    if (rounds > 100000) throw new UserError('替换轮数过大（上限 100000）');
    const table = direction === 'inverse' ? inverse : sbox;
    let state: Uint8Array = data.slice();
    ctx.log(`S 盒校验通过（来源：${source}，256 字节，双射有效），已自动生成逆 S 盒`);
    ctx.log(`模式：${direction === 'forward' ? '正向替换 S[x]' : '逆向替换 S⁻¹[x]'}，轮数：${rounds}，数据 ${data.length} 字节`);
    for (let r = 1; r <= rounds; r++) {
      state = applySbox(state, table);
      if (rounds <= 16 || r === rounds) {
        ctx.log(`第 ${r}/${rounds} 轮替换结果：${shortHex(state, 32)}`);
      }
    }
    const note = `S 盒${direction === 'forward' ? '正向' : '逆向'}替换 ${rounds} 轮：${data.length} 字节 → ${shortHex(state, 20)}`;
    return {
      outputs: { out: bytesValue(state), inverse: bytesValue(inverse) },
      notes: [note],
    };
  },
};

/* ------------------------------------------------------------------ */
/* 2. 自定义 TEA 家族                                                   */
/* ------------------------------------------------------------------ */

export const teaFamilyNode: NodeDefinition = {
  type: 'tea-family',
  title: '自定义 TEA 家族',
  category: 'custom',
  description: '纯 JavaScript 实现的 TEA / XTEA / XXTEA（默认 32 位大端字序，可切换小端以匹配 x86/ARM 内存布局），支持 128 位密钥、可配置轮数与 Delta、加解密方向、PKCS#7 填充与逐轮日志。',
  tags: ['tea', 'xtea', 'xxtea', '分组密码', 'ecb', '自定义', 'ctf', '加密', '解密'],
  icon: LockKeyhole,
  width: 320,
  inputs: [{ id: 'data', label: '数据', type: 'bytes' }],
  outputs: [{ id: 'out', label: '结果', type: 'bytes' }],
  fields: [
    {
      key: 'mode',
      label: '算法模式',
      kind: 'select',
      options: selectOptions([
        ['TEA', 'TEA（64 位分组）'],
        ['XTEA', 'XTEA（64 位分组，改进密钥调度）'],
        ['XXTEA', 'XXTEA（可变长度分组，至少 8 字节）'],
      ]),
      hint: 'TEA / XTEA 按 8 字节 ECB 分组独立处理；XXTEA 将整段数据作为一个可变长分组（至少 8 字节）。',
    },
    { key: 'direction', label: '操作方向', kind: 'select', options: selectOptions([['encrypt', '加密'], ['decrypt', '解密']]) },
    { key: 'keyEncoding', label: '密钥编码', kind: 'select', options: KEY_ENCODING_FIELD_OPTIONS },
    { key: 'key', label: '密钥（128 位 / 16 字节）', kind: 'text', mono: true, connectable: true, hint: '解码后必须恰好为 16 字节；长度不符会报错。' },
    { key: 'rounds', label: '轮数', kind: 'number', min: 1, max: 100000, connectable: true, hint: '默认 32 轮；XXTEA 同样使用此项作为循环轮数（标准建议值为 6 + 52/n）。' },
    { key: 'delta', label: 'Delta 值（32 位）', kind: 'text', mono: true, connectable: true, placeholder: '0x9E3779B9', hint: '支持十进制或 0x 十六进制，按 32 位无符号整数回绕。' },
    { key: 'endian', label: '32 位字字节序', kind: 'select', options: selectOptions([['big', '大端 Big-endian（默认）'], ['little', '小端 Little-endian（x86/ARM 常见）']]) },
    { key: 'padding', label: 'PKCS#7 填充（8 字节块）', kind: 'toggle', hint: '开启后可处理任意长度明文；关闭时数据长度必须为 8 字节的整数倍（XXTEA 至少 8 字节）。' },
    { key: 'logRounds', label: '在日志中输出每轮中间结果', kind: 'toggle', hint: '开启后会逐轮记录中间状态（最多 160 条，超出部分省略）。' },
  ],
  defaultParams: {
    mode: 'TEA',
    direction: 'encrypt',
    keyEncoding: 'hex',
    key: '000102030405060708090A0B0C0D0E0F',
    rounds: 32,
    delta: '0x9E3779B9',
    endian: 'big',
    padding: true,
    logRounds: false,
  },
  run(ctx: RunContext) {
    const data = getBytesInput(ctx.inputs, 'data');
    const mode = fieldString(ctx.params, 'mode', 'TEA') as TeaMode;
    if (!['TEA', 'XTEA', 'XXTEA'].includes(mode)) throw new UserError(`未知的 TEA 模式：${mode}`);
    const dirRaw = fieldString(ctx.params, 'direction', 'encrypt');
    if (dirRaw !== 'encrypt' && dirRaw !== 'decrypt') throw new UserError(`不支持的 TEA 操作方向：“${dirRaw}”`);
    const encrypt = dirRaw === 'encrypt';
    const key = ctx.inputs['param:key']?.kind === 'bytes' ? ctx.inputs['param:key'].bytes : decodeKeyMaterial(fieldString(ctx.params, 'key', ''), fieldString(ctx.params, 'keyEncoding', 'hex'), 'TEA 密钥');
    const endian = fieldString(ctx.params, 'endian', 'big') === 'little' ? 'little' : 'big';
    if (key.length !== 16) throw new UserError(`TEA 家族密钥必须为 128 位（16 字节），当前解码得到 ${key.length} 字节`);
    const rounds = requireInt(ctx.params, 'rounds', '轮数');
    const delta = parseDelta(fieldString(ctx.params, 'delta', '0x9E3779B9'));
    const padding = fieldBool(ctx.params, 'padding', true);
    const logRounds = fieldBool(ctx.params, 'logRounds', false);
    ctx.log(`参数：${mode} · ${encrypt ? '加密' : '解密'} · ${rounds} 轮 · Delta=0x${delta.toString(16).toUpperCase().padStart(8, '0')} · ${padding ? 'PKCS#7 填充' : '无填充'} · 密钥 16 字节 · 数据 ${data.length} 字节`);
    let logged = 0;
    let omitted = false;
    const out = teaFamilyTransform(data, {
      mode,
      encrypt,
      key,
      rounds,
      delta,
      endian,
      padding,
      onRound: logRounds
        ? (round, blockIndex, blocks, state) => {
            if (logged >= 160) {
              omitted = true;
              return;
            }
            logged++;
            ctx.log(`第 ${round}/${rounds} 轮${blocks > 1 ? ` · 分组 ${blockIndex + 1}/${blocks}` : ''} → ${shortHex(state, 24)}`);
          }
        : undefined,
    });
    if (omitted) ctx.log('逐轮日志超过 160 条，后续轮次已省略');
    const note = `${mode}-ECB ${encrypt ? '加密' : '解密'}：${rounds} 轮，${padding ? 'PKCS#7 填充' : '无填充'}，${data.length} 字节 → ${out.length} 字节`;
    ctx.log(`${note}，结果：${shortHex(out, 32)}`);
    return { outputs: { out: bytesValue(out) }, notes: [note] };
  },
};

/* ------------------------------------------------------------------ */
/* 3. 通用轮函数                                                        */
/* ------------------------------------------------------------------ */

type ArithmeticOp = 'xor' | 'add' | 'sub' | 'mul';
type ShiftOp = 'shl' | 'shr' | 'sar' | 'rol' | 'ror';
type SimpleOp = 'not' | 'swap' | 'bitrev' | 'sbox' | 'inv_sbox';

type RoundOp =
  | { op: ArithmeticOp; operand: string; line: number }
  | { op: ShiftOp; bits: number; line: number }
  | { op: SimpleOp; line: number };

const ROUND_OPS_HELP =
  '每行（或分号分隔）一条操作，按顺序组合：xor key（按密钥字节循环异或）、xor <round|常量>（与整体大端整数异或，右对齐到低位）、add/sub/mul <key|round|常量>（整体大端整数模 2^(8n) 运算）、shl/shr/sar/rol/ror <位数>、not、swap（字节逆序）、bitrev（位反转）、sbox / inv_sbox（应用下方 S 盒或其逆）。# 或 // 开头为注释；round 为从 0 开始的当前轮序号。';

function parseRoundRules(ruleText: string): RoundOp[] {
  const lines = ruleText.split(/[\n;]+/);
  const ops: RoundOp[] = [];
  lines.forEach((rawLine, idx) => {
    const lineNo = idx + 1;
    let line = rawLine.trim();
    if (line === '' || line.startsWith('#') || line.startsWith('//')) return;
    line = line.replace(/\s*\/\/.*$/, '').replace(/\s+#.*$/, '').trim();
    if (line === '') return;
    const parts = line.split(/\s+/);
    const op = parts[0].toLowerCase();
    const arg = parts[1];
    if (parts.length > 2) throw new UserError(`轮函数规则第 ${lineNo} 行 “${rawLine.trim()}” 参数过多，每条规则只接受一个参数`);
    if (['xor', 'add', 'sub', 'mul'].includes(op)) {
      if (!arg) throw new UserError(`轮函数规则第 ${lineNo} 行：${op} 需要一个操作数（key、round 或整数常量）`);
      ops.push({ op: op as ArithmeticOp, operand: arg, line: lineNo });
    } else if (['shl', 'shr', 'sar', 'rol', 'ror'].includes(op)) {
      if (!arg || !/^\d+$/.test(arg)) throw new UserError(`轮函数规则第 ${lineNo} 行：${op} 需要一个非负整数位数`);
      const bits = Number(arg);
      if (!Number.isSafeInteger(bits) || bits > 1_000_000) throw new UserError(`轮函数规则第 ${lineNo} 行：位数 ${arg} 超出允许范围`);
      ops.push({ op: op as ShiftOp, bits, line: lineNo });
    } else if (['not', 'swap', 'bitrev', 'sbox', 'inv_sbox'].includes(op)) {
      if (arg) throw new UserError(`轮函数规则第 ${lineNo} 行：${op} 不需要参数`);
      ops.push({ op: op as SimpleOp, line: lineNo });
    } else {
      throw new UserError(`轮函数规则第 ${lineNo} 行：未知操作 “${parts[0]}”。${ROUND_OPS_HELP}`);
    }
  });
  if (ops.length === 0) throw new UserError(`轮函数规则为空。${ROUND_OPS_HELP}`);
  return ops;
}

function parseSboxParam(text: string): { sbox: Uint8Array; inv: Uint8Array } {
  const t = text.trim().toLowerCase();
  let sbox: Uint8Array;
  if (t === '' || t === 'aes') sbox = AES_SBOX;
  else if (t === 'identity') sbox = Uint8Array.from({ length: 256 }, (_, i) => i);
  else sbox = parseSboxSpec(text, '轮函数 S 盒');
  validateSbox(sbox, '轮函数 S 盒');
  return { sbox, inv: invertSbox(sbox, '轮函数 S 盒') };
}

function operandToBytes(operandRaw: string, round: number, key: Uint8Array): { bytes: Uint8Array; value: bigint } {
  const operand = operandRaw.toLowerCase();
  if (operand === 'key') {
    if (key.length === 0) throw new UserError('轮函数使用了 key 操作数，但密钥为空，请填写密钥或连接密钥输入');
    return { bytes: key, value: bytesToBigInt(key) };
  }
  if (operand === 'round') {
    const v = BigInt(round) & 0xffffffffn;
    return { bytes: bigIntToBytes(v, 4), value: v };
  }
  let v: bigint;
  try {
    v = parseBigIntFlexible(operandRaw);
  } catch (e) {
    throw new UserError(`轮函数操作数 “${operandRaw}” 无法解析（可用 key、round 或非负整数/0x 常量）：${e instanceof Error ? e.message : String(e)}`);
  }
  if (v < 0n) throw new UserError(`轮函数操作数 “${operandRaw}” 不能为负数`);
  return { bytes: bigIntToBytes(v), value: v };
}

export const roundFnNode: NodeDefinition = {
  type: 'round-fn',
  title: '通用轮函数',
  category: 'custom',
  description: '用简单规则组合“移位 + 加法 + XOR + S 盒查表”等操作定义一轮变换，并迭代多轮，快速搭建非标准分组密码变体。',
  tags: ['轮函数', 'round', 'feistel', 'spn', 'arx', '自定义', 'ctf', '密码变体'],
  icon: Cpu,
  width: 330,
  inputs: [
    { id: 'data', label: '数据', type: 'bytes' },
    { id: 'key', label: '密钥（可选，优先）', type: 'bytes', optional: true, description: '连接后覆盖参数中的密钥' },
  ],
  outputs: [{ id: 'out', label: '轮函数结果', type: 'bytes' }],
  fields: [
    {
      key: 'rule',
      label: '每轮操作规则（每行一条）',
      kind: 'textarea',
      rows: 7,
      mono: true,
      hint: ROUND_OPS_HELP,
    },
    { key: 'rounds', label: '迭代轮数', kind: 'number', min: 1, max: 10000 },
    { key: 'keyEncoding', label: '密钥编码', kind: 'select', options: KEY_ENCODING_FIELD_OPTIONS },
    { key: 'key', label: '密钥（key 操作数使用）', kind: 'text', mono: true, placeholder: '例如：BitForge 或 00112233' },
    {
      key: 'sbox',
      label: 'S 盒（sbox 操作数使用）',
      kind: 'text',
      mono: true,
      placeholder: 'aes / identity / 512 位 Hex / 整数数组',
      hint: '填写 aes 使用 AES S 盒，identity 为恒等表，也可填写 256 字节 S 盒的 Hex 字符串或整数数组。',
    },
    { key: 'logRounds', label: '在日志中输出每轮中间结果', kind: 'toggle', hint: '开启后会记录每一轮结束后的状态（最多 200 条）。' },
  ],
  defaultParams: {
    rule: 'xor key\nsbox\nrol 3\nadd round',
    rounds: 8,
    keyEncoding: 'text',
    key: 'BitForge',
    sbox: 'aes',
    logRounds: false,
  },
  async run(ctx: RunContext) {
    const data = getBytesInput(ctx.inputs, 'data');
    const rounds = requireInt(ctx.params, 'rounds', '迭代轮数');
    if (rounds < 1) throw new UserError('迭代轮数必须为正整数');
    if (rounds > 10000) throw new UserError('迭代轮数过大（上限 10000）');
    const ops = parseRoundRules(fieldString(ctx.params, 'rule', ''));
    const logRounds = fieldBool(ctx.params, 'logRounds', false);
    let key: Uint8Array;
    if (ctx.inputs.key) {
      if (ctx.inputs.key.kind !== 'bytes') throw new UserError('密钥输入需要字节数组');
      key = ctx.inputs.key.bytes;
    } else {
      key = decodeKeyMaterial(fieldString(ctx.params, 'key', ''), fieldString(ctx.params, 'keyEncoding', 'text'), '轮函数密钥');
    }
    const needSbox = ops.some((o) => o.op === 'sbox' || o.op === 'inv_sbox');
    const sboxData = needSbox ? parseSboxParam(fieldString(ctx.params, 'sbox', 'aes')) : null;
    ctx.log(`规则解析成功：${ops.length} 条操作 × ${rounds} 轮${needSbox ? '（已加载 S 盒与逆 S 盒）' : ''}；密钥 ${key.length} 字节；数据 ${data.length} 字节`);
    ctx.log(
      `操作序列：${ops
        .map((o) => ('operand' in o ? `${o.op} ${o.operand}` : 'bits' in o ? `${o.op} ${o.bits}` : o.op))
        .join(' → ')}`,
    );

    let state: Uint8Array = data.slice();
    let logged = 0;
    for (let round = 0; round < rounds; round++) {
      ctx.throwIfCancelled();
      for (const op of ops) {
        switch (op.op) {
          case 'xor': {
            if (op.operand.toLowerCase() === 'key') {
              if (key.length === 0) throw new UserError('轮函数使用了 xor key，但密钥为空，请填写密钥或连接密钥输入');
              const out = new Uint8Array(state.length);
              for (let i = 0; i < state.length; i++) out[i] = state[i] ^ key[i % key.length];
              state = out;
            } else {
              const operand = operandToBytes(op.operand, round, key);
              state = bigIntToBytes(bytesToBigInt(state) ^ operand.value, state.length);
            }
            break;
          }
          case 'add':
          case 'sub':
          case 'mul': {
            const operand = operandToBytes(op.operand, round, key);
            const n = state.length;
            const a = bytesToBigInt(state);
            const r = op.op === 'add' ? a + operand.value : op.op === 'sub' ? a - operand.value : a * operand.value;
            state = bigIntToBytes(r, n);
            break;
          }
          case 'shl':
            state = bitShiftLeft(state, op.bits).bytes;
            break;
          case 'shr':
            state = bitShiftLogicalRight(state, op.bits).bytes;
            break;
          case 'sar':
            state = bitShiftArithmeticRight(state, op.bits).bytes;
            break;
          case 'rol':
            state = rotateLeft(state, op.bits).bytes;
            break;
          case 'ror':
            state = rotateRight(state, op.bits).bytes;
            break;
          case 'not':
            state = bitwiseNot(state).bytes;
            break;
          case 'swap':
            state = swapEndian(state).bytes;
            break;
          case 'bitrev':
            state = reverseBits(state).bytes;
            break;
          case 'sbox':
            state = applySbox(state, sboxData!.sbox);
            break;
          case 'inv_sbox':
            state = applySbox(state, sboxData!.inv);
            break;
        }
      }
      if (logRounds && logged < 200) {
        logged++;
        ctx.log(`第 ${round + 1}/${rounds} 轮 → ${shortHex(state, 32)}`);
      }
      if (rounds > 32 && round % 16 === 15) await ctx.yieldToUI();
    }
    if (logRounds && rounds > 200) ctx.log('逐轮日志超过 200 条，后续轮次已省略');
    const note = `通用轮函数：${rounds} 轮 × ${ops.length} 条规则 → ${shortHex(state, 28)}`;
    ctx.log(note);
    return { outputs: { out: bytesValue(state) }, notes: [note] };
  },
};

export const customNodes: NodeDefinition[] = [sboxNode, teaFamilyNode, roundFnNode];

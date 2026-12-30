import { ChartColumn, GitCompare, KeyRound, Layers, RotateCw, Search, Zap } from 'lucide-react';
import type { NodeDefinition, RunContext } from './types';
import { fieldNumber, fieldString, requireInt, selectOptions } from './types';
import type { Params, PortDef, PortValue } from '../types';
import { UserError, bytesToHex, hexToBytes, parseBigIntFlexible } from '../lib/bytes';
import { teaBlock } from '../lib/customCrypto';
import {
  bytesToDisplayText,
  formatScoreColumns,
  readabilityScore,
  type ReadabilityBreakdown,
} from '../lib/scoring';
import {
  arrayValue,
  booleanValue,
  bytesValue,
  formatValueShort,
  getBytesInput,
  numberValue,
  stringValue,
  valueToBytes,
} from '../lib/values';

interface CrackCandidate {
  keyDesc: string;
  keyBytes?: Uint8Array;
  plain: Uint8Array;
  breakdown: ReadabilityBreakdown;
}

function compareCandidates(a: CrackCandidate, b: CrackCandidate): number {
  return (
    b.breakdown.score - a.breakdown.score ||
    b.breakdown.printableRatio - a.breakdown.printableRatio ||
    a.keyDesc.localeCompare(b.keyDesc)
  );
}

/** 维护按评分降序排列的 Top-N 候选（插入时即截断，避免保存海量结果） */
function pushTop(list: CrackCandidate[], cand: CrackCandidate, max: number): void {
  let idx = list.findIndex((x) => compareCandidates(cand, x) < 0);
  if (idx === -1) idx = list.length;
  if (idx >= max) return;
  list.splice(idx, 0, cand);
  if (list.length > max) list.pop();
}

function hexShort(bytes: Uint8Array, maxBytes = 12): string {
  const s = bytesToHex(bytes.subarray(0, maxBytes), true, ' ');
  return bytes.length > maxBytes ? `${s} …` : s || '(空)';
}

function formatCandidateLine(rank: number, c: CrackCandidate): string {
  return `#${rank} 评分 ${c.breakdown.score.toFixed(1)} | ${c.keyDesc} | 可打印 ${(c.breakdown.printableRatio * 100).toFixed(0)}% · 熵 ${c.breakdown.entropy.toFixed(2)} · 卡方 ${c.breakdown.chiSquare.toFixed(1)} | 明文 "${bytesToDisplayText(c.plain, 36)}" | Hex ${hexShort(c.plain, 10)}`;
}

function buildCandidateTable(list: CrackCandidate[]): string {
  if (list.length === 0) return '(没有找到候选结果)';
  return list.map((c, i) => formatCandidateLine(i + 1, c)).join('\n');
}

/* ------------------------------------------------------------------ */
/* 1. XOR 单字节 / 多字节爆破                                           */
/* ------------------------------------------------------------------ */

export const xorBruteNode: NodeDefinition = {
  type: 'xor-brute',
  title: 'XOR 密钥爆破',
  category: 'crack',
  description: '自动尝试单字节（0x00–0xFF）及多字节循环 XOR 密钥，按统一可读性评分排序输出最佳明文与候选榜单。',
  tags: ['xor', '爆破', 'brute', '单字节', '多字节', 'ctf', 'xor brute'],
  icon: KeyRound,
  width: 330,
  inputs: [{ id: 'data', label: '密文字节', type: 'bytes' }],
  outputs: [
    { id: 'best', label: '最佳明文', type: 'bytes' },
    { id: 'bestKey', label: '最佳密钥', type: 'bytes' },
    { id: 'candidates', label: '候选榜单（文本）', type: 'string' },
    { id: 'results', label: '候选明文数组', type: 'array' },
  ],
  fields: [
    { key: 'keyLengthMin', label: '最小密钥长度（字节）', kind: 'number', min: 1, max: 3, hint: '单字节爆破设为 1；多字节时与最大长度共同确定范围。' },
    { key: 'keyLengthMax', label: '最大密钥长度（字节）', kind: 'number', min: 1, max: 3, hint: '上限 3（3 字节共 16,777,216 个密钥，可能较慢，可随时点击顶部“中断”）。' },
    { key: 'maxResults', label: '保留最优结果数', kind: 'number', min: 1, max: 50, hint: '候选榜单与候选明文数组最多保留前 N 个，避免结果过多。' },
  ],
  defaultParams: { keyLengthMin: 1, keyLengthMax: 1, maxResults: 12 },
  async run(ctx: RunContext) {
    const data = getBytesInput(ctx.inputs, 'data');
    if (data.length === 0) throw new UserError('密文数据为空，无法进行 XOR 爆破');
    const minLen = requireInt(ctx.params, 'keyLengthMin', '最小密钥长度');
    const maxLen = requireInt(ctx.params, 'keyLengthMax', '最大密钥长度');
    const maxResults = Math.min(50, Math.max(1, requireInt(ctx.params, 'maxResults', '保留最优结果数')));
    if (minLen < 1 || maxLen > 3) throw new UserError('XOR 爆破密钥长度范围为 1–3 字节');
    if (minLen > maxLen) throw new UserError(`最小密钥长度（${minLen}）不能大于最大密钥长度（${maxLen}）`);
    let total = 0;
    for (let l = minLen; l <= maxLen; l++) total += 256 ** l;
    const top: CrackCandidate[] = [];
    let evaluated = 0;
    let cancelled = false;
    const started = Date.now();
    let lastReport = 0;
    let lastYield = started;
    const progressText = () => `正在尝试 XOR 密钥（长度 ${minLen}–${maxLen}）：已尝试 ${evaluated.toLocaleString()} / ${total.toLocaleString()}${top[0] ? ` · 当前最佳 ${top[0].keyDesc}（评分 ${top[0].breakdown.score.toFixed(1)}）` : ''}`;
    ctx.report({ text: progressText(), ratio: 0 });
    ctx.log(`开始 XOR 爆破：密文 ${data.length} 字节，密钥长度 ${minLen}–${maxLen} 字节，共 ${total.toLocaleString()} 个候选密钥，保留前 ${maxResults} 个`);
    outer: for (let len = minLen; len <= maxLen; len++) {
      const count = 256 ** len;
      for (let code = 0; code < count; code++) {
        if ((evaluated & 63) === 0) {
          if (ctx.isCancelled()) {
            cancelled = true;
            break outer;
          }
          const now = Date.now();
          if (now - lastReport >= 80) {
            lastReport = now;
            ctx.report({ text: progressText(), ratio: evaluated / total });
          }
          if (now - lastYield >= 12) {
            lastYield = now;
            await ctx.yieldToUI();
            if (ctx.isCancelled()) {
              cancelled = true;
              break outer;
            }
          }
        }
        evaluated++;
        const key = new Uint8Array(len);
        for (let j = len - 1, x = code; j >= 0; j--) {
          key[j] = x & 0xff;
          x = Math.floor(x / 256);
        }
        const plain = new Uint8Array(data.length);
        for (let i = 0; i < data.length; i++) plain[i] = data[i] ^ key[i % len];
        const breakdown = readabilityScore(plain);
        pushTop(top, { keyDesc: `密钥 0x${bytesToHex(key)}（${len} 字节）`, keyBytes: key, plain, breakdown }, maxResults);
      }
    }
    const stopped = cancelled ? '已中断' : '完成';
    ctx.report({ text: `XOR 爆破${stopped}：已尝试 ${evaluated.toLocaleString()} / ${total.toLocaleString()} 个密钥`, ratio: 1 });
    const table = buildCandidateTable(top);
    ctx.log(`XOR 爆破${stopped}：已尝试 ${evaluated.toLocaleString()} 个密钥，保留 ${top.length} 个候选（按可读性评分降序）`);
    top.slice(0, 5).forEach((c, i) => ctx.log(formatCandidateLine(i + 1, c)));
    if (top.length > 5) ctx.log(`… 其余 ${top.length - 5} 个候选见“候选榜单”输出`);
    const note = top[0]
      ? `XOR 爆破${stopped}：最佳 ${top[0].keyDesc}，评分 ${top[0].breakdown.score.toFixed(1)} ${cancelled ? '（已中断，仅显示已完成部分）' : ''}`
      : `XOR 爆破${stopped}：没有候选结果`;
    return {
      outputs: {
        best: top[0] ? bytesValue(top[0].plain) : undefined,
        bestKey: top[0]?.keyBytes ? bytesValue(top[0].keyBytes) : undefined,
        candidates: stringValue(table),
        results: arrayValue(top.map((c) => bytesValue(c.plain))),
      },
      notes: [note],
    };
  },
};

/* ------------------------------------------------------------------ */
/* 2. 凯撒 / ROT 爆破                                                   */
/* ------------------------------------------------------------------ */

type CaesarMode = 'latin' | 'printable' | 'byte';

export function caesarShift(data: Uint8Array, mode: CaesarMode, shift: number): Uint8Array {
  const out = new Uint8Array(data.length);
  for (let i = 0; i < data.length; i++) {
    const b = data[i];
    if (mode === 'latin') {
      if (b >= 0x41 && b <= 0x5a) out[i] = 0x41 + ((b - 0x41 + shift) % 26);
      else if (b >= 0x61 && b <= 0x7a) out[i] = 0x61 + ((b - 0x61 + shift) % 26);
      else out[i] = b;
    } else if (mode === 'printable') {
      out[i] = b >= 0x20 && b <= 0x7e ? 0x20 + ((b - 0x20 + shift) % 95) : b;
    } else {
      out[i] = (b + shift) & 0xff;
    }
  }
  return out;
}

export const caesarBruteNode: NodeDefinition = {
  type: 'caesar-brute',
  title: '凯撒 / ROT 爆破',
  category: 'crack',
  description: '一次性输出所有偏移的移位结果：支持经典 26 字母表、可打印 ASCII（95 偏移）与全字节（256 偏移），并高亮最可能的明文。',
  tags: ['凯撒', 'caesar', 'rot', 'rot13', '移位', '爆破', 'ctf'],
  icon: RotateCw,
  width: 340,
  inputs: [{ id: 'data', label: '密文字节', type: 'bytes' }],
  outputs: [
    { id: 'best', label: '最可能明文', type: 'bytes' },
    { id: 'bestShift', label: '最可能偏移', type: 'number' },
    { id: 'all', label: '全部偏移结果数组', type: 'array' },
    { id: 'table', label: '偏移结果表（文本）', type: 'string' },
  ],
  fields: [
    {
      key: 'mode',
      label: '移位字母表',
      kind: 'select',
      options: selectOptions([
        ['latin', '字母表 A–Z / a–z（26 种偏移，保留大小写与其他字符）'],
        ['printable', '可打印 ASCII 0x20–0x7E（95 种偏移，其余字节不变）'],
        ['byte', '全字节 0x00–0xFF（256 种偏移，模 256 加法）'],
      ]),
    },
  ],
  defaultParams: { mode: 'latin' },
  run(ctx: RunContext) {
    const data = getBytesInput(ctx.inputs, 'data');
    if (data.length === 0) throw new UserError('密文数据为空，无法进行凯撒爆破');
    const modeRaw = fieldString(ctx.params, 'mode', 'latin');
    const mode: CaesarMode = modeRaw === 'printable' ? 'printable' : modeRaw === 'byte' ? 'byte' : 'latin';
    const size = mode === 'latin' ? 26 : mode === 'printable' ? 95 : 256;
    const modeLabel = mode === 'latin' ? '字母表（26 偏移）' : mode === 'printable' ? '可打印 ASCII（95 偏移）' : '全字节（256 偏移）';
    ctx.log(`凯撒 / ROT 爆破开始：密文 ${data.length} 字节，模式：${modeLabel}，将输出全部 ${size} 个偏移结果`);
    const entries: { shift: number; plain: Uint8Array; bd: ReadabilityBreakdown }[] = [];
    for (let shift = 0; shift < size; shift++) {
      const plain = caesarShift(data, mode, shift);
      entries.push({ shift, plain, bd: readabilityScore(plain) });
    }
    let best = entries[0];
    for (const e of entries) if (e.bd.score > best.bd.score) best = e;
    const lines = entries.map((e, i) => {
      const shiftLabel = mode === 'latin' ? `偏移 ${String(e.shift).padStart(2, ' ')}（ROT${e.shift}）` : `偏移 ${String(e.shift).padStart(3, ' ')}`;
      const mark = e.shift === best.shift ? '★ 最可能' : '        ';
      return `#${String(i + 1).padStart(2, ' ')} ${shiftLabel} ${mark} | ${formatScoreColumns(e.bd)} | 明文 "${bytesToDisplayText(e.plain, 44)}"`;
    });
    const table = lines.join('\n');
    ctx.log(`最可能明文：偏移 ${best.shift}${mode === 'latin' ? `（ROT${best.shift}）` : ''}，${formatScoreColumns(best.bd)}，明文："${bytesToDisplayText(best.plain, 80)}"`);
    const ranked = [...entries].sort((a, b) => b.bd.score - a.bd.score || a.shift - b.shift);
    for (const e of ranked.slice(0, 3)) {
      ctx.log(`候选：偏移 ${e.shift} · 评分 ${e.bd.score.toFixed(1)} · 明文 "${bytesToDisplayText(e.plain, 48)}"`);
    }
    ctx.log(`已生成全部 ${entries.length} 个偏移结果；“偏移结果表”中 ★ 标记最可能的明文，全部结果也以数组形式输出`);
    const note = `凯撒 / ROT 爆破：最可能偏移 ${best.shift}（评分 ${best.bd.score.toFixed(1)}）`;
    return {
      outputs: {
        best: bytesValue(best.plain),
        bestShift: numberValue(BigInt(best.shift)),
        all: arrayValue(entries.map((e) => bytesValue(e.plain))),
        table: stringValue(table),
      },
      notes: [note],
    };
  },
};

/* ------------------------------------------------------------------ */
/* 3. 短密钥爆破（XOR / 仿射简单替换 / 低轮 TEA）                         */
/* ------------------------------------------------------------------ */

export const shortKeyBruteNode: NodeDefinition = {
  type: 'short-key-brute',
  title: '短密钥爆破',
  category: 'crack',
  description: '对重复密钥 XOR、仿射简单替换（y = a·x + b mod 256）或低轮 TEA（已知 16−n 字节前缀 + n 字节计数器密钥）进行穷举，带超时保护、实时进度、可中断与 Top-N 排序。',
  tags: ['爆破', 'brute force', 'short key', 'xor', '仿射', 'affine', 'tea', '低轮', 'ctf'],
  icon: Zap,
  width: 340,
  inputs: [{ id: 'data', label: '密文字节', type: 'bytes' }],
  outputs: [
    { id: 'best', label: '最佳明文', type: 'bytes' },
    { id: 'bestKey', label: '最佳密钥（字节）', type: 'bytes' },
    { id: 'bestKeyText', label: '最佳密钥说明', type: 'string' },
    { id: 'candidateKeys', label: '候选密钥数组（字节）', type: 'array' },
    { id: 'results', label: '候选明文数组（Top-N）', type: 'array' },
    { id: 'table', label: '候选榜单（文本）', type: 'string' },
    { id: 'stats', label: '统计与停止原因', type: 'string' },
  ],
  fields: [
    {
      key: 'cipher',
      label: '爆破目标',
      kind: 'select',
      options: selectOptions([
        ['xor', '重复密钥 XOR（1–N 字节）'],
        ['affine', '简单替换：仿射密码 y = (a·x + b) mod 256'],
        ['tea', '低轮 TEA-ECB（前缀 + 计数器穷举密钥）'],
      ]),
    },
    { key: 'xorMaxKeyLength', label: 'XOR 最大密钥长度', kind: 'number', min: 1, max: 3, connectable: true, showIf: (p) => fieldString(p, 'cipher', 'xor') === 'xor', hint: '枚举 1..N 字节全部密钥；3 字节共约 1680 万个密钥，请配合超时与中断使用。' },
    { key: 'teaRounds', label: 'TEA 轮数（低轮）', kind: 'number', min: 1, max: 64, connectable: true, showIf: (p) => fieldString(p, 'cipher') === 'tea', hint: '对每个候选密钥尝试 TEA 解密并按 PKCS#7 填充有效性筛选。' },
    { key: 'teaKeyPrefix', label: 'TEA 密钥前缀（Hex）', kind: 'text', mono: true, showIf: (p) => fieldString(p, 'cipher') === 'tea', hint: '前缀字节数 + 计数器字节数必须等于 16（128 位密钥）；例如 14 字节前缀 + 2 字节计数器。' },
    { key: 'teaCounterBytes', label: 'TEA 计数器字节数', kind: 'select', options: selectOptions([['1', '1 字节（256 个密钥）'], ['2', '2 字节（65,536 个密钥）'], ['3', '3 字节（16,777,216 个密钥）']]), showIf: (p) => fieldString(p, 'cipher') === 'tea' },
    { key: 'maxResults', label: '只保留前 N 个最优结果', kind: 'number', min: 1, max: 200, hint: '结果按可读性评分降序排列并截断，避免结果过多。' },
    { key: 'timeoutMs', label: '超时保护（毫秒）', kind: 'number', min: 100, max: 60000, hint: '达到时限后自动停止并保留已找到的最佳结果；运行过程中可随时点击顶部“中断”。' },
  ],
  defaultParams: {
    cipher: 'xor',
    xorMaxKeyLength: 2,
    teaRounds: 4,
    teaKeyPrefix: '0000000000000000000000000000',
    teaCounterBytes: '2',
    maxResults: 20,
    timeoutMs: 3000,
  },
  async run(ctx: RunContext) {
    const data = getBytesInput(ctx.inputs, 'data');
    if (data.length === 0) throw new UserError('密文数据为空，无法进行短密钥爆破');
    const cipher = fieldString(ctx.params, 'cipher', 'xor');
    const maxResults = Math.min(200, Math.max(1, requireInt(ctx.params, 'maxResults', '保留结果数')));
    const timeoutMs = requireInt(ctx.params, 'timeoutMs', '超时保护');
    if (timeoutMs < 100 || timeoutMs > 60000) throw new UserError(`超时保护时间必须在 100–60000 毫秒之间（当前 ${timeoutMs}）`);
    const started = Date.now();
    const top: CrackCandidate[] = [];
    let evaluated = 0;
    let total = 0;
    let stopReason: 'done' | 'timeout' | 'cancelled' = 'done';
    let targetLabel = '';
    const progressText = () =>
      `正在爆破：${targetLabel} · 已尝试 ${evaluated.toLocaleString()}${total ? ` / ${total.toLocaleString()}` : ''}${top[0] ? ` · 当前最佳评分 ${top[0].breakdown.score.toFixed(1)}（${top[0].keyDesc}）` : ''}`;
    let lastReport = 0;
    let lastYield = started;
    const shouldStop = async (): Promise<boolean> => {
      if (ctx.isCancelled()) {
        stopReason = 'cancelled';
        return true;
      }
      if (Date.now() - started > timeoutMs) {
        stopReason = 'timeout';
        return true;
      }
      const now = Date.now();
      if (now - lastReport >= 80) {
        lastReport = now;
        ctx.report({ text: progressText(), ratio: total > 0 ? Math.min(1, evaluated / total) : undefined });
      }
      if (now - lastYield >= 12) {
        lastYield = now;
        await ctx.yieldToUI();
        if (ctx.isCancelled()) {
          stopReason = 'cancelled';
          return true;
        }
      }
      return false;
    };

    if (cipher === 'xor') {
      const maxLen = requireInt(ctx.params, 'xorMaxKeyLength', 'XOR 最大密钥长度');
      if (maxLen < 1 || maxLen > 3) throw new UserError('XOR 最大密钥长度必须在 1–3 字节之间');
      for (let l = 1; l <= maxLen; l++) total += 256 ** l;
      targetLabel = `重复密钥 XOR（1–${maxLen} 字节，共 ${total.toLocaleString()} 个密钥）`;
      ctx.report({ text: progressText(), ratio: 0 });
      ctx.log(`开始短密钥爆破：${targetLabel}；密文 ${data.length} 字节，超时保护 ${timeoutMs} ms，保留前 ${maxResults} 个最优结果`);
      outer: for (let len = 1; len <= maxLen; len++) {
        const count = 256 ** len;
        for (let code = 0; code < count; code++) {
          if ((evaluated & 63) === 0 && (await shouldStop())) break outer;
          evaluated++;
          const key = new Uint8Array(len);
          for (let j = len - 1, x = code; j >= 0; j--) {
            key[j] = x & 0xff;
            x = Math.floor(x / 256);
          }
          const plain = new Uint8Array(data.length);
          for (let i = 0; i < data.length; i++) plain[i] = data[i] ^ key[i % len];
          pushTop(top, { keyDesc: `XOR 密钥 0x${bytesToHex(key)}（${len} 字节）`, keyBytes: key, plain, breakdown: readabilityScore(plain) }, maxResults);
        }
      }
    } else if (cipher === 'affine') {
      total = 128 * 256;
      targetLabel = '仿射简单替换 y = (a·x + b) mod 256（a 为奇数，共 32,768 个密钥）';
      ctx.report({ text: progressText(), ratio: 0 });
      ctx.log(`开始短密钥爆破：${targetLabel}；密文 ${data.length} 字节，超时保护 ${timeoutMs} ms，保留前 ${maxResults} 个最优结果`);
      const invTable = new Uint8Array(256);
      for (let a = 1; a < 256; a += 2) {
        for (let x = 1; x < 256; x += 2) {
          if (((a * x) & 0xff) === 1) {
            invTable[a] = x;
            break;
          }
        }
      }
      outer2: for (let a = 1; a < 256; a += 2) {
        const aInv = invTable[a];
        for (let b = 0; b < 256; b++) {
          if ((evaluated & 63) === 0 && (await shouldStop())) break outer2;
          evaluated++;
          const plain = new Uint8Array(data.length);
          for (let i = 0; i < data.length; i++) plain[i] = (aInv * ((data[i] - b) & 0xff)) & 0xff;
          pushTop(top, { keyBytes: Uint8Array.from([a, b]), keyDesc: `仿射密钥 a=${a}, b=${b}（a⁻¹=${aInv}）`, plain, breakdown: readabilityScore(plain) }, maxResults);
        }
      }
    } else if (cipher === 'tea') {
      const rounds = requireInt(ctx.params, 'teaRounds', 'TEA 轮数');
      if (rounds < 1 || rounds > 64) throw new UserError('低轮 TEA 爆破的轮数范围为 1–64');
      const counterBytesRaw = Number(fieldString(ctx.params, 'teaCounterBytes', '2'));
      const counterBytes = [1, 2, 3].includes(counterBytesRaw) ? counterBytesRaw : 2;
      let prefix: Uint8Array;
      try {
        prefix = hexToBytes(fieldString(ctx.params, 'teaKeyPrefix', ''), { padOdd: false });
      } catch (e) {
        throw new UserError(`TEA 密钥前缀不是合法的 Hex：${e instanceof Error ? e.message : String(e)}`);
      }
      if (prefix.length + counterBytes !== 16) {
        throw new UserError(`TEA 密钥前缀长度（${prefix.length} 字节）与计数器字节数（${counterBytes}）之和必须等于 16 字节（128 位密钥），当前为 ${prefix.length + counterBytes} 字节`);
      }
      if (data.length === 0 || data.length % 8 !== 0) {
        throw new UserError(`低轮 TEA 爆破需要 PKCS#7 填充后的密文，长度必须为 8 字节的正整数倍（当前 ${data.length} 字节）`);
      }
      total = 256 ** counterBytes;
      const delta = 0x9e3779b9;
      targetLabel = `低轮 TEA-ECB（${rounds} 轮，计数器 ${counterBytes} 字节，共 ${total.toLocaleString()} 个密钥）`;
      ctx.report({ text: progressText(), ratio: 0 });
      ctx.log(`开始短密钥爆破：${targetLabel}；固定前缀 ${bytesToHex(prefix)}，密文 ${data.length} 字节，超时保护 ${timeoutMs} ms`);
      outer3: for (let code = 0; code < total; code++) {
        if ((evaluated & 63) === 0 && (await shouldStop())) break outer3;
        evaluated++;
        const key = new Uint8Array(16);
        key.set(prefix, 0);
        for (let j = counterBytes - 1, x = code; j >= 0; j--) {
          key[prefix.length + j] = x & 0xff;
          x = Math.floor(x / 256);
        }
        const dec = new Uint8Array(data.length);
        for (let off = 0; off < data.length; off += 8) {
          const v0 = ((data[off] << 24) | (data[off + 1] << 16) | (data[off + 2] << 8) | data[off + 3]) >>> 0;
          const v1 = ((data[off + 4] << 24) | (data[off + 5] << 16) | (data[off + 6] << 8) | data[off + 7]) >>> 0;
          const [d0, d1] = teaBlock(v0, v1, key, rounds, delta, false);
          dec[off] = (d0 >>> 24) & 0xff;
          dec[off + 1] = (d0 >>> 16) & 0xff;
          dec[off + 2] = (d0 >>> 8) & 0xff;
          dec[off + 3] = d0 & 0xff;
          dec[off + 4] = (d1 >>> 24) & 0xff;
          dec[off + 5] = (d1 >>> 16) & 0xff;
          dec[off + 6] = (d1 >>> 8) & 0xff;
          dec[off + 7] = d1 & 0xff;
        }
        const padLen = dec[dec.length - 1];
        if (padLen < 1 || padLen > 8) continue;
        let validPad = true;
        for (let i = dec.length - padLen; i < dec.length; i++) {
          if (dec[i] !== padLen) {
            validPad = false;
            break;
          }
        }
        if (!validPad) continue;
        const plain = dec.slice(0, dec.length - padLen);
        const counterHex = bytesToHex(key.subarray(prefix.length), true, '');
        const desc = `TEA ${rounds} 轮 · 计数器 0x${counterHex} · 密钥 ${bytesToHex(key)}`;
        const breakdown = readabilityScore(plain);
        pushTop(top, { keyDesc: desc, keyBytes: key, plain, breakdown }, maxResults);
        if (top.length > 0 && breakdown.score >= top[0].breakdown.score) {
          ctx.log(`发现更优候选：${desc}，${formatScoreColumns(breakdown)}，明文 "${bytesToDisplayText(plain, 48)}"`);
        }
      }
    } else {
      throw new UserError(`未知的爆破目标：${cipher}`);
    }

    const finalReason = stopReason as string;
    const stopText = finalReason === 'timeout' ? '达到超时保护时限' : finalReason === 'cancelled' ? '被用户中断' : '完成';
    const stats = `${targetLabel}：已尝试 ${evaluated.toLocaleString()}${total ? ` / ${total.toLocaleString()}` : ''} 个密钥；停止原因：${stopText}；保留前 ${top.length} 个最优结果（按可读性评分降序）`;
    ctx.report({ text: `爆破${stopText}：已尝试 ${evaluated.toLocaleString()} 个密钥，保留 ${top.length} 个候选`, ratio: total ? Math.min(1, evaluated / total) : undefined });
    ctx.log(stats);
    const table = buildCandidateTable(top);
    top.slice(0, 5).forEach((c, i) => ctx.log(formatCandidateLine(i + 1, c)));
    if (top.length > 5) ctx.log(`… 其余 ${top.length - 5} 个候选见“候选榜单”输出（共保留 ${top.length} 个）`);
    const note = top[0] ? `短密钥爆破（${stopText}）：最佳 ${top[0].keyDesc}，评分 ${top[0].breakdown.score.toFixed(1)}` : `短密钥爆破（${stopText}）：没有找到有效候选`;
    return {
      outputs: {
        best: top[0] ? bytesValue(top[0].plain) : undefined,
        bestKey: top[0]?.keyBytes ? bytesValue(top[0].keyBytes) : undefined,
        bestKeyText: stringValue(top[0]?.keyDesc ?? '无有效候选'),
        candidateKeys: arrayValue(top.filter((c) => c.keyBytes).map((c) => bytesValue(c.keyBytes!))),
        results: arrayValue(top.map((c) => bytesValue(c.plain))),
        table: stringValue(table),
        stats: stringValue(stats),
      },
      notes: [note],
    };
  },
};

/* ------------------------------------------------------------------ */
/* 4. 已知明文辅助                                                      */
/* ------------------------------------------------------------------ */

export const knownPlaintextNode: NodeDefinition = {
  type: 'known-plaintext',
  title: '已知明文辅助',
  category: 'crack',
  description: '根据密文与已知明文片段尝试不同对齐位置，推导可能的重复 XOR / 加法密钥，标记匹配成功的偏移并输出候选密钥与解密预览。',
  tags: ['已知明文', 'known plaintext', 'kp', '对齐', '偏移', 'xor', 'ctf'],
  icon: Search,
  width: 340,
  inputs: [
    { id: 'cipher', label: '密文', type: 'bytes' },
    { id: 'known', label: '已知明文片段', type: 'bytes' },
  ],
  outputs: [
    { id: 'bestKey', label: '最佳候选密钥', type: 'bytes' },
    { id: 'bestPlain', label: '最佳解密预览', type: 'bytes' },
    { id: 'bestOffset', label: '最佳匹配偏移', type: 'number' },
    { id: 'matchCount', label: '一致匹配数', type: 'number' },
    { id: 'table', label: '候选表（文本）', type: 'string' },
  ],
  fields: [
    {
      key: 'mode',
      label: '密钥推导方式',
      kind: 'select',
      options: selectOptions([
        ['xor', '重复密钥 XOR：K = C ⊕ P'],
        ['add', '重复密钥模 256 加法：K = (C − P) mod 256'],
      ]),
    },
    { key: 'maxKeyLength', label: '尝试的最大密钥长度', kind: 'number', min: 1, max: 16, hint: '对 1..最大长度 的每个密钥长度与每个对齐偏移求出一致密钥；已知片段至少覆盖完整的密钥周期时得到完整密钥。' },
    { key: 'maxResults', label: '最多显示的候选数', kind: 'number', min: 1, max: 50 },
  ],
  defaultParams: { mode: 'xor', maxKeyLength: 4, maxResults: 12 },
  run(ctx: RunContext) {
    const cipher = getBytesInput(ctx.inputs, 'cipher', '密文');
    const known = getBytesInput(ctx.inputs, 'known', '已知明文片段');
    if (cipher.length === 0) throw new UserError('密文不能为空');
    if (known.length === 0) throw new UserError('已知明文片段不能为空');
    if (known.length > cipher.length) throw new UserError(`已知明文片段长度（${known.length} 字节）不能超过密文长度（${cipher.length} 字节）`);
    const mode = fieldString(ctx.params, 'mode', 'xor') === 'add' ? 'add' : 'xor';
    const maxKeyLength = Math.min(16, Math.max(1, requireInt(ctx.params, 'maxKeyLength', '最大密钥长度')));
    const maxResults = Math.min(50, Math.max(1, requireInt(ctx.params, 'maxResults', '最多显示候选数')));
    const offsetCount = cipher.length - known.length + 1;
    ctx.log(`已知明文辅助开始：密文 ${cipher.length} 字节，已知片段 ${known.length} 字节，可对齐偏移 0..${offsetCount - 1}（共 ${offsetCount} 个），密钥长度 1..${maxKeyLength}，模式：${mode === 'xor' ? 'XOR' : '加法'}`);

    interface KpCand {
      key: Uint8Array;
      keyLen: number;
      complete: boolean;
      missing: number;
      offsets: number[];
      plain: Uint8Array;
      breakdown: ReadabilityBreakdown;
    }
    const found = new Map<string, KpCand>();
    let consistentCount = 0;
    let bestRestarts = 0;
    for (let len = 1; len <= maxKeyLength; len++) {
      for (let off = 0; off < offsetCount; off++) {
        const key = new Uint8Array(len);
        const set = new Uint8Array(len);
        let consistent = true;
        for (let i = 0; i < known.length; i++) {
          const pos = off + i;
          const c = cipher[pos];
          const p = known[i];
          const k = mode === 'xor' ? c ^ p : (c - p) & 0xff;
          // 以绝对密文位置取模，保证推导出的密钥相位与从偏移 0 开始解密时一致
          const idx = pos % len;
          if (set[idx] && key[idx] !== k) {
            consistent = false;
            break;
          }
          key[idx] = k;
          set[idx] = 1;
        }
        if (!consistent) continue;
        consistentCount++;
        const missing = set.reduce((s, v) => s + (v ? 0 : 1), 0);
        const keyHex = bytesToHex(key);
        const existing = found.get(keyHex);
        if (existing) {
          if (!existing.offsets.includes(off)) existing.offsets.push(off);
          continue;
        }
        const plain = new Uint8Array(cipher.length);
        for (let i = 0; i < cipher.length; i++) {
          plain[i] = mode === 'xor' ? cipher[i] ^ key[i % len] : (cipher[i] - key[i % len]) & 0xff;
        }
        found.set(keyHex, {
          key,
          keyLen: len,
          complete: missing === 0,
          missing,
          offsets: [off],
          plain,
          breakdown: readabilityScore(plain),
        });
      }
    }
    const candidates = Array.from(found.values()).sort(
      (a, b) =>
        Number(b.complete) - Number(a.complete) ||
        b.breakdown.score - a.breakdown.score ||
        a.missing - b.missing ||
        a.keyLen - b.keyLen ||
        a.offsets[0] - b.offsets[0],
    );
    const top = candidates.slice(0, maxResults);
    bestRestarts = candidates.length - top.length;
    const lines = top.map((c, i) => {
      const offs = c.offsets.slice(0, 6).map((o) => `偏移 ${o}（匹配 ${known.length} 字节）`).join('、') + (c.offsets.length > 6 ? ` 等 ${c.offsets.length} 处` : '');
      const completeness = c.complete ? '完整密钥' : `不完整（缺 ${c.missing} 字节，按 0x00 预览）`;
      return `#${i + 1} 对齐：${offs} ✓ | 长度 L=${c.keyLen} · ${completeness} | 密钥 0x${bytesToHex(c.key)} | ${formatScoreColumns(c.breakdown)} | 预览 "${bytesToDisplayText(c.plain, 40)}"`;
    });
    const table =
      lines.join('\n') +
      (bestRestarts > 0 ? `\n… 其余 ${bestRestarts} 个候选已省略（仅显示前 ${maxResults} 个）` : '');
    ctx.log(`共尝试 ${offsetCount * maxKeyLength} 个（密钥长度, 对齐偏移）组合，其中 ${consistentCount} 个与已知明文一致，去重后得到 ${candidates.length} 个候选密钥；显示前 ${top.length} 个`);
    for (const line of lines.slice(0, 5)) ctx.log(line);
    if (lines.length > 5) ctx.log(`… 其余 ${lines.length - 5} 行见“候选表”输出`);
    if (candidates.length === 0) ctx.log('没有找到与已知明文一致的密钥（可尝试增大最大密钥长度或检查对齐方式）');
    const best = top[0];
    const note = best
      ? `已知明文辅助：最佳密钥 0x${bytesToHex(best.key)}（L=${best.keyLen}，${best.complete ? '完整' : '不完整'}），匹配偏移 ${best.offsets.join(', ')}，评分 ${best.breakdown.score.toFixed(1)}`
      : '已知明文辅助：未找到一致的候选密钥';
    return {
      outputs: {
        bestKey: best ? bytesValue(best.key) : undefined,
        bestPlain: best ? bytesValue(best.plain) : undefined,
        bestOffset: numberValue(BigInt(best ? best.offsets[0] : -1)),
        matchCount: numberValue(BigInt(consistentCount)),
        table: stringValue(table),
      },
      notes: [note],
    };
  },
};

/* ------------------------------------------------------------------ */
/* 5. 频率分析与候选筛选                                                 */
/* ------------------------------------------------------------------ */

export const candidateScorerNode: NodeDefinition = {
  type: 'candidate-scorer',
  title: '候选评分筛选',
  category: 'crack',
  description: '对候选结果计算可读性评分（可打印字符比例、熵自然度、常见单词特征），同时给出熵值、卡方值与可打印比例，支持自定义权重、最低分过滤与重新排序。',
  tags: ['候选', '评分', '筛选', '可读性', '频率', '卡方', '熵', 'filter', 'score'],
  icon: ChartColumn,
  width: 330,
  inputs: [{ id: 'candidates', label: '候选数组 / 数据', type: 'any', description: '通常连接爆破节点的“候选明文数组”；也可以连接单个字节数组或字符串' }],
  outputs: [
    { id: 'filtered', label: '筛选并排序后的数组', type: 'array' },
    { id: 'best', label: '最佳候选', type: 'bytes' },
    { id: 'table', label: '评分明细表（文本）', type: 'string' },
    { id: 'count', label: '保留候选数', type: 'number' },
  ],
  fields: [
    { key: 'printableWeight', label: '可打印字符比例权重', kind: 'number', min: 0, max: 10, step: 0.05 },
    { key: 'entropyWeight', label: '熵自然度权重', kind: 'number', min: 0, max: 10, step: 0.05, hint: '熵越接近自然语言常见的 4.2 bit/字节 得分越高。' },
    { key: 'wordWeight', label: '常见单词 / flag 特征权重', kind: 'number', min: 0, max: 10, step: 0.05 },
    { key: 'minScore', label: '最低评分阈值（0–100）', kind: 'number', min: 0, max: 100, step: 1, hint: '低于该评分的候选会被过滤。' },
    { key: 'maxResults', label: '最多保留候选数', kind: 'number', min: 1, max: 200 },
  ],
  defaultParams: { printableWeight: 0.45, entropyWeight: 0.2, wordWeight: 0.35, minScore: 0, maxResults: 20 },
  run(ctx: RunContext) {
    const input = ctx.inputs.candidates;
    if (!input) throw new UserError('缺少候选输入');
    const items: PortValue[] = input.kind === 'array' ? input.items : [input];
    const weights = {
      printable: fieldNumber(ctx.params, 'printableWeight', 0.45),
      entropy: fieldNumber(ctx.params, 'entropyWeight', 0.2),
      words: fieldNumber(ctx.params, 'wordWeight', 0.35),
    };
    const minScore = fieldNumber(ctx.params, 'minScore', 0);
    const maxResults = Math.min(200, Math.max(1, Math.round(fieldNumber(ctx.params, 'maxResults', 20))));
    ctx.log(`候选筛选开始：输入 ${items.length} 项，权重（可打印=${weights.printable}，熵=${weights.entropy}，单词=${weights.words}），最低分 ${minScore}，最多保留 ${maxResults} 项`);
    const scored = items.map((item) => {
      const bytes = valueToBytes(item);
      const bd = readabilityScore(bytes, weights);
      return { item, bytes, bd };
    });
    const passed = scored.filter((s) => s.bd.score >= minScore).sort((a, b) => b.bd.score - a.bd.score || b.bd.printableRatio - a.bd.printableRatio);
    const kept = passed.slice(0, maxResults);
    const lines = kept.map(
      (s, i) =>
        `#${i + 1} 评分 ${s.bd.score.toFixed(1)} | 可打印 ${(s.bd.printableRatio * 100).toFixed(0)}% | 熵 ${s.bd.entropy.toFixed(3)} | 卡方 ${s.bd.chiSquare.toFixed(1)} | 单词特征 ${s.bd.wordScore.toFixed(2)}${s.bd.wordHits.length ? `（${s.bd.wordHits.join(', ')}）` : ''} | "${bytesToDisplayText(s.bytes, 44)}"`,
    );
    const table = `${lines.join('\n')}${passed.length > kept.length ? `\n… 通过阈值的 ${passed.length} 项中仅保留前 ${kept.length} 项` : ''}` || '(没有通过阈值的候选)';
    ctx.log(`筛选结果：${items.length} 项 → 通过阈值 ${passed.length} 项 → 保留前 ${kept.length} 项（按评分降序）`);
    for (const line of lines.slice(0, 5)) ctx.log(line);
    if (lines.length > 5) ctx.log(`… 其余 ${lines.length - 5} 行见“评分明细表”输出`);
    const note = kept[0]
      ? `最佳候选评分 ${kept[0].bd.score.toFixed(1)}：${bytesToDisplayText(kept[0].bytes, 48)}`
      : '没有候选通过最低评分阈值';
    return {
      outputs: {
        filtered: arrayValue(kept.map((s) => s.item)),
        best: kept[0] ? bytesValue(kept[0].bytes) : undefined,
        table: stringValue(table),
        count: numberValue(BigInt(kept.length)),
      },
      notes: [note],
    };
  },
};

/* ------------------------------------------------------------------ */
/* 6. 重复块 / ECB 检测                                                 */
/* ------------------------------------------------------------------ */

export const repeatBlockNode: NodeDefinition = {
  type: 'repeat-block',
  title: '重复块 / ECB 检测',
  category: 'crack',
  description: '按 4 / 8 / 16 字节分组检测重复块（ECB 模式泄露的典型特征），列出重复组及其偏移，并在节点内用同色高亮可视化。',
  tags: ['ecb', '重复块', 'repeated block', '分组', '检测', '模式识别', 'ctf'],
  icon: Layers,
  width: 470,
  inputs: [{ id: 'data', label: '数据', type: 'bytes' }],
  outputs: [
    { id: 'repeatedBlocks', label: '重复的额外块数', type: 'number' },
    { id: 'repeatedBytes', label: '重复块涉及字节数', type: 'number' },
    { id: 'uniqueBlocks', label: '不同分组数', type: 'number' },
    { id: 'totalBlocks', label: '完整分组总数', type: 'number' },
    { id: 'report', label: '检测报告（文本）', type: 'string' },
  ],
  fields: [
    {
      key: 'blockSize',
      label: '分组大小（字节）',
      kind: 'select',
      options: selectOptions([
        ['16', '16 字节（AES 分组）'],
        ['8', '8 字节（DES / TEA / 64 位分组）'],
        ['4', '4 字节（32 位分组）'],
      ]),
    },
  ],
  defaultParams: { blockSize: '16' },
  run(ctx: RunContext) {
    const data = getBytesInput(ctx.inputs, 'data');
    const blockSize = [4, 8, 16].includes(Number(fieldString(ctx.params, 'blockSize', '16'))) ? Number(fieldString(ctx.params, 'blockSize', '16')) : 16;
    const totalBlocks = Math.floor(data.length / blockSize);
    const remainder = data.length - totalBlocks * blockSize;
    ctx.log(`重复块 / ECB 检测：数据 ${data.length} 字节，分组大小 ${blockSize} 字节，完整分组 ${totalBlocks} 个${remainder ? `，末尾不足一组的剩余 ${remainder} 字节不参与检测` : ''}`);
    if (totalBlocks === 0) {
      const report = `数据长度不足一个分组（分组大小 ${blockSize} 字节，当前 ${data.length} 字节），无法检测重复块`;
      ctx.log(report);
      return { outputs: { repeatedBlocks: numberValue(0n), repeatedBytes: numberValue(0n), uniqueBlocks: numberValue(0n), totalBlocks: numberValue(0n), report: stringValue(report) }, notes: [report] };
    }
    const groups = new Map<string, number[]>();
    for (let b = 0; b < totalBlocks; b++) {
      const hex = bytesToHex(data.subarray(b * blockSize, (b + 1) * blockSize));
      const arr = groups.get(hex);
      if (arr) arr.push(b);
      else groups.set(hex, [b]);
    }
    const repeated = Array.from(groups.entries())
      .filter(([, idxs]) => idxs.length > 1)
      .sort((a, b) => a[1][0] - b[1][0]);
    const repeatedBlocks = repeated.reduce((s, [, idxs]) => s + (idxs.length - 1), 0);
    const repeatedBytes = repeated.reduce((s, [, idxs]) => s + idxs.length * blockSize, 0);
    const uniqueBlocks = groups.size;
    const lines: string[] = [];
    lines.push(
      `块大小 ${blockSize} 字节：完整分组 ${totalBlocks} 个，不同分组 ${uniqueBlocks} 种，重复出现的额外块 ${repeatedBlocks} 个，涉及重复字节 ${repeatedBytes} 字节${remainder ? `（另有末尾 ${remainder} 字节未分组）` : ''}`,
    );
    if (repeated.length === 0) {
      lines.push(`未发现重复分组（共 ${uniqueBlocks} 种不同分组）——未观察到 ECB 模式重复特征，但不能据此断定未使用 ECB`);
    } else {
      lines.push(`发现 ${repeated.length} 组重复块（提示可能存在 ECB 模式或数据重复）：`);
      repeated.forEach(([hex, idxs], i) => {
        const positions = idxs.map((b) => `#${b}（偏移 0x${(b * blockSize).toString(16).toUpperCase().padStart(4, '0')}）`).join('、');
        lines.push(`重复组 ${i + 1} ×${idxs.length}：${bytesToHex(hexToBytes(hex), true, ' ')} → 分组 ${positions}`);
      });
    }
    const report = lines.join('\n');
    for (const line of lines) ctx.log(line);
    const note = repeated.length === 0
      ? `重复块检测：未发现重复分组（块大小 ${blockSize} 字节，共 ${totalBlocks} 个完整分组）`
      : `重复块检测：发现 ${repeated.length} 组重复块，重复的额外块 ${repeatedBlocks} 个，涉及 ${repeatedBytes} 字节`;
    return {
      outputs: {
        repeatedBlocks: numberValue(BigInt(repeatedBlocks)),
        repeatedBytes: numberValue(BigInt(repeatedBytes)),
        uniqueBlocks: numberValue(BigInt(uniqueBlocks)),
        totalBlocks: numberValue(BigInt(totalBlocks)),
        report: stringValue(report),
      },
      notes: [note],
    };
  },
};

/* ------------------------------------------------------------------ */
/* 7. 差分分析辅助（多组）                                               */
/* ------------------------------------------------------------------ */

function multiDiffInputs(params: Params): PortDef[] {
  const raw = Number(fieldString(params, 'groupCount', '2'));
  const count = Math.min(32, Math.max(2, Number.isFinite(raw) ? Math.trunc(raw) : 2));
  return Array.from({ length: count }, (_, i) => ({
    id: `g${i + 1}`,
    label: `数据组 ${i + 1}`,
    type: 'any' as const,
    optional: true,
    description: '任意可转为字节的数据；至少连接两组',
  }));
}

export const multiDiffNode: NodeDefinition = {
  type: 'multi-diff',
  title: '多组差分分析',
  category: 'crack',
  description: '同时对比 2–6 组数据，逐字节高亮不同的位置与位差异，输出差异字节数、差异位数、首个差异偏移与差异掩码。',
  tags: ['差分', '多组', 'diff', '对比', '差异', '位差异', 'ctf'],
  icon: GitCompare,
  width: 530,
  inputs: multiDiffInputs,
  outputs: [
    { id: 'diffBytes', label: '差异位置数', type: 'number' },
    { id: 'diffBits', label: '差异位数', type: 'number' },
    { id: 'firstDiff', label: '首个差异偏移', type: 'number' },
    { id: 'mask', label: '差异掩码（XOR）', type: 'bytes' },
    { id: 'report', label: '差异报告（文本）', type: 'string' },
  ],
  fields: [
    {
      key: 'groupCount',
      label: '对比数据组数（2–32）',
      kind: 'number',
      min: 2,
      max: 32,
      step: 1,
      hint: '仅连接了其中部分组时，至少需要有效连接 2 组；未连接的可选组会被忽略。',
    },
  ],
  defaultParams: { groupCount: '2' },
  run(ctx: RunContext) {
    const ports = multiDiffInputs(ctx.params);
    const groups: { label: string; bytes: Uint8Array }[] = [];
    for (const p of ports) {
      const v = ctx.inputs[p.id];
      if (v !== undefined) {
        if (v.kind === 'array') {
          throw new UserError(`${p.label}是数组，多组差分不支持直接对比数组缩略文本，请先取单个元素或用「类型转换」拼接为字节`);
        }
        groups.push({ label: p.label, bytes: valueToBytes(v) });
      }
    }
    if (groups.length < 2) {
      throw new UserError(`至少需要连接两组有效数据才能进行多组差分对比（当前有效 ${groups.length} 组）`);
    }
    const maxLen = Math.max(...groups.map((g) => g.bytes.length));
    const mask = new Uint8Array(maxLen);
    let diffBytes = 0;
    let diffBits = 0;
    let firstDiff = -1;
    for (let i = 0; i < maxLen; i++) {
      const present = groups.filter((g) => i < g.bytes.length);
      const firstByte = present[0].bytes[i];
      let diffMaskByte = 0;
      for (const g of present) diffMaskByte |= g.bytes[i] ^ firstByte;
      mask[i] = diffMaskByte;
      const differs = present.length < groups.length || diffMaskByte !== 0;
      if (differs) {
        diffBytes++;
        if (firstDiff === -1) firstDiff = i;
      }
      let t = diffMaskByte;
      while (t) {
        t &= t - 1;
        diffBits++;
      }
    }
    const lines: string[] = [];
    lines.push(`共对比 ${groups.length} 组数据：${groups.map((g) => `${g.label} ${g.bytes.length} 字节`).join('、')}`);
    if (diffBytes === 0) {
      lines.push(`所有数据组完全一致（共 ${maxLen} 个字节位置，逐位相同）`);
    } else {
      lines.push(`差异位置 ${diffBytes} 个，差异位 ${diffBits} 位${firstDiff >= 0 ? `，首个差异位于字节偏移 ${firstDiff}（0x${firstDiff.toString(16).toUpperCase()}）` : ''}`);
      if (groups.some((g) => g.bytes.length !== maxLen)) lines.push('各数据组长度不一致，缺少数据的位置按差异计（不计入位差异）');
      const firstParts = groups.map((g) => `${g.label}=${firstDiff < g.bytes.length ? `0x${g.bytes[firstDiff].toString(16).padStart(2, '0').toUpperCase()}` : '无数据'}`);
      if (firstDiff >= 0) lines.push(`首个差异位置各组的取值：${firstParts.join('，')}`);
    }
    const report = lines.join('\n');
    for (const line of lines) ctx.log(line);
    const note = diffBytes === 0
      ? `多组差分：${groups.length} 组数据完全一致（${maxLen} 字节）`
      : `多组差分：${groups.length} 组数据中有 ${diffBytes} 个字节位置不同，共 ${diffBits} 位不同，首个差异在偏移 ${firstDiff}`;
    return {
      outputs: {
        diffBytes: numberValue(BigInt(diffBytes)),
        diffBits: numberValue(BigInt(diffBits)),
        firstDiff: numberValue(BigInt(firstDiff)),
        mask: bytesValue(mask, { highlightMask: mask.slice(), note: '多组差异掩码：为 1 的位表示各组在该位存在不同（相对首组异或）' }),
        report: stringValue(report),
      },
      notes: [note],
    };
  },
};

export const crackNodes: NodeDefinition[] = [
  xorBruteNode,
  caesarBruteNode,
  shortKeyBruteNode,
  knownPlaintextNode,
  candidateScorerNode,
  repeatBlockNode,
  multiDiffNode,
];

export { booleanValue, formatValueShort, parseBigIntFlexible };

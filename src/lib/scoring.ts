/** 统一的“可读性评分”与统计工具（爆破、候选筛选、频率分析共用） */

export interface ReadabilityWeights {
  /** 可打印字符比例权重 */
  printable: number;
  /** 熵值自然度权重 */
  entropy: number;
  /** 常见单词 / 明文特征权重 */
  words: number;
}

export const DEFAULT_READABILITY_WEIGHTS: ReadabilityWeights = {
  printable: 0.45,
  entropy: 0.2,
  words: 0.35,
};

export interface ReadabilityBreakdown {
  /** 0–100 的可读性综合评分 */
  score: number;
  printableRatio: number;
  entropy: number;
  chiSquare: number;
  wordScore: number;
  wordHits: string[];
  printableScore: number;
  entropyScore: number;
  preview: string;
}

const WORD_RE =
  /\b(the|and|that|this|with|from|have|you|for|are|not|was|his|her|they|will|would|there|their|what|about|which|when|make|like|time|just|know|take|into|your|good|some|could|them|other|than|then|look|only|come|over|think|also|back|after|use|work|first|well|secret|password|message|hello|world|attack|dawn|key|ctf|flag|bitforge|crypto|test|plaintext|cipher|the|is|to|of|in|it|on|as|at|by|or|an|we|do|if|me|my|up|so|no|go|be|he|us)\b/gi;
const FLAG_RE = /(?:flag|ctf|key)\{[^}]{1,64}\}/i;

export function shannonEntropy(data: Uint8Array): number {
  if (data.length === 0) return 0;
  const counts = new Uint32Array(256);
  for (let i = 0; i < data.length; i++) counts[data[i]]++;
  let h = 0;
  for (let i = 0; i < 256; i++) {
    if (counts[i] === 0) continue;
    const p = counts[i] / data.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/** 与均匀分布（256 个字节值等概率）比较的卡方统计量，df = 255 */
export function chiSquareUniform(data: Uint8Array): number {
  const n = data.length;
  if (n === 0) return 0;
  const counts = new Uint32Array(256);
  for (let i = 0; i < n; i++) counts[data[i]]++;
  const expected = n / 256;
  let chi = 0;
  for (let i = 0; i < 256; i++) {
    const d = counts[i] - expected;
    chi += (d * d) / expected;
  }
  return chi;
}

/** 可打印字符：0x20–0x7E 以及制表符 / 换行 / 回车 */
export function printableRatio(data: Uint8Array): number {
  if (data.length === 0) return 0;
  let ok = 0;
  for (let i = 0; i < data.length; i++) {
    const b = data[i];
    if ((b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d) ok++;
  }
  return ok / data.length;
}

export function bytesToDisplayText(data: Uint8Array, max = 80): string {
  const limit = Math.min(data.length, max);
  let out = '';
  for (let i = 0; i < limit; i++) {
    const b = data[i];
    if (b >= 0x20 && b <= 0x7e) out += String.fromCharCode(b);
    else if (b === 0x0a) out += '↵';
    else if (b === 0x0d) continue;
    else if (b === 0x09) out += ' ';
    else out += '·';
  }
  if (data.length > limit) out += '…';
  return out;
}

/** 常见单词 / flag 特征打分（0..1） */
export function wordFeatureScore(data: Uint8Array): { score: number; hits: string[] } {
  if (data.length === 0) return { score: 0, hits: [] };
  const limit = Math.min(data.length, 4096);
  let text = '';
  for (let i = 0; i < limit; i++) {
    const b = data[i];
    // 不可打印字节替换为“·”而不是空格，避免伪造的词边界与空格比例
    text += (b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d ? String.fromCharCode(b) : '·';
  }
  const hits: string[] = [];
  let score = 0;
  const flagMatch = text.match(FLAG_RE);
  if (flagMatch) {
    hits.push(flagMatch[0].slice(0, 24));
    score += 0.45;
  }
  const words = new Set<string>();
  for (const m of text.matchAll(WORD_RE)) {
    const w = m[1].toLowerCase();
    if (w.length >= 3 || ['is', 'to', 'of', 'in', 'it', 'on', 'be', 'he', 'we'].includes(w)) words.add(w);
    if (words.size >= 6) break;
  }
  const newWords = Array.from(words).filter((w) => !hits.some((h) => h.toLowerCase().includes(w)));
  for (const w of newWords.slice(0, 3)) hits.push(w);
  score += Math.min(3, newWords.length) * 0.15;
  let spaces = 0;
  let letters = 0;
  let upper = 0;
  let lower = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 32 || c === 9 || c === 10 || c === 13) spaces++;
    if (c >= 65 && c <= 90) {
      letters++;
      upper++;
    } else if (c >= 97 && c <= 122) {
      letters++;
      lower++;
    }
  }
  const spaceRatio = spaces / text.length;
  const letterRatio = letters / text.length;
  if (spaceRatio >= 0.06 && spaceRatio <= 0.35) score += 0.15;
  if (letterRatio >= 0.55) score += 0.1;
  // 异常的混合大小写（如隔位大小写交替）通常是错误密钥导致的伪明文，予以惩罚
  const upperRatio = letters > 0 ? upper / letters : 0;
  if (letters >= 8 && upperRatio > 0.3 && upperRatio < 0.9) score -= 0.2;
  return { score: Math.max(0, Math.min(1, score)), hits };
}

/**
 * 统一可读性评分：
 *   score = 100 × (wp·可打印比例 + we·熵自然度 + ww·常见单词特征) / (wp + we + ww)
 * 其中“熵自然度”以自然语言常见熵值 4.2 bit/字节 为中心，越接近越高。
 */
export function readabilityScore(data: Uint8Array, weights?: Partial<ReadabilityWeights>): ReadabilityBreakdown {
  const w: ReadabilityWeights = { ...DEFAULT_READABILITY_WEIGHTS, ...(weights ?? {}) };
  const printable = printableRatio(data);
  const entropy = shannonEntropy(data);
  const word = wordFeatureScore(data);
  const chiSquare = chiSquareUniform(data);
  const printableScore = printable;
  const entropyScore = data.length === 0 ? 0 : Math.max(0, Math.min(1, 1 - Math.abs(entropy - 4.2) / 4.2));
  const wp = Math.max(0, Number.isFinite(w.printable) ? w.printable : 0);
  const we = Math.max(0, Number.isFinite(w.entropy) ? w.entropy : 0);
  const ww = Math.max(0, Number.isFinite(w.words) ? w.words : 0);
  const sum = wp + we + ww || 1;
  const score = data.length === 0 ? 0 : (100 * (wp * printableScore + we * entropyScore + ww * word.score)) / sum;
  return {
    score: Math.round(score * 10) / 10,
    printableRatio: printable,
    entropy,
    chiSquare,
    wordScore: word.score,
    wordHits: word.hits,
    printableScore,
    entropyScore,
    preview: bytesToDisplayText(data, 48),
  };
}

/** 紧凑评分摘要，用于表格与日志：评分 / 可打印比例 / 熵 / 卡方 */
export function formatScoreColumns(b: ReadabilityBreakdown): string {
  return `评分 ${b.score.toFixed(1)} · 可打印 ${(b.printableRatio * 100).toFixed(0)}% · 熵 ${b.entropy.toFixed(2)} · 卡方 ${b.chiSquare.toFixed(1)}`;
}

/** GBK / CP936 编解码（按需懒加载内置 Unicode ↔ GBK 映射表，完全离线且不阻塞首屏包体积） */
import { UserError } from './bytes';

let encodeMap: Map<number, number> | null = null;
let decodeMap: Map<number, number> | null = null;
let loadPromise: Promise<void> | null = null;

async function ensureMaps(): Promise<void> {
  if (encodeMap && decodeMap) return;
  if (!loadPromise) {
    loadPromise = import('./gbkMap.json').then((mod) => {
      const gbkJson = (mod.default ?? mod) as Record<string, number>;
      const enc = new Map<number, number>();
      const dec = new Map<number, number>();
      for (const [k, v] of Object.entries(gbkJson)) {
        const cp = parseInt(k, 16);
        enc.set(cp, v);
        if (!dec.has(v)) dec.set(v, cp);
      }
      // WHATWG GBK 将单字节 0x80 映射为欧元符号 €
      enc.set(0x20ac, 0x80);
      dec.set(0x80, 0x20ac);
      encodeMap = enc;
      decodeMap = dec;
    });
  }
  await loadPromise;
}

export async function gbkEncode(text: string): Promise<Uint8Array> {
  await ensureMaps();
  const enc = encodeMap!;
  const out: number[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x80) {
      out.push(cp);
      continue;
    }
    const code = enc.get(cp);
    if (code === undefined) {
      const shown = cp >= 0x20 && cp <= 0x7e ? ch : `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
      throw new UserError(`GBK 无法编码字符 “${shown}”（超出 GBK 字符集范围）`);
    }
    if (code > 0xff) out.push(code >>> 8);
    out.push(code & 0xff);
  }
  return new Uint8Array(out);
}

export async function gbkDecode(bytes: Uint8Array): Promise<string> {
  await ensureMaps();
  const dec = decodeMap!;
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i];
    if (b < 0x80) {
      out += String.fromCharCode(b);
      i++;
      continue;
    }
    if (b === 0x80) {
      out += '\u20AC';
      i++;
      continue;
    }
    if (b < 0x81 || b > 0xfe || i + 1 >= bytes.length) {
      throw new UserError(`GBK 解码失败：偏移 ${i} 处的字节 0x${b.toString(16).toUpperCase().padStart(2, '0')} 不是合法的前导字节`);
    }
    const trail = bytes[i + 1];
    if (trail < 0x40 || trail === 0x7f || trail > 0xfe) {
      throw new UserError(
        `GBK 解码失败：偏移 ${i + 1} 处的字节 0x${trail.toString(16).toUpperCase().padStart(2, '0')} 不是合法的后继字节`,
      );
    }
    const code = (b << 8) | trail;
    const cp = dec.get(code);
    if (cp === undefined) {
      throw new UserError(`GBK 解码失败：偏移 ${i} 处的双字节序列 0x${b.toString(16).toUpperCase().padStart(2, '0')}${trail.toString(16).toUpperCase().padStart(2, '0')} 未定义`);
    }
    out += String.fromCodePoint(cp);
    i += 2;
  }
  return out;
}

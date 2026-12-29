/** GBK / CP936 编解码（使用内置 Unicode ↔ GBK 映射表，完全离线） */
import gbkJson from './gbkMap.json';
import { UserError } from './bytes';

let encodeMap: Map<number, number> | null = null;
let decodeMap: Map<number, number> | null = null;

function buildMaps(): void {
  if (encodeMap && decodeMap) return;
  encodeMap = new Map<number, number>();
  decodeMap = new Map<number, number>();
  for (const [k, v] of Object.entries(gbkJson as Record<string, number>)) {
    const cp = parseInt(k, 16);
    encodeMap.set(cp, v);
    if (!decodeMap.has(v)) decodeMap.set(v, cp);
  }
  // WHATWG GBK 将单字节 0x80 映射为欧元符号 €
  encodeMap.set(0x20ac, 0x80);
  decodeMap.set(0x80, 0x20ac);
}

export function gbkEncode(text: string): Uint8Array {
  buildMaps();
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

export function gbkDecode(bytes: Uint8Array): string {
  buildMaps();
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
      throw new UserError(`GBK 解码失败：偏移 ${i} 处的双字节序列 0x${b.toString(16).padStart(2, '0').toUpperCase()}${trail.toString(16).padStart(2, '0').toUpperCase()} 未定义`);
    }
    out += String.fromCodePoint(cp);
    i += 2;
  }
  return out;
}

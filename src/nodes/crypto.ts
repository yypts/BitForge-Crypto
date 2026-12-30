import { Fingerprint, KeyRound, Lock, ShieldCheck, Shuffle, Sparkles, Zap } from 'lucide-react';
import type { NodeDefinition, RunContext } from './types';
import { fieldBool, fieldString, requireInt, selectOptions } from './types';
import {
  UserError,
  base64ToBytes,
  bytesToHex,
  hexToBytes,
  utf8Encode,
} from '../lib/bytes';
import { concatBytes } from '../lib/bytes';
import {
  adler32,
  aesDecrypt,
  aesEncrypt,
  computeHash,
  computeHmac,
  crc32,
  derivePbkdf2,
  randomBytes,
  rc4,
  u32Hex,
  xorStream,
  type AesMode,
  type HashAlgorithm,
  type ShaAlgorithm,
} from '../lib/crypto';
import { bytesValue, getBytesInput, getBytesInputs, numberValue, stringValue } from '../lib/values';

const KEY_ENCODING_OPTIONS = [
  { value: 'hex', label: 'Hex 十六进制' },
  { value: 'text', label: 'UTF-8 文本' },
  { value: 'base64', label: 'Base64' },
];

/** 按所选编码把参数字符串解析为密钥 / IV 字节 */
export function decodeKeyMaterial(input: string, encoding: string, label: string): Uint8Array {
  if (encoding === 'text') return utf8Encode(input);
  if (encoding === 'base64') {
    try {
      return base64ToBytes(input);
    } catch (e) {
      throw new UserError(`${label} 不是合法的 Base64：${e instanceof Error ? e.message : String(e)}`);
    }
  }
  try {
    return hexToBytes(input, { padOdd: true });
  } catch (e) {
    throw new UserError(`${label} 不是合法的 Hex：${e instanceof Error ? e.message : String(e)}`);
  }
}

export const cryptoNodes: NodeDefinition[] = [
  {
    type: 'hash',
    title: '哈希计算',
    category: 'crypto',
    description: '计算数据的 SHA-256、SHA-1（WebCrypto）或 MD5 摘要，同时输出原始摘要字节与十六进制文本。',
    tags: ['哈希', 'hash', 'sha256', 'sha-1', 'md5', '摘要', 'digest'],
    icon: Fingerprint,
    inputs: [{ id: 'data', label: '数据（可多连拼接）', type: 'bytes', variadic: true }],
    outputs: [
      { id: 'digest', label: '摘要字节', type: 'bytes' },
      { id: 'hex', label: '摘要 Hex', type: 'string' },
    ],
    fields: [
      { key: 'algorithm', label: '哈希算法', kind: 'select', options: selectOptions([['SHA-256', 'SHA-256（256 位）'], ['SHA-1', 'SHA-1（160 位）'], ['MD5', 'MD5（128 位）']]) },
    ],
    defaultParams: { algorithm: 'SHA-256' },
    run: async (ctx: RunContext) => {
      const data = concatBytes(...getBytesInputs(ctx.inputs, 'data', '数据'));
      const algorithm = fieldString(ctx.params, 'algorithm', 'SHA-256') as HashAlgorithm;
      if (!['MD5', 'SHA-1', 'SHA-256'].includes(algorithm)) throw new UserError(`未知的哈希算法：${algorithm}`);
      const digest = await computeHash(algorithm, data);
      const hex = bytesToHex(digest, false);
      ctx.log(`${algorithm}（${data.length} 字节） = ${hex}`);
      return { outputs: { digest: bytesValue(digest), hex: stringValue(hex) }, notes: [`${algorithm}：${bytesToHex(digest, true, ' ')}`] };
    },
  },
  {
    type: 'hmac',
    title: 'HMAC',
    category: 'crypto',
    description: '基于 SHA-1 / SHA-256 的消息认证码（WebCrypto）。密钥支持 Hex、UTF-8 文本或 Base64 编码。',
    tags: ['hmac', 'mac', '认证', '签名', 'sha256', 'sha1'],
    icon: ShieldCheck,
    inputs: [{ id: 'data', label: '消息数据（可多连拼接）', type: 'bytes', variadic: true }],
    outputs: [
      { id: 'mac', label: 'MAC 字节', type: 'bytes' },
      { id: 'hex', label: 'MAC Hex', type: 'string' },
    ],
    fields: [
      { key: 'algorithm', label: '哈希算法', kind: 'select', options: selectOptions([['SHA-256', 'HMAC-SHA-256'], ['SHA-1', 'HMAC-SHA-1']]) },
      { key: 'keyEncoding', label: '密钥编码', kind: 'select', options: KEY_ENCODING_OPTIONS },
      { key: 'key', label: '密钥（默认文本，可连线）', kind: 'text', mono: true, connectable: true, placeholder: '例如：secret 或 0011223344556677' },
    ],
    defaultParams: { algorithm: 'SHA-256', keyEncoding: 'text', key: 'secret' },
    run: async (ctx: RunContext) => {
      const data = concatBytes(...getBytesInputs(ctx.inputs, 'data', '消息数据'));
      const key = ctx.inputs['param:key']?.kind === 'bytes' ? ctx.inputs['param:key'].bytes : decodeKeyMaterial(fieldString(ctx.params, 'key', ''), fieldString(ctx.params, 'keyEncoding', 'text'), 'HMAC 密钥');
      const algorithm = fieldString(ctx.params, 'algorithm', 'SHA-256') as ShaAlgorithm;
      const mac = await computeHmac(algorithm, key, data);
      const hex = bytesToHex(mac, false);
      ctx.log(`HMAC-${algorithm}（密钥 ${key.length} 字节，消息 ${data.length} 字节） = ${hex}`);
      return { outputs: { mac: bytesValue(mac), hex: stringValue(hex) }, notes: [`HMAC-${algorithm}：${hex}`] };
    },
  },
  {
    type: 'aes-crypt',
    title: 'AES 加解密',
    category: 'crypto',
    description: 'AES-CBC / AES-GCM / AES-ECB 加解密（WebCrypto 实现）。密钥 16 / 24 / 32 字节对应 AES-128 / 192 / 256；密钥、IV、模式与方向均支持连线覆盖。',
    tags: ['aes', 'aes-cbc', 'aes-gcm', 'aes-ecb', 'gcm', '加密', '解密', '对称', 'webcrypto', 'pkcs7'],
    icon: Lock,
    width: 304,
    inputs: [{ id: 'data', label: '明文 / 密文', type: 'bytes' }],
    outputs: [
      { id: 'out', label: '密文 / 明文', type: 'bytes' },
      { id: 'iv', label: '使用的 IV', type: 'bytes' },
    ],
    fields: [
      {
        key: 'mode',
        label: '分组模式',
        kind: 'select',
        connectable: true,
        options: selectOptions([
          ['CBC', 'AES-CBC（需要 16 字节 IV）'],
          ['GCM', 'AES-GCM（认证加密，12 字节 IV）'],
          ['ECB', 'AES-ECB（不使用 IV）'],
        ]),
      },
      { key: 'direction', label: '操作', kind: 'select', connectable: true, options: selectOptions([['encrypt', '加密'], ['decrypt', '解密']]) },
      { key: 'keyEncoding', label: '密钥编码（默认 Hex）', kind: 'select', options: KEY_ENCODING_OPTIONS },
      { key: 'key', label: '密钥', kind: 'text', mono: true, connectable: true, placeholder: '16 / 24 / 32 字节密钥' },
      {
        key: 'randomIv',
        label: '加密时自动生成随机 IV',
        kind: 'toggle',
        showIf: (p) => fieldString(p, 'mode', 'CBC') !== 'ECB' && fieldString(p, 'direction', 'encrypt') === 'encrypt',
      },
      {
        key: 'iv',
        label: '初始向量 IV（Hex：CBC 16B / GCM 12B）',
        kind: 'text',
        mono: true,
        connectable: true,
        showIf: (p) => fieldString(p, 'mode', 'CBC') !== 'ECB',
        placeholder: '00000000000000000000000000000000',
      },
    ],
    defaultParams: {
      mode: 'CBC',
      direction: 'encrypt',
      keyEncoding: 'hex',
      key: '00112233445566778899AABBCCDDEEFF',
      randomIv: false,
      iv: '00000000000000000000000000000000',
    },
    run: async (ctx: RunContext) => {
      const data = getBytesInput(ctx.inputs, 'data');
      const modeRaw = fieldString(ctx.params, 'mode', 'CBC');
      if (modeRaw !== 'CBC' && modeRaw !== 'ECB' && modeRaw !== 'GCM') {
        throw new UserError(`不支持的 AES 分组模式：“${modeRaw}”（可选：CBC / GCM / ECB）`);
      }
      const mode = modeRaw as AesMode;
      const dirRaw = fieldString(ctx.params, 'direction', 'encrypt');
      if (dirRaw !== 'encrypt' && dirRaw !== 'decrypt') {
        throw new UserError(`不支持的 AES 操作方向：“${dirRaw}”（可选：encrypt / decrypt）`);
      }
      const key =
        ctx.inputs['param:key']?.kind === 'bytes'
          ? ctx.inputs['param:key'].bytes
          : decodeKeyMaterial(fieldString(ctx.params, 'key', ''), fieldString(ctx.params, 'keyEncoding', 'hex'), 'AES 密钥');
      let iv: Uint8Array | undefined;
      if (mode !== 'ECB') {
        if (dirRaw === 'encrypt' && fieldBool(ctx.params, 'randomIv', false) && !ctx.inputs['param:iv']) {
          iv = randomBytes(mode === 'GCM' ? 12 : 16);
        } else if (ctx.inputs['param:iv']?.kind === 'bytes') {
          iv = ctx.inputs['param:iv'].bytes;
        } else {
          iv = hexToBytes(fieldString(ctx.params, 'iv', ''));
        }
      }
      const out = dirRaw === 'encrypt' ? await aesEncrypt(data, key, mode, iv ?? new Uint8Array(0)) : await aesDecrypt(data, key, mode, iv ?? new Uint8Array(0));
      const note = `AES-${key.length * 8}-${mode} ${dirRaw === 'encrypt' ? '加密' : '解密'}：${data.length} 字节 → ${out.length} 字节`;
      ctx.log(`${note} → ${bytesToHex(out, true, ' ')}`);
      return { outputs: { out: bytesValue(out), iv: iv ? bytesValue(iv) : undefined }, notes: [note] };
    },
  },
  {
    type: 'rc4',
    title: 'RC4 流密码',
    category: 'crypto',
    description: '经典 RC4 流密码（KSA + PRGA），加解密使用同一操作。密钥长度 1–256 字节，支持 Hex / 文本 / Base64 编码。',
    tags: ['rc4', '流密码', '加密', '解密', 'arc4'],
    icon: Zap,
    inputs: [{ id: 'data', label: '数据', type: 'bytes' }],
    outputs: [{ id: 'out', label: '结果', type: 'bytes' }],
    fields: [
      { key: 'keyEncoding', label: '密钥编码', kind: 'select', options: KEY_ENCODING_OPTIONS },
      { key: 'key', label: '密钥（默认文本，可连线）', kind: 'text', mono: true, connectable: true, placeholder: '例如：Key 或 00112233' },
    ],
    defaultParams: { keyEncoding: 'text', key: 'Key' },
    run(ctx: RunContext) {
      const data = getBytesInput(ctx.inputs, 'data');
      const key = ctx.inputs['param:key']?.kind === 'bytes' ? ctx.inputs['param:key'].bytes : decodeKeyMaterial(fieldString(ctx.params, 'key', ''), fieldString(ctx.params, 'keyEncoding', 'text'), 'RC4 密钥');
      if (key.length === 0) throw new UserError('RC4 密钥不能为空');
      if (key.length > 256) throw new UserError('RC4 密钥长度不能超过 256 字节');
      const out = rc4(key, data);
      const note = `RC4：密钥 ${key.length} 字节，${data.length} 字节 → ${out.length} 字节`;
      ctx.log(`${note} → ${bytesToHex(out, true, ' ')}`);
      return { outputs: { out: bytesValue(out) }, notes: [note] };
    },
  },
  {
    type: 'xor-stream',
    title: 'XOR 流密码',
    category: 'crypto',
    description: '使用多字节密钥循环异或数据（密钥长度不限）。密钥可由“密钥”输入端口覆盖，加解密使用同一操作。',
    tags: ['xor', '异或', '流密码', '循环密钥', '加密', '解密'],
    icon: Shuffle,
    inputs: [
      { id: 'data', label: '数据', type: 'bytes' },
      { id: 'key', label: '密钥（可选，优先）', type: 'bytes', optional: true },
    ],
    outputs: [{ id: 'out', label: '结果', type: 'bytes' }],
    fields: [
      { key: 'keyEncoding', label: '密钥编码', kind: 'select', options: KEY_ENCODING_OPTIONS },
      { key: 'key', label: '密钥（Hex / 文本 / Base64）', kind: 'text', mono: true, placeholder: '例如：DEADBEEF 或 secret', hint: '多字节密钥会按字节循环使用；连接“密钥”输入时以此端口为准。' },
    ],
    defaultParams: { keyEncoding: 'hex', key: 'DE AD BE EF' },
    run(ctx: RunContext) {
      const data = getBytesInput(ctx.inputs, 'data');
      let key: Uint8Array;
      if (ctx.inputs.key) {
        if (ctx.inputs.key.kind !== 'bytes') throw new UserError('密钥输入需要字节数组');
        key = ctx.inputs.key.bytes;
      } else {
        key = decodeKeyMaterial(fieldString(ctx.params, 'key', ''), fieldString(ctx.params, 'keyEncoding', 'hex'), 'XOR 密钥');
      }
      if (key.length === 0) throw new UserError('XOR 密钥不能为空');
      const out = xorStream(data, key);
      ctx.log(`XOR 流密码：密钥 ${key.length} 字节循环使用，${data.length} 字节 → ${bytesToHex(out, true, ' ')}`);
      return { outputs: { out: bytesValue(out) }, notes: [`密钥循环异或（${key.length} 字节密钥）`] };
    },
  },
  {
    type: 'checksum',
    title: 'CRC32 / Adler32',
    category: 'crypto',
    description: '计算 CRC-32（IEEE 802.3，反射多项式 0xEDB88320）或 Adler-32 校验和，输出数值与 8 位十六进制。',
    tags: ['crc32', 'adler32', '校验', 'checksum', 'crc'],
    icon: Sparkles,
    inputs: [{ id: 'data', label: '数据（可多连拼接）', type: 'bytes', variadic: true }],
    outputs: [
      { id: 'value', label: '校验值（数值）', type: 'number' },
      { id: 'hex', label: '校验值 Hex', type: 'string' },
    ],
    fields: [{ key: 'algorithm', label: '算法', kind: 'select', options: selectOptions([['crc32', 'CRC32'], ['adler32', 'Adler32']]) }],
    defaultParams: { algorithm: 'crc32' },
    run(ctx: RunContext) {
      const data = concatBytes(...getBytesInputs(ctx.inputs, 'data', '数据'));
      const algo = fieldString(ctx.params, 'algorithm', 'crc32') === 'adler32' ? 'adler32' : 'crc32';
      const value = algo === 'crc32' ? crc32(data) : adler32(data);
      const hex = u32Hex(value);
      ctx.log(`${algo === 'crc32' ? 'CRC32' : 'Adler32'}（${data.length} 字节） = 0x${hex}（十进制 ${value}）`);
      return { outputs: { value: numberValue(BigInt(value)), hex: stringValue(hex) }, notes: [`0x${hex}`] };
    },
  },
  {
    type: 'pbkdf2',
    title: 'PBKDF2 密钥派生',
    category: 'crypto',
    description: '使用 WebCrypto 的 PBKDF2-HMAC-SHA-1 / SHA-256 从口令与盐派生出指定长度的密钥。迭代次数越高越安全，但也更慢。',
    tags: ['pbkdf2', 'kdf', '派生', '口令', '密码', 'salt', '盐'],
    icon: KeyRound,
    inputs: [],
    outputs: [
      { id: 'derived', label: '派生密钥字节', type: 'bytes' },
      { id: 'hex', label: '派生密钥 Hex', type: 'string' },
      { id: 'salt', label: '使用的盐（字节）', type: 'bytes' },
    ],
    fields: [
      { key: 'password', label: '口令 / 密码', kind: 'text', mono: true, connectable: true, placeholder: '例如：password' },
      { key: 'randomSalt', label: '自动生成 16 字节随机盐', kind: 'toggle' },
      { key: 'saltEncoding', label: '盐编码', kind: 'select', options: KEY_ENCODING_OPTIONS },
      { key: 'salt', label: '盐（Salt）', kind: 'text', mono: true, connectable: true, placeholder: '例如：salt 或 00112233' },
      { key: 'hash', label: 'PRF 哈希', kind: 'select', options: selectOptions([['SHA-256', 'HMAC-SHA-256'], ['SHA-1', 'HMAC-SHA-1']]) },
      { key: 'iterations', label: '迭代次数', kind: 'number', min: 1, max: 10000000, connectable: true, hint: 'CTF 常见 1000 / 10000，现代应用建议 ≥ 600000（SHA-256）。' },
      { key: 'length', label: '派生长度（字节）', kind: 'number', min: 1, max: 1024, connectable: true },
    ],
    defaultParams: { password: 'password', randomSalt: false, saltEncoding: 'hex', salt: '0011223344556677', hash: 'SHA-256', iterations: 100000, length: 32 },
    run: async (ctx: RunContext) => {
      const password =
        ctx.inputs['param:password']?.kind === 'bytes'
          ? ctx.inputs['param:password'].bytes
          : utf8Encode(fieldString(ctx.params, 'password', ''));
      let salt: Uint8Array;
      if (fieldBool(ctx.params, 'randomSalt', false) && !ctx.inputs['param:salt']) {
        salt = randomBytes(16);
      } else if (ctx.inputs['param:salt']?.kind === 'bytes') {
        salt = ctx.inputs['param:salt'].bytes;
      } else {
        salt = decodeKeyMaterial(fieldString(ctx.params, 'salt', ''), fieldString(ctx.params, 'saltEncoding', 'hex'), 'PBKDF2 盐');
      }
      const iterations = requireInt(ctx.params, 'iterations', '迭代次数');
      if (iterations < 1) throw new UserError('迭代次数必须为正整数');
      if (iterations > 10_000_000) throw new UserError('迭代次数过大（上限 1000 万），以免长时间阻塞页面');
      if (iterations < 10000) {
        ctx.log(`安全提示：PBKDF2 迭代次数仅 ${iterations} 次（建议生产环境 ≥ 100,000 次）`);
      }
      const length = requireInt(ctx.params, 'length', '派生长度');
      if (length < 1 || length > 1024) throw new UserError('派生长度必须在 1..1024 字节之间');
      const hash = fieldString(ctx.params, 'hash', 'SHA-256') as ShaAlgorithm;
      const derived = await derivePbkdf2(password, salt, iterations, hash, length);
      const hex = bytesToHex(derived, false);
      ctx.log(`PBKDF2-${hash}（迭代 ${iterations} 次，盐 ${salt.length} 字节，输出 ${length} 字节） = ${hex}`);
      return { outputs: { derived: bytesValue(derived), hex: stringValue(hex), salt: bytesValue(salt) }, notes: [`PBKDF2-${hash}：${hex}`] };
    },
  },
];

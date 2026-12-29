/** 工作流变量：初始值解析、类型转换与文本表示 */
import type { PortValue, VariableDef, VariableType } from '../types';
import { UserError, bytesToHex, hexToBytes, parseBigIntFlexible } from './bytes';
import { booleanValue, bytesValue, formatNumber, formatValueShort, numberValue, stringValue } from './values';

/** 按变量类型解析文本字面量 */
export function parseTypedValue(type: VariableType, text: string, label = '值'): PortValue {
  switch (type) {
    case 'string':
      return stringValue(text);
    case 'number': {
      const s = text.trim();
      if (s === '') throw new UserError(`${label}不能为空（需要数字）`);
      try {
        return numberValue(parseBigIntFlexible(s));
      } catch {
        const n = Number(s);
        if (Number.isFinite(n)) return numberValue(n);
        throw new UserError(`${label}无法解析为数字：“${text}”`);
      }
    }
    case 'bytes': {
      try {
        return bytesValue(hexToBytes(text, { padOdd: true }));
      } catch (e) {
        throw new UserError(`${label}无法解析为 Hex 字节：${e instanceof Error ? e.message : String(e)}`);
      }
    }
    case 'boolean': {
      const s = text.trim().toLowerCase();
      if (['true', '1', 'yes', 'y', 'on', '真'].includes(s)) return booleanValue(true);
      if (['false', '0', 'no', 'n', 'off', '假', ''].includes(s)) return booleanValue(false);
      throw new UserError(`${label}无法解析为布尔值：“${text}”（请填写 true / false）`);
    }
  }
}

export function parseVariableDef(def: VariableDef): PortValue {
  const name = def.name.trim();
  if (!name) throw new UserError('变量名不能为空');
  return parseTypedValue(def.type, def.value, `变量“${name}”的初始值`);
}

export function variableValueToText(value: PortValue): string {
  switch (value.kind) {
    case 'string':
      return value.text;
    case 'number':
      return formatNumber(value.value);
    case 'boolean':
      return value.value ? 'true' : 'false';
    case 'bytes':
      return bytesToHex(value.bytes, true, '');
    case 'array':
      return formatValueShort(value, 12);
  }
}

export function variableTypeLabel(type: VariableType): string {
  return type === 'string' ? '字符串' : type === 'number' ? '数字' : type === 'bytes' ? '字节数组' : '布尔值';
}

export function scopeLabel(scope: 'global' | 'local'): string {
  return scope === 'global' ? '全局' : '局部';
}

export const VARIABLE_NAME_RE = /^[A-Za-z_\u4e00-\u9fa5][A-Za-z0-9_\u4e00-\u9fa5]*$/;

export function isValidVariableName(name: string): boolean {
  return VARIABLE_NAME_RE.test(name.trim());
}

export { utf8Encode } from './bytes';

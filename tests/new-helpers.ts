import { getNodeDef } from '../src/nodes/registry';
import type { Params, PortValue, VariableScope } from '../src/types';

export const hx = (s: string) => {
  const clean = s.replace(/0x/gi, '').replace(/[\s_,:;\-]/g, '');
  const p = clean.length % 2 ? '0' + clean : clean;
  const out = new Uint8Array(p.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(p.slice(i * 2, i * 2 + 2), 16);
  return out;
};

export function hex(bytes: Uint8Array, sep = ''): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0').toUpperCase())
    .join(sep);
}

export interface DirectResult {
  out: Record<string, PortValue | undefined>;
  notes: string[];
  logs: string[];
  progress: any[];
  store: { global: Map<string, PortValue>; locals: Map<string, PortValue>[] };
}

export async function runDirect(
  typeId: string,
  params: Params = {},
  inputs: Record<string, PortValue | undefined> = {},
  opts: { signal?: AbortSignal; seed?: Record<string, PortValue> } = {},
): Promise<DirectResult> {
  const def = getNodeDef(typeId);
  if (!def) throw new Error(`missing def ${typeId}`);
  const logs: string[] = [];
  const progress: any[] = [];
  const store = { global: new Map<string, PortValue>(), locals: [new Map<string, PortValue>()] };
  if (opts.seed) for (const [k, v] of Object.entries(opts.seed)) store.global.set(k, v);
  const getVar = (name: string, scope: VariableScope = 'local'): PortValue | undefined => {
    if (scope === 'global') return store.global.get(name);
    for (let i = store.locals.length - 1; i >= 0; i--) if (store.locals[i].has(name)) return store.locals[i].get(name);
    return store.global.get(name);
  };
  const res = await def.run({
    nodeId: 'direct',
    params: { ...def.defaultParams, ...params },
    inputs,
    log: (m) => logs.push(m),
    report: (p) => progress.push(p),
    isCancelled: () => Boolean(opts.signal?.aborted),
    throwIfCancelled: () => {
      if (opts.signal?.aborted) {
        const e = new Error('执行已被用户中断');
        e.name = 'CancelledError';
        throw e;
      }
    },
    yieldToUI: async () => new Promise<void>((r) => setTimeout(r, 0)),
    vars: {
      get: getVar,
      set: (name: string, value: PortValue, scope: VariableScope = 'local') => {
        if (scope === 'global') store.global.set(name, value);
        else store.locals[store.locals.length - 1].set(name, value);
      },
      has: (name: string, scope: VariableScope = 'local') => getVar(name, scope) !== undefined,
      all: () => ({}),
    } as any,
    runSubflow: async () => {
      throw new Error('runSubflow not mocked in direct helper');
    },
    getSubflowDef: () => undefined,
  });
  return { out: res.outputs ?? {}, notes: res.notes ?? [], logs, progress, store };
}

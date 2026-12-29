import { memo, type ReactNode } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Clock3,
  Loader2,
  PauseCircle,
  Play,
  SkipForward,
  Square,
} from 'lucide-react';
import type { FlowNode, Params, PortDef, RuntimeStatus } from '@/types';
import { CATEGORY_MAP, TYPE_META } from '@/types';
import { getNodeDef } from '@/nodes/registry';
import { findPort, resolveInputs, resolveOutputs, type NodeDefinition } from '@/nodes/types';
import { useAppStore } from '@/store';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { formatValueShort } from '@/lib/values';
import { BinaryGrid } from '@/components/BinaryGrid';
import {
  CaesarBody,
  CompareBody,
  DiffBody,
  EntropyBody,
  FreqBody,
  BatchLoopBody,
  KnownPlaintextBody,
  LoopBody,
  MultiDiffBody,
  OutputBody,
  RepeatBlockBody,
  TableBody,
} from './bodies';

const P = 12; // 与 px-3 对应：让端口手柄落在节点左右边框上

function s(params: Params, key: string, fallback = ''): string {
  const v = params[key];
  return v === undefined || v === null ? fallback : String(v);
}

const SHIFT_SYMBOLS: Record<string, string> = { add: '+', sub: '−', mul: '×', div: '÷', mod: 'mod' };
const COND_OPS: Record<string, string> = { eq: '==', ne: '!=', gt: '>', gte: '≥', lt: '<', lte: '≤' };

/** 节点卡片上的关键参数摘要（紧凑标签） */
function paramChips(typeId: string, p: Params): string[] {
  const chips: (string | undefined)[] = [];
  switch (typeId) {
    case 'bit-shl':
    case 'bit-lsr':
    case 'bit-asr':
    case 'bit-rol':
    case 'bit-ror':
      chips.push(`移动 ${s(p, 'amount', '0')} 位`);
      break;
    case 'bit-extract':
      chips.push(`起始位 ${s(p, 'start')}`, `长度 ${s(p, 'length')} 位`);
      break;
    case 'bit-concat':
      chips.push(`${s(p, 'count', '2')} 段`, `宽度 ${s(p, 'widths', '自动') || '自动'}`);
      break;
    case 'bit-mask':
      chips.push(
        { and: 'AND 保留', or: 'OR 置位', xor: 'XOR 翻转', clear: 'AND NOT 清除' }[s(p, 'mode', 'and')] ?? s(p, 'mode'),
        `掩码 ${s(p, 'maskHex')}`,
      );
      break;
    case 'bit-field':
      chips.push(`起始 ${s(p, 'start')}`, `长度 ${s(p, 'length')}`, `强制置 ${s(p, 'value', '1')}`);
      break;
    case 'multi-extract':
      chips.push(`段 ${s(p, 'segments')}`);
      break;
    case 'bit-endian':
      chips.push(`${s(p, 'from', 'big') === 'big' ? '大端' : '小端'} → ${s(p, 'to', 'little') === 'big' ? '大端' : '小端'}`);
      break;
    case 'fixed-slice':
      chips.push(`${s(p, 'unit', '2')} 字节 × ${s(p, 'count', '4')} 段`, s(p, 'endian', 'big') === 'little' ? '每段小端' : '每段大端');
      break;
    case 'var-parse':
      chips.push(s(p, 'format', 'length-prefix') === 'tlv' ? 'TLV' : '长度前缀', `长度 ${s(p, 'lengthSize', '1')}B ${s(p, 'endian', 'big') === 'little' ? 'LE' : 'BE'}`, Number(s(p, 'offset', '0')) ? `跳过 ${s(p, 'offset')}B` : undefined);
      break;
    case 'pointer-calc':
      chips.push(`${s(p, 'width', '8')} 字节地址`, `基址 ${s(p, 'base')}`, `偏移 ${s(p, 'offset')}`);
      break;
    case 'align-pad':
      chips.push(`${s(p, 'align', '4')} 字节对齐`, `填充 0x${s(p, 'padByte', '00')}`);
      break;
    case 'hex-codec':
      chips.push(s(p, 'mode', 'hex-to-bytes') === 'hex-to-bytes' ? 'Hex → 字节' : '字节 → Hex');
      if (s(p, 'mode') === 'bytes-to-hex') chips.push(`${p.uppercase !== false ? '大写' : '小写'}`, s(p, 'sep') ? `分隔 “${s(p, 'sep')}”` : '无分隔');
      break;
    case 'base64-codec':
      chips.push(s(p, 'mode', 'encode') === 'encode' ? '编码' : '解码', p.urlSafe ? 'URL 安全' : '标准字母表');
      if (s(p, 'mode') === 'encode') chips.push(p.padding !== false ? '带 = 填充' : '无填充');
      break;
    case 'utf8-codec':
      chips.push(s(p, 'mode', 'encode') === 'encode' ? '编码' : '解码');
      if (s(p, 'mode') === 'decode' && p.fatal) chips.push('严格模式');
      break;
    case 'url-codec':
      chips.push(s(p, 'mode', 'encode') === 'encode' ? '百分号编码' : '百分号解码');
      break;
    case 'unicode-codec':
      chips.push(s(p, 'mode', 'encode') === 'encode' ? '编码' : '解码', s(p, 'endian', 'little') === 'big' ? 'UTF-16BE' : 'UTF-16LE');
      if (s(p, 'mode') === 'encode' && p.bom) chips.push('写入 BOM');
      break;
    case 'radix-convert':
      chips.push(`${s(p, 'inputBase', '10')} 进制 → ${s(p, 'outputBase', '16')} 进制`);
      break;
    case 'charset-convert': {
      const labels: Record<string, string> = {
        'utf8-encode': '文本 → UTF-8',
        'utf8-decode': 'UTF-8 → 文本',
        'gbk-encode': '文本 → GBK',
        'gbk-decode': 'GBK → 文本',
        'utf8-to-gbk': 'UTF-8 → GBK',
        'gbk-to-utf8': 'GBK → UTF-8',
      };
      chips.push(labels[s(p, 'mode', 'utf8-encode')] ?? s(p, 'mode'));
      break;
    }
    case 'string-ops': {
      const mode = s(p, 'mode', 'reverse');
      if (mode === 'reverse') chips.push('反转');
      else if (mode === 'slice') chips.push('切片', `起始 ${s(p, 'start')}`, `长度 ${s(p, 'count')}`);
      else chips.push('替换', `"${s(p, 'search')}" → "${s(p, 'replacement')}"`, p.replaceAll !== false ? '全部' : '首个');
      break;
    }
    case 'numeric-calc':
      chips.push(`${s(p, 'a')} ${SHIFT_SYMBOLS[s(p, 'op', 'add')] ?? s(p, 'op')} ${s(p, 'b')}`, '任意精度整数');
      break;
    case 'compression':
      chips.push(s(p, 'format', 'zlib').toUpperCase(), s(p, 'mode', 'compress') === 'compress' ? '压缩' : '解压');
      break;
    case 'hash':
      chips.push(s(p, 'algorithm', 'SHA-256'));
      break;
    case 'hmac':
      chips.push(String(p.algorithm ?? 'SHA-256'), `密钥编码 ${String(p.keyEncoding ?? 'text').toUpperCase()}`);
      break;
    case 'aes-crypt':
      chips.push(`AES-${s(p, 'mode', 'CBC')}`, s(p, 'direction', 'encrypt') === 'encrypt' ? '加密' : '解密', `密钥编码 ${String(p.keyEncoding ?? 'hex').toUpperCase()}`);
      break;
    case 'rc4':
    case 'xor-stream':
      chips.push(`密钥编码 ${String(p.keyEncoding ?? 'hex').toUpperCase()}`, `密钥 ${s(p, 'key').slice(0, 18) || '(空)'}`);
      break;
    case 'checksum':
      chips.push(s(p, 'algorithm', 'crc32') === 'adler32' ? 'Adler32' : 'CRC32');
      break;
    case 'pbkdf2':
      chips.push(`PBKDF2-${s(p, 'hash', 'SHA-256')}`, `迭代 ${s(p, 'iterations')}`, `${s(p, 'length')} 字节`);
      break;
    case 'condition':
      chips.push(`${s(p, 'mode', 'number') === 'length' ? '长度' : '数值'} ${COND_OPS[s(p, 'operator', 'gt')] ?? s(p, 'operator')} ${s(p, 'target', '0')}`);
      break;
    case 'debug-print':
      chips.push(`标签「${s(p, 'label', '调试输出')}」`);
      break;
    case 'breakpoint':
      chips.push(p.enabled === false ? '断点已禁用' : '启用断点');
      if (s(p, 'note')) chips.push(s(p, 'note'));
      break;
    case 'bit-view':
      chips.push(p.autoHighlight !== false ? '自动高亮上游标记' : '忽略上游标记');
      if (Number(p.manualStart ?? -1) >= 0) chips.push(`手动 bit ${s(p, 'manualStart')}..${Number(p.manualStart) + Number(p.manualLength ?? 0) - 1}`);
      break;
    case 'sbox':
      chips.push(s(p, 'direction', 'forward') === 'inverse' ? '逆向替换 S⁻¹[x]' : '正向替换 S[x]', `轮数 ${s(p, 'rounds', '1')}`);
      break;
    case 'tea-family':
      chips.push(s(p, 'mode', 'TEA'), s(p, 'direction', 'encrypt') === 'decrypt' ? '解密' : '加密', `${s(p, 'rounds', '32')} 轮`);
      if (p.logRounds === true) chips.push('逐轮日志');
      break;
    case 'round-fn':
      chips.push(`${s(p, 'rounds', '8')} 轮`, `S 盒 ${s(p, 'sbox', 'aes').slice(0, 12)}`);
      if (p.logRounds === true) chips.push('逐轮日志');
      break;
    case 'xor-brute':
      chips.push(`密钥长度 ${s(p, 'keyLengthMin', '1')}–${s(p, 'keyLengthMax', '1')} 字节`, `保留前 ${s(p, 'maxResults', '12')} 个`);
      break;
    case 'caesar-brute': {
      const m = s(p, 'mode', 'latin');
      chips.push(m === 'latin' ? '26 字母表（ROT）' : m === 'printable' ? '可打印 ASCII（95 偏移）' : '全字节（256 偏移）');
      break;
    }
    case 'short-key-brute': {
      const c = s(p, 'cipher', 'xor');
      chips.push(c === 'xor' ? `重复 XOR（≤${s(p, 'xorMaxKeyLength', '2')} 字节）` : c === 'affine' ? '仿射简单替换' : `低轮 TEA（${s(p, 'teaRounds', '4')} 轮）`, `超时 ${s(p, 'timeoutMs', '3000')}ms`, `前 ${s(p, 'maxResults', '20')} 最优`);
      break;
    }
    case 'known-plaintext':
      chips.push(s(p, 'mode', 'xor') === 'add' ? '模 256 加法密钥' : '重复 XOR 密钥', `密钥长度 ≤ ${s(p, 'maxKeyLength', '4')}`);
      break;
    case 'candidate-scorer':
      chips.push(`阈值 ${s(p, 'minScore', '0')}`, `保留前 ${s(p, 'maxResults', '20')}`, `权重 ${s(p, 'printableWeight', '0.45')}/${s(p, 'entropyWeight', '0.2')}/${s(p, 'wordWeight', '0.35')}`);
      break;
    case 'repeat-block':
      chips.push(`分组大小 ${s(p, 'blockSize', '16')} 字节`);
      break;
    case 'multi-diff':
      chips.push(`${s(p, 'groupCount', '2')} 组数据对比`);
      break;
    case 'loop': {
      const lt = s(p, 'loopType', 'for');
      chips.push(lt === 'while' ? `While ${s(p, 'whileSubject', 'index') === 'variable' ? s(p, 'whileVariable', 'counter') : 'index'} ${COND_OPS[s(p, 'whileOperator', 'lt')] ?? s(p, 'whileOperator')} ${s(p, 'whileTarget', '5')}` : `For ${s(p, 'count', '3')} 次`, s(p, 'bodySource', 'increment') === 'subflow' ? '循环体：子工作流' : s(p, 'bodySource') === 'counter' ? '循环体：计数器' : '循环体：数值 +1', s(p, 'outputMode', 'last') === 'all' ? '输出全部结果数组' : '输出最后结果');
      break;
    }
    case 'var-set':
      chips.push(`${s(p, 'scope', 'global') === 'global' ? '全局' : '局部'}变量 ${s(p, 'name')}`, `设置 · ${s(p, 'varType', 'string')}`);
      break;
    case 'var-get':
      chips.push(`读取${s(p, 'scope', 'local') === 'global' ? '全局' : '局部'}变量 ${s(p, 'name')}`);
      break;
    case 'var-op':
      chips.push(`${s(p, 'scope', 'global') === 'global' ? '全局' : '局部'}变量 ${s(p, 'name')}`, { add: '加', sub: '减', mul: '乘', div: '整除', mod: '取模', inc: '自增', dec: '自减' }[s(p, 'op', 'inc')] ?? s(p, 'op'));
      break;
    case 'var-concat':
      chips.push(`${s(p, 'scope', 'global') === 'global' ? '全局' : '局部'}变量 ${s(p, 'name')}`, `拼接 · ${s(p, 'operandType', 'string') === 'bytes' ? '字节 / 文本' : '文本'}`);
      break;
    case 'var-compare':
      chips.push(`${s(p, 'scope', 'local') === 'global' ? '全局' : '局部'}变量 ${s(p, 'name')}`, `${COND_OPS[s(p, 'operator', 'eq')] ?? s(p, 'operator')} ${s(p, 'operand')}`, '布尔结果');
      break;
    case 'array-get':
      chips.push(`数组取值 · 索引默认 ${s(p, 'indexDefault', '0')}`, '负索引从末尾计', '索引端口优先');
      break;
    case 'array-set':
      chips.push(`数组写入 · 索引默认 ${s(p, 'indexDefault', '0')}`, `默认写入 ${s(p, 'valueType', 'number')} ${s(p, 'writeValue', '0').slice(0, 10)}`, '索引=长度时追加');
      break;
    case 'loop-batch': {
      const mode = s(p, 'loopMode', 'items');
      chips.push(
        mode === 'items' ? '遍历数组 / 字节元素' : mode === 'for' ? `For ${s(p, 'count', '3')} 次` : `While ${s(p, 'whileSubject', 'index') === 'variable' ? s(p, 'whileVariable', 'bits') : 'index'} ${COND_OPS[s(p, 'whileOperator', 'gt')] ?? s(p, 'whileOperator')} ${s(p, 'whileTarget', '0')}`,
        { all: '完成输出：结果数组', concat: '完成输出：字节拼接', last: '完成输出：最后结果' }[s(p, 'doneMode', 'all')] ?? s(p, 'doneMode'),
        `上限 ${s(p, 'maxIterations', '1000')}`,
      );
      break;
    }
    default:
      break;
  }
  return chips.filter((c): c is string => Boolean(c)).slice(0, 3).map((c) => (c.length > 30 ? c.slice(0, 30) + '…' : c));
}

interface StatusVisual {
  label: string;
  icon: typeof Circle;
  className: string;
  spin?: boolean;
}

function statusVisual(status: RuntimeStatus | 'running' | 'stale'): StatusVisual {
  switch (status) {
    case 'running':
      return { label: '运行中', icon: Loader2, className: 'text-cyan-300', spin: true };
    case 'ok':
      return { label: '执行成功', icon: CheckCircle2, className: 'text-emerald-400' };
    case 'error':
      return { label: '执行错误', icon: AlertTriangle, className: 'text-rose-400' };
    case 'paused':
      return { label: '断点暂停', icon: PauseCircle, className: 'text-amber-300' };
    case 'skipped':
      return { label: '已跳过', icon: SkipForward, className: 'text-slate-500' };
    case 'cancelled':
      return { label: '已中断（保留部分结果）', icon: Square, className: 'text-rose-300' };
    case 'stale':
      return { label: '参数已变更，待重新运行', icon: Clock3, className: 'text-amber-300' };
    default:
      return { label: '尚未运行', icon: Circle, className: 'text-slate-600' };
  }
}

function PortRow({
  port,
  direction,
}: {
  port: PortDef;
  direction: 'input' | 'output';
}) {
  const meta = TYPE_META[port.type];
  const title = `${port.label} · ${meta.label}${port.description ? `：${port.description}` : ''}`;
  if (direction === 'input') {
    return (
      <div className="relative flex h-6 min-w-0 items-center gap-1.5" title={title}>
        <Handle
          type="target"
          position={Position.Left}
          id={port.id}
          title={title}
          style={{ left: -P, top: '50%', width: 11, height: 11, background: meta.color, boxShadow: `0 0 0 1px ${meta.color}55, 0 0 8px ${meta.color}44` }}
        />
        <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: meta.color }} />
        <span className="truncate text-[11px] leading-none text-slate-300">{port.label}</span>
      </div>
    );
  }
  return (
    <div className="relative flex h-6 min-w-0 items-center justify-end gap-1.5" title={title}>
      <span className="truncate text-[11px] leading-none text-slate-300">{port.label}</span>
      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: meta.color }} />
      <Handle
        type="source"
        position={Position.Right}
        id={port.id}
        title={title}
        style={{ right: -P, top: '50%', width: 11, height: 11, background: meta.color, boxShadow: `0 0 0 1px ${meta.color}55, 0 0 8px ${meta.color}44` }}
      />
    </div>
  );
}

function ErrorBox({ text }: { text?: string }) {
  return (
    <div className="flex items-start gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-[11px] leading-relaxed text-rose-200">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
      <span className="min-w-0 break-words">{text || '执行失败'}</span>
    </div>
  );
}

function SkippedBox({ text }: { text?: string }) {
  return (
    <div className="flex items-start gap-1.5 rounded-lg border border-white/[0.07] bg-white/[0.025] px-2.5 py-2 text-[11px] leading-relaxed text-slate-400">
      <SkipForward className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-500" />
      <span className="min-w-0 break-words">{text || '上游未产生数据，本节点被跳过'}</span>
    </div>
  );
}

function nodeHasOutput(def: NodeDefinition, params: Params, typeId: string): PortDef | undefined {
  return findPort(resolveOutputs(def, params), typeId);
}

const ForgeNodeInner = memo(function ForgeNodeInner({ id, data, selected }: NodeProps<FlowNode>) {
  const rt = useAppStore((st) => st.runtime[id]);
  const running = useAppStore((st) => st.running);
  const needsRun = useAppStore((st) => st.needsRun);
  const resumeBreakpoint = useAppStore((st) => st.resumeBreakpoint);
  const runProgress = useAppStore((st) => st.runProgress);
  useAppStore((st) => st.subflowRevision);
  const def = getNodeDef(data.typeId);

  if (!def) {
    return (
      <div style={{ width: 280 }} className="forge-node rounded-xl border border-rose-500/40 bg-rose-950/50 p-3 text-xs text-rose-200">
        未知节点类型：{data.typeId}
      </div>
    );
  }

  const params: Params = { ...def.defaultParams, ...data.params };
  const inputs = resolveInputs(def, params);
  const outputs = resolveOutputs(def, params);
  const cat = CATEGORY_MAP[def.category];
  const Icon = def.icon;
  const title = data.label || def.title;

  const stale = needsRun && !running && rt?.status === 'ok';
  const visualStatus: RuntimeStatus | 'running' | 'stale' = running ? 'running' : stale ? 'stale' : rt?.status ?? 'idle';
  const visual = statusVisual(visualStatus);
  const StatusIcon = visual.icon;
  const chips = paramChips(def.type, params);
  const width = def.width ?? 288;
  const liveProgress = running && runProgress && runProgress.nodeId === id ? runProgress : null;

  let body: ReactNode;
  const cancelledBanner =
    rt?.status === 'cancelled' ? (
      <div className="flex items-start gap-1.5 rounded-lg border border-rose-400/30 bg-rose-500/10 px-2.5 py-2 text-[11px] leading-relaxed text-rose-100/90" data-testid="cancelled-banner">
        <Square className="mt-0.5 h-3 w-3 shrink-0 fill-current text-rose-300" />
        <span className="min-w-0 break-words">{rt.error ?? '执行已被用户中断（无部分结果）'}</span>
      </div>
    ) : null;

  if (rt?.status === 'paused') {
    const inp = rt.inputs?.in;
    body = (
      <div className="space-y-1.5 rounded-lg border border-amber-400/35 bg-amber-400/10 p-2.5" data-testid="breakpoint-paused">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-200">
          <PauseCircle className="h-3.5 w-3.5" /> 命中断点，执行已暂停
        </div>
        <div className="mono select-all break-all rounded border border-amber-400/20 bg-black/20 px-2 py-1 text-[11px] leading-relaxed text-amber-50">
          {formatValueShort(inp, 20)}
        </div>
        {s(params, 'note') && <div className="text-[10px] text-amber-100/80">备注：{s(params, 'note')}</div>}
        <div className="text-[10px] leading-relaxed text-amber-100/70">当前数据已暂停在此处，下游节点被阻断。点击“继续执行”后数据才会向下游传递。</div>
        <Button
          size="xs"
          variant="default"
          className="nodrag nopan mt-1"
          onClick={(e) => {
            e.stopPropagation();
            resumeBreakpoint(id);
          }}
        >
          <Play className="h-3 w-3" /> 继续执行
        </Button>
      </div>
    );
  } else if (rt?.status === 'error') {
    body = <ErrorBox text={rt.error} />;
  } else if (rt?.status === 'skipped') {
    body = <SkippedBox text={rt.skipReason} />;
  } else {
    switch (def.type) {
      case 'bit-view': {
        const v = rt?.inputs?.in;
        if (v && v.kind === 'bytes') {
          body = (
            <BinaryGrid
              bytes={v.bytes}
              meta={v.meta}
              autoHighlight={params.autoHighlight !== false}
              manualStart={Number(params.manualStart ?? -1)}
              manualLength={Number(params.manualLength ?? 0)}
            />
          );
        } else {
          body = <div className="rounded-lg border border-dashed border-white/10 bg-white/[0.02] px-3 py-3 text-center text-[11px] text-slate-500">连接字节数组后，这里会逐位显示 0 / 1 方格并高亮受影响的位</div>;
        }
        break;
      }
      case 'output-display': {
        body = <OutputBody value={rt?.inputs?.in} />;
        break;
      }
      case 'freq-analysis': {
        const v = rt?.inputs?.data;
        if (v && v.kind === 'bytes') body = <FreqBody bytes={v.bytes} />;
        else body = <div className="rounded-lg border border-dashed border-white/10 bg-white/[0.02] px-3 py-3 text-center text-[11px] text-slate-500">连接字节数据后显示字节频率直方图</div>;
        break;
      }
      case 'diff-compare': {
        body = <DiffBody a={rt?.inputs?.a} b={rt?.inputs?.b} />;
        break;
      }
      case 'entropy': {
        const e = rt?.outputs?.entropy;
        const size = rt?.outputs?.size;
        body = (
          <EntropyBody
            entropy={e?.kind === 'number' ? Number(e.value) : undefined}
            size={size?.kind === 'number' ? Number(size.value) : undefined}
          />
        );
        break;
      }
      case 'compare': {
        body = rt ? <CompareBody rt={rt} /> : <div className="rounded-lg border border-dashed border-white/10 bg-white/[0.02] px-3 py-3 text-center text-[11px] text-slate-500">连接两个输入以比较是否相等</div>;
        break;
      }
      case 'loop': {
        body = <LoopBody rt={rt} live={liveProgress} />;
        break;
      }
      case 'loop-batch': {
        body = <BatchLoopBody rt={rt} live={liveProgress} />;
        break;
      }
      case 'caesar-brute': {
        body = rt ? <CaesarBody rt={rt} /> : <div className="rounded-lg border border-dashed border-white/10 bg-white/[0.02] px-3 py-3 text-center text-[11px] text-slate-500">等待执行凯撒 / ROT 爆破…</div>;
        break;
      }
      case 'xor-brute': {
        const t = rt?.outputs?.candidates;
        const bk = rt?.outputs?.bestKey;
        body = (
          <TableBody
            text={t?.kind === 'string' ? t.text : undefined}
            stats={bk?.kind === 'bytes' ? `当前最佳密钥：${formatValueShort(bk, 8)}` : undefined}
            title="XOR 爆破候选榜单"
            emptyText={running ? '正在穷举密钥，进度见上方进度条…' : '连接密文字节并运行后显示候选榜单'}
          />
        );
        break;
      }
      case 'short-key-brute': {
        const t = rt?.outputs?.table;
        const st = rt?.outputs?.stats;
        body = (
          <TableBody
            text={t?.kind === 'string' ? t.text : undefined}
            stats={st?.kind === 'string' ? st.text : undefined}
            title="短密钥爆破候选（Top-N）"
            emptyText={running ? '正在穷举密钥，进度见上方进度条…' : '运行后显示按可读性评分排序的候选明文'}
          />
        );
        break;
      }
      case 'candidate-scorer': {
        const t = rt?.outputs?.table;
        const c = rt?.outputs?.count;
        body = (
          <TableBody
            text={t?.kind === 'string' ? t.text : undefined}
            stats={c?.kind === 'number' ? `保留候选数：${String(c.value)} 项（已过滤低分候选并按评分降序）` : undefined}
            title="候选评分明细"
            emptyText="连接候选数组后显示筛选与评分结果"
          />
        );
        break;
      }
      case 'known-plaintext': {
        body = rt ? <KnownPlaintextBody rt={rt} /> : <div className="rounded-lg border border-dashed border-white/10 bg-white/[0.02] px-3 py-3 text-center text-[11px] text-slate-500">连接密文与已知明文片段后显示候选密钥和匹配偏移</div>;
        break;
      }
      case 'repeat-block': {
        const v = rt?.inputs?.data;
        const bsRaw = Number(s(params, 'blockSize', '16'));
        const bs = [4, 8, 16].includes(bsRaw) ? bsRaw : 16;
        body = <RepeatBlockBody rt={rt ?? { status: 'ok' }} bytes={v && v.kind === 'bytes' ? v.bytes : null} blockSize={bs} />;
        break;
      }
      case 'multi-diff': {
        body = rt ? <MultiDiffBody rt={rt} /> : <div className="rounded-lg border border-dashed border-white/10 bg-white/[0.02] px-3 py-3 text-center text-[11px] text-slate-500">在输入端口连接 2–6 组数据以进行多组差分对比</div>;
        break;
      }
      default: {
        const outList = outputs.filter((p) => nodeHasOutput(def, params, p.id));
        const values = rt?.outputs ?? {};
        const hasAny = outList.some((p) => values[p.id] !== undefined);
        if (!rt) {
          body = <div className="rounded-lg border border-dashed border-white/10 bg-white/[0.02] px-3 py-2.5 text-center text-[11px] text-slate-500">{running ? '正在执行节点…' : '等待运行…'}</div>;
        } else if (!hasAny) {
          body = (
            <div className="rounded-lg border border-dashed border-white/10 bg-white/[0.02] px-3 py-2.5 text-center text-[11px] text-slate-500">
              {rt.status === 'cancelled' ? '执行已中断（无部分输出）' : '执行完成（无输出数据）'}
            </div>
          );
        } else {
          const note = rt.notes?.[0];
          body = (
            <div className="space-y-1.5">
              <div className="space-y-1 rounded-lg border border-white/[0.06] bg-slate-950/40 p-2" data-testid="node-outputs">
                {outList.map((p) => {
                  const v = values[p.id];
                  if (!v) return null;
                  const meta = TYPE_META[p.type];
                  return (
                    <div key={p.id} className="flex items-start justify-between gap-2">
                      <span className="flex shrink-0 items-center gap-1 text-[10px] leading-[17px] text-slate-500">
                        <span className="h-1.5 w-1.5 rounded-full" style={{ background: meta.color }} />
                        {p.label}
                      </span>
                      <span className="mono line-clamp-2 min-w-0 select-all break-all text-right text-[10.5px] leading-[17px] text-slate-200">
                        {formatValueShort(v, 8)}
                      </span>
                    </div>
                  );
                })}
              </div>
              {note && outList.length <= 1 && (
                <div className="line-clamp-2 border-l-2 border-white/10 pl-1.5 text-[10px] leading-relaxed text-slate-500">{note}</div>
              )}
            </div>
          );
        }
        break;
      }
    }
  }

  return (
    <div
      style={{ width }}
      className={cn(
        'forge-node relative rounded-xl border bg-[#0b1424]/95 backdrop-blur-sm',
        selected
          ? 'is-selected border-cyan-400/60'
          : rt?.status === 'error'
            ? 'border-rose-500/35'
            : rt?.status === 'paused'
              ? 'border-amber-400/40'
              : rt?.status === 'cancelled'
                ? 'border-rose-400/40'
                : 'border-white/[0.09] hover:border-white/[0.16]',
      )}
      data-node-type={def.type}
      data-runtime-status={rt?.status ?? 'idle'}
      title={def.category === 'subflow' ? '双击进入子工作流内部独立编辑；右键/选中后可在属性面板查看端口' : undefined}
    >
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[2px] rounded-t-xl" style={{ background: `linear-gradient(90deg, ${cat.color}, ${cat.color}22 65%, transparent)` }} />

      {/* 标题栏 */}
      <div className="flex items-center gap-2 px-3 pb-2 pt-2.5">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg" style={{ backgroundColor: cat.soft, color: cat.color }}>
          <Icon className="h-3.5 w-3.5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold leading-tight text-slate-100">{title}</div>
          {data.label && <div className="truncate text-[10px] leading-tight text-slate-500">{def.title}</div>}
        </div>
        <span title={visual.label} className={cn('shrink-0', visual.className)} data-testid="node-status">
          <StatusIcon className={cn('h-3.5 w-3.5', visual.spin && 'animate-spin')} />
        </span>
      </div>

      {/* 端口 */}
      {(inputs.length > 0 || outputs.length > 0) && (
        <div className="grid grid-cols-2 gap-x-3 px-3 pb-2">
          <div className="space-y-1">
            {inputs.map((p) => (
              <PortRow key={p.id} port={p} direction="input" />
            ))}
          </div>
          <div className="space-y-1">
            {outputs.map((p) => (
              <PortRow key={p.id} port={p} direction="output" />
            ))}
          </div>
        </div>
      )}

      {/* 参数摘要 */}
      {chips.length > 0 && def.type !== 'bit-view' && def.type !== 'output-display' && (
        <div className="flex flex-wrap gap-1 px-3 pb-2">
          {chips.map((c, i) => (
            <span key={i} className="mono max-w-full truncate rounded border border-white/[0.06] bg-white/[0.035] px-1.5 py-0.5 text-[10px] leading-none text-slate-400">
              {c}
            </span>
          ))}
        </div>
      )}

      {/* 实时进度（密钥爆破等长耗时节点） */}
      {liveProgress && def.type !== 'loop' && def.type !== 'loop-batch' && (
        <div className="mx-3 mb-2 space-y-1 rounded-lg border border-cyan-400/25 bg-cyan-400/[0.06] px-2.5 py-1.5" data-testid="node-live-progress">
          <div className="flex items-center justify-between gap-2 text-[10px] text-cyan-200">
            <span className="inline-flex items-center gap-1"><Loader2 className="h-3 w-3 animate-spin" /> 正在执行，可点击顶部“中断”停止</span>
            <span className="mono shrink-0">{liveProgress.ratio !== undefined ? `${Math.round(Math.max(0, Math.min(1, liveProgress.ratio)) * 100)}%` : liveProgress.iteration ? `第 ${liveProgress.iteration} 次迭代` : ''}</span>
          </div>
          {liveProgress.ratio !== undefined && (
            <div className="h-1.5 overflow-hidden rounded-full bg-white/[0.06]">
              <div className="animate-shimmer h-full rounded-full bg-gradient-to-r from-cyan-400 via-sky-300 to-cyan-400" style={{ width: `${Math.max(3, Math.round(Math.max(0, Math.min(1, liveProgress.ratio)) * 100))}%` }} />
            </div>
          )}
          {liveProgress.text && <div className="mono truncate text-[10px] text-cyan-100/80">{liveProgress.text}</div>}
        </div>
      )}

      {/* 主体 */}
      <div className="px-3 pb-3">
        {cancelledBanner ? (
          <div className="space-y-1.5">
            {cancelledBanner}
            {body}
          </div>
        ) : (
          body
        )}
      </div>
    </div>
  );
});

export const ForgeNode = ForgeNodeInner;

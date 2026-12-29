import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { useAppStore } from '@/store';
import type { ToastItem } from '@/types';
import { cn } from '@/lib/cn';

const KIND_STYLE: Record<ToastItem['kind'], { box: string; icon: typeof Info; iconClass: string }> = {
  info: { box: 'border-sky-400/30 bg-[#0b1729]/95 text-sky-100', icon: Info, iconClass: 'text-sky-300' },
  success: { box: 'border-emerald-400/30 bg-[#081c18]/95 text-emerald-100', icon: CheckCircle2, iconClass: 'text-emerald-300' },
  warning: { box: 'border-amber-400/35 bg-[#1d1708]/95 text-amber-100', icon: AlertTriangle, iconClass: 'text-amber-300' },
  error: { box: 'border-rose-400/40 bg-[#210b12]/95 text-rose-100', icon: XCircle, iconClass: 'text-rose-300' },
};

export function Toasts() {
  const toasts = useAppStore((s) => s.toasts);
  const dismiss = useAppStore((s) => s.dismissToast);
  if (toasts.length === 0) return null;
  return (
    <div className="pointer-events-none fixed bottom-5 left-1/2 z-[80] flex w-full max-w-[560px] -translate-x-1/2 flex-col items-center gap-2 px-4">
      {toasts.map((t) => {
        const meta = KIND_STYLE[t.kind];
        const Icon = meta.icon;
        return (
          <div
            key={t.id}
            role="status"
            className={cn(
              'animate-fade-in pointer-events-auto flex max-w-full items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-[12px] leading-relaxed shadow-2xl shadow-black/50 backdrop-blur-xl',
              meta.box,
            )}
            data-testid="toast"
            data-kind={t.kind}
          >
            <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', meta.iconClass)} />
            <span className="min-w-0 break-words">{t.text}</span>
            <button
              type="button"
              onClick={() => dismiss(t.id)}
              className="ml-1 shrink-0 rounded p-0.5 text-white/40 transition hover:bg-white/10 hover:text-white"
              aria-label="关闭提示"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

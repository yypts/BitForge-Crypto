import * as React from 'react';
import { cn } from '@/lib/cn';

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...props }, ref) {
    return (
      <input
        ref={ref}
        className={cn(
          'flex h-8 w-full rounded-lg border border-white/10 bg-slate-950/50 px-2.5 py-1 text-xs text-slate-100 shadow-inner shadow-black/20',
          'placeholder:text-slate-600 transition-colors',
          'hover:border-white/15 focus:border-cyan-400/60 focus:outline-none focus:ring-2 focus:ring-cyan-400/15',
          'disabled:cursor-not-allowed disabled:opacity-50',
          className,
        )}
        {...props}
      />
    );
  },
);

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(
  function Textarea({ className, ...props }, ref) {
    return (
      <textarea
        ref={ref}
        className={cn(
          'flex w-full resize-y rounded-lg border border-white/10 bg-slate-950/50 px-2.5 py-1.5 text-xs leading-relaxed text-slate-100 shadow-inner shadow-black/20',
          'placeholder:text-slate-600 transition-colors',
          'hover:border-white/15 focus:border-cyan-400/60 focus:outline-none focus:ring-2 focus:ring-cyan-400/15',
          'disabled:cursor-not-allowed disabled:opacity-50',
          className,
        )}
        {...props}
      />
    );
  },
);

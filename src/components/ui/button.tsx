import * as React from 'react';
import { cn } from '@/lib/cn';

export type ButtonVariant = 'default' | 'secondary' | 'outline' | 'ghost' | 'danger' | 'success';
export type ButtonSize = 'xs' | 'sm' | 'md' | 'icon' | 'icon-sm';

const variantClass: Record<ButtonVariant, string> = {
  default:
    'bg-cyan-400 text-slate-950 hover:bg-cyan-300 active:bg-cyan-500 shadow-[0_0_20px_-6px_rgba(34,211,238,0.7)] font-semibold',
  secondary: 'bg-slate-800/80 text-slate-100 hover:bg-slate-700/80 border border-white/[0.06]',
  outline: 'border border-white/10 bg-white/[0.03] text-slate-200 hover:bg-white/[0.07] hover:border-white/20',
  ghost: 'text-slate-300 hover:bg-white/[0.07] hover:text-white',
  danger: 'border border-rose-500/30 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20 hover:text-rose-200',
  success: 'border border-emerald-400/30 bg-emerald-400/15 text-emerald-200 hover:bg-emerald-400/25',
};

const sizeClass: Record<ButtonSize, string> = {
  xs: 'h-6 px-2 text-[11px] rounded-md gap-1',
  sm: 'h-8 px-2.5 text-xs rounded-lg gap-1.5',
  md: 'h-9 px-3.5 text-sm rounded-lg gap-2',
  icon: 'h-9 w-9 rounded-lg',
  'icon-sm': 'h-7 w-7 rounded-md',
};

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant = 'secondary', size = 'md', type = 'button', ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(
        'inline-flex select-none items-center justify-center whitespace-nowrap font-medium transition-all duration-150',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60 focus-visible:ring-offset-1 focus-visible:ring-offset-slate-950',
        'disabled:pointer-events-none disabled:opacity-40',
        variantClass[variant],
        sizeClass[size],
        className,
      )}
      {...props}
    />
  );
});

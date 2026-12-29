import * as React from 'react';
import { ChevronDown } from 'lucide-react';
import { cn } from '@/lib/cn';

export interface SelectOption {
  value: string;
  label: string;
}

export interface SelectProps extends Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'onChange'> {
  options: SelectOption[];
  value: string;
  onValueChange: (value: string) => void;
}

export function Select({ options, value, onValueChange, className, ...props }: SelectProps) {
  return (
    <div className={cn('relative', className)}>
      <select
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
        className={cn(
          'h-8 w-full cursor-pointer appearance-none rounded-lg border border-white/10 bg-slate-950/50 py-1 pl-2.5 pr-7 text-xs text-slate-100',
          'transition-colors hover:border-white/15 focus:border-cyan-400/60 focus:outline-none focus:ring-2 focus:ring-cyan-400/15',
        )}
        {...props}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value} className="bg-slate-900 text-slate-100">
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
    </div>
  );
}

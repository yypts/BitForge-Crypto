import * as React from 'react';
import { cn } from '@/lib/cn';

export function Badge({
  className,
  children,
  style,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium leading-none',
        className,
      )}
      style={style}
      {...props}
    >
      {children}
    </span>
  );
}

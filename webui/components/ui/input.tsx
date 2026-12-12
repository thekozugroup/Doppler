import * as React from 'react'

import { cn } from '@/lib/utils'

function Input({ className, type, ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      type={type}
      className={cn(
        // 16px on phones: anything smaller makes iOS zoom the page on focus.
        'flex h-10 w-full min-w-0 pointer-coarse:h-11 rounded-lg border border-input bg-transparent px-3 text-base md:text-subhead',
        'placeholder:text-muted-foreground transition-colors',
        'hover:border-foreground focus-visible:border-foreground focus-visible:outline-2 focus-visible:outline-offset-0',
        'disabled:cursor-not-allowed disabled:opacity-50',
        'aria-invalid:border-destructive',
        className,
      )}
      {...props}
    />
  )
}

export { Input }

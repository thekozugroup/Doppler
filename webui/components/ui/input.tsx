import * as React from 'react'

import { cn } from '@/lib/utils'

function Input({ className, type, ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      type={type}
      className={cn(
        // 16px on phones: anything smaller makes iOS zoom the page on focus.
        'field-rule flex h-11 w-full min-w-0 rounded-[6px] bg-secondary px-3.5 text-base md:text-subhead',
        'placeholder:text-muted-foreground transition-colors',
        'hover:bg-secondary-hover focus-visible:outline-2 focus-visible:outline-offset-0',
        'disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...props}
    />
  )
}

export { Input }

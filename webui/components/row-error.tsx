import * as React from 'react'

import { WarningCircle, WarningTriangle } from '@/components/icons'
import { cn } from '@/lib/utils'

/**
 * The reason something failed, next to what it is about: a warning icon and
 * the words. The icon keeps it apart from help text where colours are forced.
 * `warn` is for a reason that did not stop the work.
 */
export function RowError({
  warn,
  className,
  children,
  ...props
}: React.ComponentProps<'p'> & { warn?: boolean }) {
  const Icon = warn ? WarningTriangle : WarningCircle
  return (
    <p className={cn('row-error', warn && 'text-warning', className)} {...props}>
      <Icon className="size-4" />
      <span>{children}</span>
    </p>
  )
}

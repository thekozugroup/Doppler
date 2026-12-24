import * as React from 'react'

import { Reason } from '@/components/reason'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'

/*
 * A label, its control, and the text under it. Every labelled field in the
 * app is built with this, so spacing and the order of error and help are the
 * same everywhere.
 *
 * The control points at the text with aria-describedby: the error has the id
 * `${htmlFor}-error` and the help `${htmlFor}-help`. `describedBy` builds that
 * value.
 */
export function Field({
  label,
  htmlFor,
  help,
  error,
  className,
  children,
}: {
  label: React.ReactNode
  htmlFor: string
  help?: React.ReactNode
  /** Why the value was not accepted. Announced when it appears. */
  error?: string | null
  className?: string
  children: React.ReactNode
}) {
  return (
    <div className={cn('flex min-w-0 flex-col gap-2', className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {error ? (
        <p id={`${htmlFor}-error`} role="alert" className="form-error">
          <Reason>{error}</Reason>
        </p>
      ) : null}
      {help ? (
        <p id={`${htmlFor}-help`} className="form-help">
          {help}
        </p>
      ) : null}
    </div>
  )
}

/** The aria-describedby value for a control inside a Field. */
export function describedBy(id: string, parts: { help?: boolean; error?: boolean }) {
  return (
    [parts.error ? `${id}-error` : '', parts.help ? `${id}-help` : ''].filter(Boolean).join(' ') ||
    undefined
  )
}

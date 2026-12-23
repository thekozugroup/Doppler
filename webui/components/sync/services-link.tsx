import Link from 'next/link'

import { cn } from '@/lib/utils'

/** The way to the fix, for an error that says to connect a service again. */
export function ServicesLink({ className }: { className?: string }) {
  return (
    <p className={cn('text-footnote', className)}>
      <Link href="/settings#services" className="text-link">
        Open sync services
      </Link>
    </p>
  )
}

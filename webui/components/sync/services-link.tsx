import Link from 'next/link'

import { Button } from '@/components/ui/button'

/** The way to the fix, for an error that says to connect a service again. */
export function ServicesLink({ className }: { className?: string }) {
  return (
    <Button asChild variant="secondary" size="sm" className={className}>
      <Link href="/settings#services">Open sync services</Link>
    </Button>
  )
}

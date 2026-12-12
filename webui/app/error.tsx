'use client'

import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'

/*
 * Shown in place of a page that failed to render. It sits inside the app
 * shell, so the navigation stays and the other pages can still be reached.
 */
export default function PageError({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className="page">
      <PageHeader title="This page could not be shown" />
      <div className="empty-state" role="alert">
        <p className="empty-title">Something in the page failed while it was being drawn</p>
        <p>
          Nothing was changed. Try again, or open another page from the navigation. If it keeps
          happening, the activity log may show the cause.
        </p>
        <Button variant="secondary" onClick={reset}>
          Try again
        </Button>
      </div>
    </div>
  )
}

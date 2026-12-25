import Link from 'next/link'

import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'

export const metadata = { title: 'Page not found' }

export default function NotFound() {
  return (
    <div className="page">
      <PageHeader title="Page not found" lede="This address does not match a page in Doppler." />
      <div>
        <Button asChild variant="secondary">
          <Link href="/">Open Playlists</Link>
        </Button>
      </div>
    </div>
  )
}

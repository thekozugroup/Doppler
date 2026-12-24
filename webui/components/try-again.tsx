'use client'

import * as React from 'react'

import { Button } from '@/components/ui/button'
import { restoreLostFocus } from '@/lib/focus'

/**
 * The button of a message that something could not be loaded. It says that it
 * is loading until `load` has ended, because an answer can take a minute.
 */
export function TryAgain({
  load,
  ...props
}: { load: () => Promise<unknown> } & Pick<
  React.ComponentProps<typeof Button>,
  'size' | 'className'
>) {
  const [pending, setPending] = React.useState(false)
  const press = async () => {
    setPending(true)
    try {
      await load()
    } finally {
      setPending(false)
      // The button leaves with the message.
      restoreLostFocus()
    }
  }
  return (
    <Button variant="secondary" pending={pending} onClick={() => void press()} {...props}>
      {pending ? 'Loading…' : 'Try again'}
    </Button>
  )
}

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
  const button = React.useRef<HTMLButtonElement>(null)
  // The button leaves with the message, also when another request brought the
  // content: focus goes to the content at once.
  React.useLayoutEffect(() => {
    const shown = button.current
    return () => {
      if (shown && shown === document.activeElement) restoreLostFocus()
    }
  }, [])
  const press = async () => {
    setPending(true)
    try {
      await load()
    } finally {
      setPending(false)
      // Not every browser focuses a button that is tapped.
      restoreLostFocus()
    }
  }
  return (
    <Button
      ref={button}
      variant="secondary"
      pending={pending}
      onClick={() => void press()}
      {...props}
    >
      {pending ? 'Loading…' : 'Try again'}
    </Button>
  )
}

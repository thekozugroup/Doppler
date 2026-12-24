'use client'

import * as React from 'react'
import { Toaster as Sonner, toast } from 'sonner'

import { Check, WarningCircle } from '@/components/icons'

/*
 * A toast is a dark panel in both themes. Each toast carries the class
 * `dark`, and its colours are set on it in globals.css (`.toast-flat`), not
 * through Sonner's variables: those are read on the list, outside `dark`.
 */
const FONT = { fontFamily: 'var(--font-sans)' } as React.CSSProperties

/*
 * On a short or narrow screen a toast at the bottom covers the control that
 * was just used. There it is shown at the top, under the top bar.
 */
const SMALL = '(max-height: 699.98px), (max-width: 359.98px)'
const watchSmall = (changed: () => void) => {
  const query = window.matchMedia(SMALL)
  query.addEventListener('change', changed)
  return () => query.removeEventListener('change', changed)
}

function Toaster(props: React.ComponentProps<typeof Sonner>) {
  const small = React.useSyncExternalStore(
    watchSmall,
    () => window.matchMedia(SMALL).matches,
    () => false,
  )
  // Escape puts a toast away, so one that covers something can be removed
  // from the keyboard. A dialog, menu or list that is open takes Escape itself.
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // An Escape that something else acted on (a dialog closing) is not also for the toasts.
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (
        document.querySelector(
          '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]',
        )
      )
        return
      toast.dismiss()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])
  return (
    <Sonner
      // Sonner's own theme is not used; see `.toast-flat`.
      theme="light"
      style={FONT}
      position={small ? 'top-center' : 'bottom-right'}
      // Clear of the tab bar where there is one, and of the top bar: see --toast-bottom and --toast-top in globals.css.
      // Every toast is shown whole. Stacked, a newer one would hide an error that is still to be read.
      expand
      offset={{
        top: 'var(--toast-top)',
        bottom: 'var(--toast-bottom)',
        right: 'var(--toast-side)',
      }}
      mobileOffset={{ top: 'var(--toast-top)', bottom: 'var(--toast-bottom)' }}
      // The same outline icons as every other status in the interface.
      icons={{
        success: <Check className="size-4 text-success" />,
        error: <WarningCircle className="size-4 text-destructive" />,
      }}
      toastOptions={{
        classNames: { toast: 'toast-flat dark' },
      }}
      {...props}
    />
  )
}

export { Toaster }

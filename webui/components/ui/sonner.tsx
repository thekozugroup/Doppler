'use client'

import * as React from 'react'
import { Toaster as Sonner, toast } from 'sonner'

import { Check, WarningCircle } from '@/components/icons'

/*
 * Toasts take their surface from the same tokens as every other popover.
 * Sonner styles itself from CSS variables, so the tokens are passed in as
 * those variables; class names would lose to its own stylesheet.
 */
const TOKENS = {
  '--normal-bg': 'var(--popover)',
  '--normal-text': 'var(--popover-foreground)',
  '--normal-border': 'var(--border)',
  '--border-radius': '0.75rem',
  fontFamily: 'var(--font-sans)',
} as React.CSSProperties

function Toaster(props: React.ComponentProps<typeof Sonner>) {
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
      // The variables above follow the page theme by themselves.
      theme="light"
      style={TOKENS}
      // Clear of the tab bar where there is one: see --toast-bottom in globals.css.
      // Every toast is shown whole. Stacked, a newer one would hide an error that is still to be read.
      expand
      offset={{ bottom: 'var(--toast-bottom)' }}
      mobileOffset={{ bottom: 'var(--toast-bottom)' }}
      // The same outline icons as every other status in the interface.
      icons={{
        success: <Check className="size-4 text-success" />,
        error: <WarningCircle className="size-4 text-destructive" />,
      }}
      toastOptions={{
        classNames: { toast: 'toast-flat' },
      }}
      {...props}
    />
  )
}

export { Toaster }

'use client'

import * as React from 'react'
import { Toaster as Sonner } from 'sonner'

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
  return (
    <Sonner
      // The variables above follow the page theme by themselves.
      theme="light"
      style={TOKENS}
      // Clear of the tab bar that sits at the bottom of narrower windows.
      offset={{ bottom: '5rem' }}
      mobileOffset={{ bottom: 'calc(4.5rem + env(safe-area-inset-bottom))' }}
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

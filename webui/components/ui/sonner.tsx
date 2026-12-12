'use client'

import * as React from 'react'
import { Toaster as Sonner } from 'sonner'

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
      toastOptions={{
        classNames: {
          toast: 'toast-flat',
          description: 'toast-description',
        },
      }}
      {...props}
    />
  )
}

export { Toaster }

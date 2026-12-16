'use client'

import * as React from 'react'

import { Computer, HalfMoon, SunLight } from '@/components/icons'
import { THEME_COLORS } from '@/components/theme-script'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

type ThemeMode = 'light' | 'dark' | 'system'

const MODES: { value: ThemeMode; label: string; icon: typeof SunLight }[] = [
  { value: 'system', label: 'Match device', icon: Computer },
  { value: 'light', label: 'Light', icon: SunLight },
  { value: 'dark', label: 'Dark', icon: HalfMoon },
]

function resolve(mode: ThemeMode): 'light' | 'dark' {
  if (mode !== 'system') return mode
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function apply(mode: ThemeMode) {
  const dark = resolve(mode) === 'dark'
  document.documentElement.classList.toggle('dark', dark)
  // Tells the browser to draw native form controls and scrollbars to match.
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
  // The browser's own chrome (the status bar on a phone) follows the theme chosen here.
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', THEME_COLORS[dark ? 'dark' : 'light'])
}

export function ThemeToggle() {
  // Starts as null so the first render matches what ThemeScript already put on
  // <html>; committing to a value before hydration would cause a mismatch.
  const [mode, setMode] = React.useState<ThemeMode | null>(null)

  React.useEffect(() => {
    const stored = localStorage.getItem('theme-mode') as ThemeMode | null
    setMode(stored === 'light' || stored === 'dark' || stored === 'system' ? stored : 'system')
  }, [])

  React.useEffect(() => {
    if (mode === null) return
    localStorage.setItem('theme-mode', mode)
    apply(mode)

    if (mode !== 'system') return
    // Follow the OS while it is the chosen source of truth.
    const query = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => apply('system')
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [mode])

  const index = Math.max(
    0,
    MODES.findIndex((m) => m.value === mode),
  )
  const active = MODES[index]
  const next = MODES[(index + 1) % MODES.length]
  const Icon = active.icon

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setMode(next.value)}
          aria-label={`Appearance: ${active.label}. Switch to ${next.label}.`}
        >
          {/* Keyed, so the icon that replaces another arrives with the swap animation. */}
          <span
            key={active.value}
            className={mode === null ? 'inline-flex' : 'icon-swap inline-flex'}
          >
            <Icon />
          </span>
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="end" sideOffset={14}>
        Appearance: {active.label}
      </TooltipContent>
    </Tooltip>
  )
}

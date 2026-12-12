'use client'

import * as React from 'react'
import * as SelectPrimitive from '@radix-ui/react-select'

import { Check, NavArrowDown } from '@/components/icons'
import { cn } from '@/lib/utils'

const Select = SelectPrimitive.Root
const SelectValue = SelectPrimitive.Value

/** The keys that open a list: these, and any character typed to jump to an option. */
const OPENING_KEYS = new Set(['Enter', ' ', 'ArrowUp', 'ArrowDown'])

function SelectTrigger({
  className,
  children,
  busy,
  onClick,
  onPointerDown,
  onKeyDown,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Trigger> & {
  /**
   * Held while something else is running. Unlike `disabled`, the trigger keeps
   * keyboard focus; it does not open until the work is done.
   */
  busy?: boolean
}) {
  // Radix skips its own handler when the event was already cancelled.
  const hold = (event: React.SyntheticEvent) => {
    if (busy) event.preventDefault()
  }
  return (
    <SelectPrimitive.Trigger
      {...props}
      aria-disabled={busy || undefined}
      onClick={(event) => {
        onClick?.(event)
        hold(event)
      }}
      onPointerDown={(event) => {
        onPointerDown?.(event)
        hold(event)
      }}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        // Browser shortcuts and keys that scroll the page are left alone.
        const typed = event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey
        if (OPENING_KEYS.has(event.key) || typed) hold(event)
      }}
      className={cn(
        'aria-disabled:cursor-not-allowed aria-disabled:opacity-50',
        'flex h-10 w-full pointer-coarse:h-11 items-center justify-between gap-2 rounded-lg border border-input bg-transparent px-3 text-base md:text-subhead',
        'transition-colors hover:border-foreground data-[placeholder]:text-muted-foreground',
        'disabled:cursor-not-allowed disabled:opacity-50 [&>span]:truncate',
        className,
      )}
    >
      {children}
      <SelectPrimitive.Icon asChild>
        <NavArrowDown className="size-4 text-muted-foreground" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  )
}

function SelectContent({
  className,
  children,
  position = 'popper',
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Content>) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        position={position}
        sideOffset={6}
        className={cn(
          // Never wider than the window: long options wrap instead of running off a phone.
          'relative z-50 max-h-(--radix-select-content-available-height) max-w-(--radix-select-content-available-width) min-w-(--radix-select-trigger-width) overflow-hidden rounded-xl border bg-popover text-popover-foreground',
          'duration-150 ease-standard data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0',
          className,
        )}
        {...props}
      >
        <SelectPrimitive.Viewport className="p-1">{children}</SelectPrimitive.Viewport>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  )
}

function SelectItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item
      className={cn(
        'relative flex min-h-9 w-full cursor-default items-center rounded-lg py-1.5 pr-8 pl-2.5 text-subhead outline-none select-none',
        'data-[highlighted]:bg-foreground data-[highlighted]:text-background data-[highlighted]:[&_span]:text-background data-[disabled]:pointer-events-none data-[disabled]:opacity-50 pointer-coarse:min-h-11',
        className,
      )}
      {...props}
    >
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      <span className="absolute right-2.5 flex size-4 items-center justify-center">
        <SelectPrimitive.ItemIndicator>
          <Check className="size-4" />
        </SelectPrimitive.ItemIndicator>
      </span>
    </SelectPrimitive.Item>
  )
}

export { Select, SelectValue, SelectTrigger, SelectContent, SelectItem }

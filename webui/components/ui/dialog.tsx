'use client'

import * as React from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'

import { Xmark } from '@/components/icons'
import { focusContent } from '@/lib/focus'
import { cn } from '@/lib/utils'

const Dialog = DialogPrimitive.Root
const DialogTrigger = DialogPrimitive.Trigger
const DialogClose = DialogPrimitive.Close

/**
 * The control to return focus to. A menu item is gone by the time the dialog
 * closes, so its menu's trigger is used.
 */
function findOpener(): HTMLElement | null {
  const active = document.activeElement
  if (!(active instanceof HTMLElement) || active === document.body) return null
  const menu = active.closest('[role="menu"]')
  const trigger = menu?.getAttribute('aria-labelledby')
  return (trigger && document.getElementById(trigger)) || active
}

/**
 * Remembers what had focus when the dialog opened. It is rendered inside the
 * dialog's content, so it mounts when the dialog opens and not with the page,
 * and its layout effect runs before focus is moved into the dialog.
 */
function RememberOpener({ store }: { store: React.RefObject<HTMLElement | null> }) {
  React.useLayoutEffect(() => {
    store.current = findOpener()
  }, [store])
  return null
}

function DialogContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content>) {
  const ref = React.useRef<HTMLDivElement>(null)
  // Dialogs opened from state have no trigger for focus to return to, so the
  // control that had focus when this one opened is remembered instead.
  const opener = React.useRef<HTMLElement | null>(null)
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-overlay data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
      <DialogPrimitive.Content
        ref={ref}
        // Focus lands on the dialog itself, not its first control: a ring on
        // the close button or the first option reads as a selection.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          ref.current?.focus()
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          // The opener may have been removed by what the dialog did.
          if (opener.current?.isConnected) opener.current.focus()
          else focusContent()
        }}
        // Escape closes one layer at a time. With a list or menu open inside
        // the dialog, it closes that and leaves the dialog alone.
        onEscapeKeyDown={(event) => {
          // A list that is animating closed no longer counts.
          if (
            document.querySelector(
              '[role="listbox"][data-state="open"], [role="menu"][data-state="open"]',
            )
          )
            event.preventDefault()
        }}
        className={cn(
          'fixed top-1/2 left-1/2 z-50 grid max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 gap-5',
          'overflow-y-auto overscroll-contain rounded-3xl border outline-none bg-popover p-5 text-popover-foreground sm:p-6',
          'duration-200 ease-standard data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-[0.98]',
          'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.98]',
          className,
        )}
        {...props}
      >
        <RememberOpener store={opener} />
        {children}
        <DialogPrimitive.Close
          aria-label="Close"
          className="absolute top-3 right-3 grid size-9 place-items-center rounded-full text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground pointer-coarse:size-11"
        >
          <Xmark className="size-4.5" />
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div className={cn('flex flex-col gap-1.5', className)} {...props} />
}

function DialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      // Stays in view while a long dialog scrolls under it, so the way to
      // finish is never below the fold. The margins cancel the dialog's padding.
      className={cn(
        'sticky bottom-0 z-10 -mx-5 -mb-5 flex flex-col-reverse gap-2 border-t bg-popover px-5 py-4 sm:-mx-6 sm:-mb-6 sm:flex-row sm:justify-end sm:px-6',
        className,
      )}
      {...props}
    />
  )
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  // Room on the right so a long title never runs under the close button.
  return <DialogPrimitive.Title className={cn('pr-10 text-title3', className)} {...props} />
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      className={cn('text-subhead text-pretty text-muted-foreground', className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogTrigger,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
}

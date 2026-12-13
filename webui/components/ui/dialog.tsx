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
  busy,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  /** A request is running and the dialog stays open until it is answered. */
  busy?: boolean
}) {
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
        // Focus that wraps from the last control back to the first is moved
        // without scrolling, which can leave the focused control outside the
        // part of the dialog that is in view.
        onFocus={(event) => {
          if (event.target !== event.currentTarget)
            event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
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
          // A column: the header and the footer keep their place, and the part
          // between them scrolls. That part is a DialogBody, or the list of a
          // Review or Compare dialog (`.review-scroll`).
          'dialog fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-1rem)] lg:max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col gap-5',
          'overflow-hidden rounded-lg outline-none bg-popover p-5 text-popover-foreground sm:p-6',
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
          // Closing waits for a request that is running, and the button shows that it does.
          aria-disabled={busy || undefined}
          className="dialog-close aria-disabled:opacity-50 absolute top-3.5 right-3.5 grid size-8 place-items-center rounded-sm text-muted-foreground transition-colors duration-150 hover:bg-accent hover:text-foreground pointer-coarse:size-11"
        >
          <Xmark className="size-4.5" />
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div className={cn('dialog-header flex flex-col gap-1.5', className)} {...props} />
}

/**
 * The part of a dialog that scrolls when it is taller than the window. The
 * footer sits outside it, so the way to finish is always in view and never
 * covers a control. The padding leaves room for focus rings at the edges.
 */
function DialogBody({ className, ...props }: React.ComponentProps<'div'>) {
  return <div className={cn('dialog-body', className)} {...props} />
}

/** The dialog's actions, in a row that wraps. A `<p>` inside it is a note for them. */
function DialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return <div className={cn('dialog-footer', className)} {...props} />
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  // Room on the right so a long title never runs under the close button.
  return (
    <DialogPrimitive.Title
      className={cn('pr-10 text-title3 text-wrap wrap-anywhere', className)}
      {...props}
    />
  )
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
  DialogBody,
  DialogFooter,
  DialogTitle,
  DialogDescription,
}

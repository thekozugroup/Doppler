'use client'

import * as React from 'react'
import { createPortal } from 'react-dom'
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

/** Where a dialog returns focus: the control that opened it, and failing that the next one to try. */
interface Opener {
  first: HTMLElement | null
  /**
   * For a dialog opened from inside another, the control that opened that
   * one. The first choice is then a button in a dialog that may be gone.
   */
  outer: HTMLElement | null
}

/** The dialogs that are open, outermost first. */
const openDialogs: Opener[] = []
/** The dialog that closed last, and when: one dialog can take the place of another in a single update. */
let lastClosed: { opener: Opener; at: number } | null = null

/**
 * Remembers what had focus when the dialog opened. It is rendered inside the
 * dialog's content, so it mounts when the dialog opens and not with the page,
 * and its layout effect runs before focus is moved into the dialog.
 */
function RememberOpener({ store }: { store: React.RefObject<Opener> }) {
  React.useLayoutEffect(() => {
    const below =
      openDialogs[openDialogs.length - 1] ??
      // A dialog that replaced another: the one it replaced was closed in this same update.
      (lastClosed && performance.now() - lastClosed.at < 100 ? lastClosed.opener : null)
    const outer = [below?.first, below?.outer].find((element) => element?.isConnected) ?? null
    // Nothing has focus when the control that opened this went with the dialog it was in.
    const mine: Opener = { first: findOpener() ?? outer, outer }
    store.current = mine
    openDialogs.push(mine)
    return () => {
      openDialogs.splice(openDialogs.indexOf(mine), 1)
      lastClosed = { opener: mine, at: performance.now() }
    }
  }, [store])
  return null
}

/** A phone-width window: the same limit as the `sm` breakpoint. */
const NARROW = '(max-width: 39.99rem)'
function useNarrow() {
  return React.useSyncExternalStore(
    (changed) => {
      const query = window.matchMedia(NARROW)
      query.addEventListener('change', changed)
      return () => query.removeEventListener('change', changed)
    },
    () => window.matchMedia(NARROW).matches,
    () => false,
  )
}

/**
 * On a phone the description is shown at the top of the part that scrolls, so
 * the header is the title alone and the fields get the height. This is the
 * place in the body it is moved to, when the dialog has a body.
 */
const LedeSlot = React.createContext<{
  slot: HTMLElement | null
  setSlot(element: HTMLElement | null): void
} | null>(null)

function DialogContent({
  className,
  children,
  busy,
  openFocus,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  /** A request is running and the dialog stays open until it is answered. */
  busy?: boolean
  /**
   * The field that takes focus when the dialog opens, on a device with a mouse
   * or trackpad. On a touch screen focus stays on the dialog, so the keyboard
   * does not open over it. On either, the field is scrolled into view.
   */
  openFocus?: () => HTMLElement | null
}) {
  const ref = React.useRef<HTMLDivElement>(null)
  // Dialogs opened from state have no trigger for focus to return to, so the
  // control that had focus when this one opened is remembered instead.
  const opener = React.useRef<Opener>({ first: null, outer: null })
  const [slot, setSlot] = React.useState<HTMLElement | null>(null)
  const lede = React.useMemo(() => ({ slot, setSlot }), [slot])
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-overlay data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
      <DialogPrimitive.Content
        ref={ref}
        // Focus lands on the dialog itself, not its first control: a ring on
        // the close button or the first option reads as a selection. A dialog
        // that is one field to type in can name it with `openFocus`.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          const field = openFocus?.()
          const typed = window.matchMedia('(hover: hover)').matches
          ;((typed && field) || ref.current)?.focus({ preventScroll: true })
          // Only the part that scrolls is moved: the body, so that the title
          // stays in place, or the whole dialog in a short window.
          if (!field || !ref.current) return
          const body = field.closest('.dialog-body')
          const moved = body && body.scrollHeight > body.clientHeight + 1 ? body : ref.current
          const middle = (element: Element) => {
            const { top, height } = element.getBoundingClientRect()
            return top + height / 2
          }
          moved.scrollTop += middle(field) - middle(moved)
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          // The opener may have been removed by what the dialog did, or have
          // been in a dialog this one replaced.
          const { first, outer } = opener.current
          const back = [first, outer].find((element) => element?.isConnected)
          if (back) back.focus()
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
          // A field with the browser's own suggestions marks itself while they
          // may be open. This runs before the field's own key handler, which
          // clears the mark, so the next Escape closes the dialog.
          const field = event.target
          const suggesting = field instanceof HTMLInputElement && field.dataset.listOpen === 'true'
          // A list that is animating closed no longer counts.
          if (
            suggesting ||
            document.querySelector(
              '[role="listbox"][data-state="open"], [role="menu"][data-state="open"]',
            )
          )
            event.preventDefault()
        }}
        className={cn(
          // A column: the header and the footer keep their place, and the part
          // between them scrolls. That part is a DialogBody.
          'dialog fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-1rem)] lg:max-h-[min(calc(100dvh-2rem),52rem)] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 flex-col gap-5',
          'overflow-hidden rounded-lg outline-none bg-popover p-5 text-popover-foreground sm:p-6',
          'duration-200 ease-standard data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-[0.98]',
          'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.98]',
          className,
        )}
        {...props}
      >
        <RememberOpener store={opener} />
        <LedeSlot.Provider value={lede}>{children}</LedeSlot.Provider>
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
function DialogBody({ className, children, ...props }: React.ComponentProps<'div'>) {
  const lede = React.useContext(LedeSlot)
  const narrow = useNarrow()
  return (
    <div className={cn('dialog-body', className)} {...props}>
      {narrow && lede ? <div ref={lede.setSlot} className="dialog-lede" /> : null}
      {children}
    </div>
  )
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
  const lede = React.useContext(LedeSlot)
  const narrow = useNarrow()
  const description = (
    <DialogPrimitive.Description
      className={cn('text-subhead text-pretty text-muted-foreground', className)}
      {...props}
    />
  )
  // It keeps its id wherever it is drawn, so the dialog is still described by it.
  return narrow && lede?.slot ? createPortal(description, lede.slot) : description
}

/**
 * What a form in a dialog failed with. It can be below the part that is in
 * view, so it is scrolled to when it appears: a button that was pressed is
 * seen to have done something. Give it a `key` that changes when it should be
 * shown again, or remove it while the form is sent.
 */
function DialogError({ className, ...props }: React.ComponentProps<'div'>) {
  const ref = React.useRef<HTMLDivElement>(null)
  // In braces: some browsers return a promise here, which React would take for a clean-up function.
  React.useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest' })
  }, [])
  return <div ref={ref} role="alert" className={cn('scroll-mb-5', className)} {...props} />
}

export {
  Dialog,
  DialogTrigger,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogBody,
  DialogError,
  DialogFooter,
  DialogTitle,
  DialogDescription,
}

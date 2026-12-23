import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'

import { Spinner } from '@/components/icons'
import { cn } from '@/lib/utils'

/*
 * Buttons are small rectangles with a spaced, upper-case label. The label is
 * written in sentence case in the source and transformed here, so screen
 * readers and translators get ordinary words.
 *
 * One filled button per screen: `default` is the main action, `secondary` is
 * everything beside it, `ghost` is for actions inside rows and toolbars.
 * On touch screens every button is at least 44px tall.
 *
 * While a request is running, use `busy` (or `pending` on the button that
 * started it) and not `disabled`: a disabled button loses keyboard focus, so
 * the person who pressed it would be dropped at the top of the page.
 */
const buttonVariants = cva(
  [
    'inline-flex shrink-0 items-center justify-center gap-2 rounded-sm whitespace-nowrap select-none',
    'text-[0.75rem] leading-none font-normal tracking-[0.07em] uppercase',
    'transition-[color,background-color,transform] duration-150 ease-standard active:scale-[0.97]',
    'disabled:pointer-events-none disabled:opacity-45 aria-disabled:pointer-events-none aria-disabled:opacity-45',
    // A button showing its own spinner stays at full strength; only held ones dim.
    'aria-busy:aria-disabled:opacity-100',
    '[&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
    'pointer-coarse:min-h-11',
  ],
  {
    variants: {
      variant: {
        // Held, the main action is a grey button with readable words, not a faded one:
        // it is the button a person looks for, and the note beside it says why it waits.
        default:
          'bg-primary text-primary-foreground hover:bg-primary-hover aria-disabled:not-aria-busy:bg-secondary aria-disabled:not-aria-busy:text-muted-foreground aria-disabled:not-aria-busy:opacity-100',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary-hover',
        ghost: 'text-foreground hover:bg-accent',
        destructive: 'bg-destructive-fill text-destructive-foreground hover:opacity-90',
        link: 'rounded-none text-[length:inherit] font-normal tracking-normal normal-case underline underline-offset-4 active:scale-100 pointer-coarse:min-h-0',
      },
      size: {
        default: 'h-8 px-3.5',
        sm: 'h-8 px-3',
        // The height of a text field, for a button that sits beside one.
        field: 'h-11 rounded-md px-[1.125rem]',
        // A link in a sentence takes no box of its own.
        none: '',
        icon: 'size-8 pointer-coarse:size-11',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
)

interface ButtonProps extends React.ComponentProps<'button'>, VariantProps<typeof buttonVariants> {
  asChild?: boolean
  /** Something is in progress: the button cannot be pressed but keeps focus. */
  busy?: boolean
  /** This button's own action is in progress. Shows a spinner; implies `busy`. */
  pending?: boolean
}

function Button({
  className,
  variant,
  size,
  asChild = false,
  type,
  busy,
  pending,
  onClick,
  children,
  ...props
}: ButtonProps) {
  const inactive = busy || pending
  const classes = cn(
    buttonVariants({ variant, size: variant === 'link' ? 'none' : size }),
    className,
  )
  // A link styled as a button: the child element is the control, and it gets
  // exactly one child to merge with.
  if (asChild) {
    return (
      <Slot
        className={classes}
        data-variant={variant ?? 'default'}
        aria-disabled={inactive || undefined}
        {...props}
      >
        {children}
      </Slot>
    )
  }
  return (
    <button
      // A bare <button> inside a form submits it. Only buttons that say so do.
      type={type ?? 'button'}
      className={classes}
      data-variant={variant ?? 'default'}
      aria-disabled={inactive || undefined}
      aria-busy={pending || undefined}
      onClick={
        inactive ? (event: React.MouseEvent<HTMLButtonElement>) => event.preventDefault() : onClick
      }
      {...props}
    >
      {pending ? (
        <span className="icon-swap inline-flex">
          <Spinner />
        </span>
      ) : null}
      {children}
    </button>
  )
}

export { Button }

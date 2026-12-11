import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '@/lib/utils'

/*
 * Buttons are pills with a small, spaced, upper-case label. The label is
 * written in sentence case in the source and transformed here, so screen
 * readers and translators get ordinary words.
 *
 * One filled button per screen: `default` is the main action, `secondary` is
 * everything beside it, `ghost` is for actions inside rows and toolbars.
 * On touch screens every button is at least 44px tall.
 */
const buttonVariants = cva(
  [
    'inline-flex shrink-0 items-center justify-center gap-2 rounded-full whitespace-nowrap select-none',
    'text-[0.75rem] leading-none font-medium tracking-[0.07em] uppercase',
    'transition-[color,background-color,border-color,transform] duration-150 ease-standard active:scale-[0.97]',
    'disabled:pointer-events-none disabled:opacity-45 aria-disabled:pointer-events-none aria-disabled:opacity-45',
    '[&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
    'pointer-coarse:min-h-11',
  ],
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary-hover',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary-hover',
        outline: 'border border-input bg-transparent text-foreground hover:bg-accent',
        ghost: 'text-foreground hover:bg-accent',
        destructive: 'bg-destructive text-destructive-foreground hover:opacity-90',
        link: 'h-auto min-h-0 rounded-none p-0 text-[length:inherit] font-normal tracking-normal normal-case underline underline-offset-4 active:scale-100 pointer-coarse:min-h-0',
      },
      size: {
        default: 'h-9 px-4',
        sm: 'h-8 px-3.5',
        lg: 'h-11 px-6',
        icon: 'size-9 pointer-coarse:size-11',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
)

export interface ButtonProps
  extends React.ComponentProps<'button'>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean
}

function Button({ className, variant, size, asChild = false, type, ...props }: ButtonProps) {
  const Comp = asChild ? Slot : 'button'
  return (
    <Comp
      // A bare <button> inside a form submits it. Only buttons that say so do.
      type={asChild ? undefined : (type ?? 'button')}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  )
}

export { Button, buttonVariants }

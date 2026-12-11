'use client'

import * as React from 'react'
import * as SwitchPrimitive from '@radix-ui/react-switch'

import { cn } from '@/lib/utils'

function Switch({ className, ...props }: React.ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      className={cn(
        // The hit area is larger than the track on touch screens.
        'peer relative inline-flex h-6 w-10 shrink-0 items-center rounded-full border border-input bg-transparent',
        'transition-colors duration-150 ease-standard data-[state=checked]:border-foreground data-[state=checked]:bg-foreground',
        'disabled:cursor-not-allowed disabled:opacity-50',
        'pointer-coarse:after:absolute pointer-coarse:after:-inset-2.5',
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        className={cn(
          'pointer-events-none block size-4 translate-x-[3px] rounded-full bg-muted-foreground',
          'transition-transform duration-150 ease-standard',
          'data-[state=checked]:translate-x-[19px] data-[state=checked]:bg-background',
        )}
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }

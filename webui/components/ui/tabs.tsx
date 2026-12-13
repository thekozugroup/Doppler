'use client'

import * as React from 'react'
import * as TabsPrimitive from '@radix-ui/react-tabs'

import { cn } from '@/lib/utils'

const Tabs = TabsPrimitive.Root

/* Underlined tabs: the selected one is marked by a line and full-strength text. */
function TabsList({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List className={cn('flex items-center gap-6 border-b', className)} {...props} />
  )
}

function TabsTrigger({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      className={cn(
        '-mx-1 -mb-px inline-flex h-10 items-center border-b-2 px-1 -outline-offset-2 border-transparent text-callout whitespace-nowrap text-muted-foreground',
        'transition-colors duration-150 hover:text-foreground',
        'data-[state=active]:border-foreground data-[state=active]:text-foreground',
        'disabled:pointer-events-none disabled:opacity-50 pointer-coarse:h-11',
        className,
      )}
      {...props}
    />
  )
}

function TabsContent({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return <TabsPrimitive.Content className={cn('mt-3', className)} {...props} />
}

export { Tabs, TabsList, TabsTrigger, TabsContent }

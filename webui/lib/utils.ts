import { type ClassValue, clsx } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// The type ramp uses role names. Without telling tailwind-merge they are font
// sizes it reads `text-title1` as a colour and drops it next to a real one.
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [
        {
          text: ['title1', 'title3', 'callout', 'subhead', 'footnote', 'caption', 'caption2'],
        },
      ],
    },
  },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/** The text of whatever was thrown, for the `detail` of an error answer and for logs. */
export const errorDetail = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

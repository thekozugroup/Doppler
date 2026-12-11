import { type ClassValue, clsx } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// The type ramp uses role names. Without telling tailwind-merge they are font
// sizes it reads `text-headline` as a colour and drops it next to a real one.
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [
        {
          text: [
            'large-title', 'title1', 'title2', 'title3', 'headline', 'body',
            'callout', 'subhead', 'footnote', 'caption', 'caption2',
          ],
        },
      ],
    },
  },
})

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

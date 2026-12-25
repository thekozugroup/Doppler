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

/** Raw parse and file errors may contain credentials, paths or a piece of a request. */
export function errorDetail(error: unknown): string | undefined {
  if (error instanceof SyntaxError) return 'Invalid JSON.'
  const code = error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined
  return code && ['EACCES', 'EPERM', 'EIO', 'EROFS', 'ENOSPC', 'ENOENT'].includes(code)
    ? code
    : undefined
}

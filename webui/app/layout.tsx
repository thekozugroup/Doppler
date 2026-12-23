import type { Metadata, Viewport } from 'next'
import localFont from 'next/font/local'
import { AppShell } from '@/components/app-shell'
import { ThemeScript } from '@/components/theme-script'
import { Toaster } from '@/components/ui/sonner'
import './globals.css'

/*
 * The body face is on every screen, so it is preloaded: the browser fetches it
 * with the page instead of after the stylesheet. next/font also writes a
 * fallback face with Open Runde's metrics, so the text keeps its size and line
 * breaks when the font arrives.
 */
const openRunde = localFont({
  src: '../node_modules/@fontsource/open-runde/files/open-runde-latin-400-normal.woff2',
  weight: '400',
  style: 'normal',
  display: 'swap',
  variable: '--font-open-runde',
  preload: true,
})

/* The heading face is in the first line of every page, so it is preloaded too. */
const lexendExa = localFont({
  src: '../node_modules/@fontsource-variable/lexend-exa/files/lexend-exa-latin-wght-normal.woff2',
  weight: '100 900',
  style: 'normal',
  display: 'swap',
  variable: '--font-lexend-exa',
  preload: true,
})

export const metadata: Metadata = {
  title: {
    default: 'Gamdl',
    template: '%s · Gamdl',
  },
  description:
    'Keep your playlists in step across Apple Music, YouTube Music and your local library.',
  applicationName: 'Gamdl',
  // The UI is entirely private state behind an optional token; nothing here
  // belongs in a search index.
  robots: { index: false, follow: false },
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`${openRunde.variable} ${lexendExa.variable}`}
      suppressHydrationWarning
    >
      <head>
        <ThemeScript />
      </head>
      <body>
        {/*
          First tab stop on every route, so keyboard users can pass the
          navigation in one press.
        */}
        <a
          href="#content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-sm focus:bg-primary focus:px-4 focus:py-2 focus:text-primary-foreground"
        >
          Skip to content
        </a>
        <AppShell>{children}</AppShell>
        <Toaster />
      </body>
    </html>
  )
}

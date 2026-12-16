/*
 * Opening a playlist grows its cover from the card into the head of its page,
 * and going back shrinks it into the card again, so the eye keeps hold of the
 * same object. This uses the browser's view transitions: the cover on both
 * pages carries the same transition name, and the navigation happens inside
 * one transition. Where the browser has none, or the person asked for less
 * motion, the navigation is simply immediate.
 */
const NAME = 'playlist-art'

/** The page being navigated to calls `arrived` once its cover is in the document. */
let waiting: (() => void) | null = null
/** The card last opened, so going back knows which cover to shrink into. */
let lastHref = ''

type WithTransitions = Document & {
  startViewTransition?: (update: () => Promise<void>) => unknown
}

const covers = () => document.querySelectorAll<HTMLElement>('[data-morph]')

/** Give the transition name to one cover and take it from every other. */
function mark(href: string) {
  for (const cover of covers())
    cover.style.viewTransitionName = cover.dataset.morph === href ? NAME : ''
}

/**
 * Navigate with the cover morphing. `href` names the card's cover on the
 * Playlists page; `go` does the navigation. Returns false when the browser
 * should follow the link by itself.
 */
export function morphTo(href: string, go: () => void): boolean {
  const start = (document as WithTransitions).startViewTransition
  if (!start || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false
  // Going back passes no card: the one opened last is kept.
  if (href) {
    lastHref = href
    mark(href)
  }
  start.call(document, () => {
    const done = new Promise<void>((resolve) => {
      waiting = resolve
      // A page that never arrives must not hold the screen.
      setTimeout(resolve, 700)
    })
    go()
    return done
  })
  return true
}

/** Called by a page once it has rendered: names the cover to land on and lets the transition run. */
export function arrived() {
  // On the Playlists page, the card that was opened last; on a playlist's page, its head.
  mark(lastHref)
  for (const cover of document.querySelectorAll<HTMLElement>('[data-morph="head"]'))
    cover.style.viewTransitionName = NAME
  waiting?.()
  waiting = null
}

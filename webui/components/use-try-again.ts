import * as React from 'react'

/**
 * For the Try again button of a list of tracks. It leaves with the message when
 * the tracks could be read, so focus then goes to the heading of the list.
 */
export function useTryAgain(load: () => Promise<void>, loading: boolean, error: string) {
  const asked = React.useRef(false)
  React.useEffect(() => {
    if (loading || !asked.current) return
    asked.current = false
    if (!error && document.activeElement === document.body)
      document.getElementById('tracks-title')?.focus({ preventScroll: true })
  }, [loading, error])
  return () => {
    asked.current = true
    void load()
  }
}

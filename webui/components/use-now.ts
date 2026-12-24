'use client'

import * as React from 'react'

/**
 * The time, read again every minute while the tab is visible and as it
 * becomes visible. For what a page says about age: changes that pass 30
 * minutes while the page is open stop reading as ready to apply.
 */
export function useNow(every = 60_000): number {
  const [now, setNow] = React.useState(() => Date.now())
  React.useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined
    const sync = () => {
      clearInterval(timer)
      timer = undefined
      if (document.visibilityState !== 'visible') return
      setNow(Date.now())
      timer = setInterval(() => setNow(Date.now()), every)
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [every])
  return now
}

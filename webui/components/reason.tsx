'use client'

import * as React from 'react'

import { isReachable, onReachable, reasonNow } from '@/lib/api'
import { restoreLostFocus } from '@/lib/focus'

/** Whether the web UI answered the last request. */
export const useReachable = () => React.useSyncExternalStore(onReachable, isReachable, () => true)

/**
 * The words of why something failed. That the web UI cannot be reached is not
 * said any longer once it answers.
 */
export function Reason({ children }: { children: string }) {
  return <>{reasonNow(children, useReachable())}</>
}

const LOAD_AGAIN_MS = 10_000

/**
 * Loads what could not be read as soon as the web UI answers again. A proxy can
 * answer for it with an error, so it is tried until it works. One try starts
 * after the last has ended: a proxy can take a minute to give up.
 */
export function useLoadAgain(load: () => Promise<unknown>, error: string) {
  const answers = useReachable()
  const failed = Boolean(error)
  React.useEffect(() => {
    if (!answers || !failed) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    const attempt = async () => {
      // A Try again button that has focus leaves with the message.
      const focused = document.activeElement !== document.body
      await load()
      if (focused) restoreLostFocus()
      if (!stopped) timer = setTimeout(() => void attempt(), LOAD_AGAIN_MS)
    }
    void attempt()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [answers, failed, load])
}

const READ_AGAIN_MS = 5000

/**
 * For a save that got no answer. `read` finds out what was stored, once the web
 * UI answers, and returns whether that worked: until then it is tried again.
 * Call the returned function when such a save has ended.
 */
export function useReadBack(read: () => Promise<boolean>) {
  const answers = useReachable()
  // The number of the last request for it. Zero when there is nothing to find out.
  const [asked, setAsked] = React.useState(0)
  const latest = React.useRef(read)
  React.useEffect(() => {
    latest.current = read
  })
  React.useEffect(() => {
    if (!answers || !asked) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    const attempt = async () => {
      const done = await latest.current()
      if (!done && !stopped) timer = setTimeout(() => void attempt(), READ_AGAIN_MS)
    }
    void attempt()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [answers, asked])
  return React.useCallback(() => setAsked((count) => count + 1), [])
}

'use client'

import * as React from 'react'

import { isReachable, onReachable, reasonNow } from '@/lib/api'

/** Whether the web UI answered the last request. */
export const useReachable = () => React.useSyncExternalStore(onReachable, isReachable, () => true)

/**
 * The words of why something failed. That the web UI cannot be reached is not
 * said any longer once it answers.
 */
export function Reason({ children }: { children: string }) {
  return <>{reasonNow(children, useReachable())}</>
}

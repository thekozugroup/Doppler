import { toast } from 'sonner'

/** How long an error toast stays: longer than the default, to be read and acted on. */
export const ERROR_TOAST_MS = 10_000

/** A failure that is not about one control on the page. */
export const notifyError = (text: string) => toast.error(text, { duration: ERROR_TOAST_MS })

/** What an action did. More than one sentence gets the time an error gets. */
export const notifySuccess = (text: string) =>
  toast.success(text, /[.?!] \S/.test(text) ? { duration: ERROR_TOAST_MS } : undefined)

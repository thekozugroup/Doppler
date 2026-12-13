import { toast } from 'sonner'

/**
 * A toast for something that failed. It stays longer than a confirmation,
 * because it has to be read and usually acted on.
 */
export const notifyError = (text: string) => toast.error(text, { duration: 10_000 })

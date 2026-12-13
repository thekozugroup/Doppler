/**
 * Whether the reason stored for a pair came from applying changes, not from
 * checking it. A failed apply leaves its reason on the saved changes, and
 * sometimes copies it to the pair as well; a failed check stores it on the
 * pair only.
 */
export function applyFailed(
  pair: { error?: string | null },
  plan: { state?: string; error?: string | null } | undefined,
): boolean {
  if (!plan?.error || plan.state === 'pending') return false
  return !pair.error || pair.error === plan.error
}

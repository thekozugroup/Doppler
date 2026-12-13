/**
 * Picks the next item of a queue of ids that is still present.
 *
 * Ids no longer present (the thing was removed meanwhile) are dropped. The
 * rest keep their order, so each waiting item gets its turn.
 */
export function nextQueued(
  queue: readonly string[],
  present: ReadonlySet<string>,
): { next: string | undefined; rest: string[] } {
  const [next, ...rest] = queue.filter((id) => present.has(id))
  return { next, rest }
}

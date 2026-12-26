/**
 * A saved meeting was deleted or marked confidential: stores holding text made from meetings drop it at once.
 * `everything` is "Delete all my data": nothing in them is kept.
 */
type Listener = (everything: boolean) => Promise<void>

const listeners = new Set<Listener>()
let count = 0

/** How many withdrawals this run has seen: work started before one must not save what it read. */
export const meetingWithdrawals = (): number => count

export function onMeetingWithdrawn(listener: Listener): void {
  listeners.add(listener)
}

/** False when a store could not remove what it holds. */
export async function meetingWithdrawn(everything = false): Promise<boolean> {
  count++
  const done = await Promise.allSettled([...listeners].map((listener) => listener(everything)))
  return done.every((result) => result.status === 'fulfilled')
}

/**
 * A summary still being written when its meeting is left is not cancelled: the stream runs on beside the next
 * meeting, and the meeting's own exit save claims it and writes it into that meeting's file when it ends.
 */
export interface FinishedRecap {
  text: string
  complete: boolean
}

const unclaimed = new Map<string, { done: Promise<FinishedRecap>; abort: () => void }>()

/** One answer hook's runs that carry on: its own stream listeners feed them, by run id. */
export function keptRecaps(cancel: (id: string) => void) {
  const running = new Map<string, { text: string; resolve: (recap: FinishedRecap) => void }>()
  return {
    add: (id: string, delta: string): void => {
      const run = running.get(id)
      if (run) run.text += delta
    },
    end: (id: string, complete: boolean): void => {
      const run = running.get(id)
      running.delete(id)
      run?.resolve({ text: run.text, complete })
    },
    /** Keeps a summary running; false for any other run, which the caller cancels. */
    keep: (id: string, mode: string | undefined, soFar: { id: string; text: string } | null): boolean => {
      if (mode !== 'recap' && mode !== 'summary') return false
      const done = new Promise<FinishedRecap>((resolve) => {
        running.set(id, { text: soFar?.id === id ? soFar.text : '', resolve })
      })
      const abort = (): void => {
        running.delete(id)
        cancel(id)
      }
      unclaimed.set(id, { done, abort })
      return true
    }
  }
}

export function claimRecap(id: string): Promise<FinishedRecap> | null {
  const kept = unclaimed.get(id)
  unclaimed.delete(id)
  return kept?.done ?? null
}

/** A run no save asked for (the meeting was thrown away) stops costing anything. */
export function dropUnclaimedRecaps(): void {
  for (const { abort } of unclaimed.values()) abort()
  unclaimed.clear()
}

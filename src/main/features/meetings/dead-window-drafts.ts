/**
 * Which window autosaved which meeting, so a window that dies hands exactly those meetings to draft recovery. A
 * running meeting is never in that list: it is noted by the window that replaced the dead one, under its own start.
 */

/** Structural subset of Electron WebContents (keeps electron out of this module). */
export interface DraftWindow {
  on(event: 'render-process-gone', listener: (event: unknown, details: { reason: string }) => void): unknown
}

const written = new WeakMap<DraftWindow, Set<number>>()
const thisRun = new Set<number>()
let recover: ((startedAts: number[]) => void) | null = null

/** Binds what recovers a dead window's meetings; the disposer unbinds only its own. */
export function bindDeadWindowRecovery(run: (startedAts: number[]) => void): () => void {
  recover = run
  return () => {
    if (recover === run) recover = null
  }
}

/** The meetings autosaved since the app started. The launch pass leaves them alone: it can still be waiting for a
 *  crashed recording's careful pass when the next meeting is already running. */
export function meetingsOfThisRun(): ReadonlySet<number> {
  return thisRun
}

export function noteWindowDraft(window: DraftWindow | undefined, startedAt: number): void {
  if (typeof window?.on !== 'function') return
  thisRun.add(startedAt)
  let meetings = written.get(window)
  if (!meetings) {
    const own = new Set<number>()
    meetings = own
    written.set(window, own)
    window.on('render-process-gone', (_event, details) => {
      // An intentional exit is not a crash. Quitting saves or keeps the meeting by its own path.
      if (details.reason === 'clean-exit' || !own.size) return
      const dead = [...own]
      own.clear() // the reloaded page is the same WebContents: its meetings are counted afresh
      recover?.(dead)
    })
  }
  meetings.add(startedAt)
}

/** The person threw this meeting away: a later crash must not bring it back. */
export function forgetWindowDraft(window: DraftWindow | undefined, startedAt: number): void {
  if (window) written.get(window)?.delete(startedAt)
}

/**
 * Unattended work (nobody clicked for it) waits while a meeting is listening, on every PC: on a weak one it would
 * take the processor and disk from speech. The state is read, never pushed, so an end by Stop, crash, sign-out or
 * sleep needs no event of its own. Work a person asked for never calls this.
 *
 * Floor, so that back-to-back meetings cannot starve it for ever: any pause the poll sees lets it run, and a strong
 * PC also gets one small step of each kind per hour of listening. A weak PC gets no step during a meeting, except
 * to delete meetings past their retention: that waits at most QUIET_FLOOR_MS (plus one poll) on every PC.
 * Downloads and graph builds are not small and wait for the pause (`whenMeetingOver`).
 *
 * A hung window never releases its meeting, so the flag alone is not believed: see `provenListening`.
 */
import { cpus, totalmem } from 'node:os'
import { adaptiveDeviceBudget, marketedRamGB } from '@shared/device-budget'

export const QUIET_FLOOR_MS = 60 * 60_000
const QUIET_POLL_MS = 10_000
/** Deletion the person or the company was promised: never held for longer than the floor. */
const DUTIES: ReadonlySet<string> = new Set(['retention', 'brain-retention'])

type Schedule = (run: () => void, ms: number) => void
const defaultSchedule: Schedule = (run, ms) => {
  setTimeout(run, ms).unref?.()
}

let listening: () => boolean = () => false
let strong = false
let now: () => number = Date.now
let schedule: Schedule = defaultSchedule
let heldSince: number | undefined
const lastStep = new Map<string, number>()
const resumes = new Set<() => void>()

function strongMachine(): boolean {
  const { tier } = adaptiveDeviceBudget(cpus().length, marketedRamGB(totalmem()))
  return tier === 'mid-range' || tier === 'high-end'
}

export function configureMeetingQuiet(opts: {
  listening: () => boolean
  strong?: boolean
  now?: () => number
  schedule?: Schedule
}): void {
  listening = opts.listening
  strong = opts.strong ?? strongMachine()
  now = opts.now ?? Date.now
  schedule = opts.schedule ?? defaultSchedule
}

export function resetMeetingQuietForTests(): void {
  listening = () => false
  strong = false
  now = Date.now
  schedule = defaultSchedule
  heldSince = undefined
  lastStep.clear()
  resumes.clear()
}

/** A window silent for this long is hung. Far above any stall of a slow PC: nothing waits on this answer. */
export const HUNG_WINDOW_MS = 5 * 60_000

/**
 * The meeting flag with a proof of life: capture lives in the window, so a window that answers nothing captures
 * nothing. It is asked only while a meeting is on and something looks, one question at a time. Only unattended
 * work believes this; the meeting itself is not ended, and a window that recovers holds that work again.
 */
export function provenListening(
  reserved: () => boolean,
  window: () => { executeJavaScript(code: string): Promise<unknown> } | null | undefined,
  clock: () => number = Date.now
): () => boolean {
  let silentSince: number | undefined
  let asking = false
  let meeting = 0
  const ask = (): void => {
    silentSince ??= clock()
    const target = window()
    if (!target || asking) return
    asking = true
    const asked = meeting
    target.executeJavaScript('0').then(
      () => {
        if (asked !== meeting) return
        asking = false
        silentSince = undefined
      },
      () => {
        if (asked === meeting) asking = false
      }
    )
  }
  return () => {
    if (!reserved()) {
      meeting++
      asking = false
      silentSince = undefined
      return false
    }
    ask()
    return silentSince === undefined || clock() - silentSince < HUNG_WINDOW_MS
  }
}

export function meetingListening(): boolean {
  const on = listening()
  heldSince = on ? (heldSince ?? now()) : undefined
  return on
}

/** True while a small step of this kind may not start. Asking changes nothing about the hourly step. */
export function unattendedHeld(kind: string): boolean {
  if (!meetingListening()) return false
  return (!strong && !DUTIES.has(kind)) || now() - Math.max(heldSince ?? 0, lastStep.get(kind) ?? 0) < QUIET_FLOOR_MS
}

/** False: not now. True: go, and during a meeting this was the hour's step for `kind`. */
export function takeUnattendedStep(kind: string): boolean {
  if (unattendedHeld(kind)) return false
  if (heldSince !== undefined) lastStep.set(kind, now())
  return true
}

function until(ready: () => boolean): Promise<void> {
  if (ready()) return Promise.resolve()
  return new Promise((resolve) => {
    const look = (): void => (ready() ? resolve() : schedule(look, QUIET_POLL_MS))
    schedule(look, QUIET_POLL_MS)
  })
}

export function whenUnattendedMayRun(kind: string): Promise<void> {
  return until(() => takeUnattendedStep(kind))
}

/** For work that is not a small step: only the end of the meeting releases it. */
export function whenMeetingOver(): Promise<void> {
  return until(() => !meetingListening())
}

/** The ingest queue's question: hold this automatic backfill job, and call `resume` once it may start. */
export function holdJobForMeeting(job: { origin: string; trigger?: string }, resume: () => void): boolean {
  if (job.origin !== 'backfill' || job.trigger !== 'automatic' || !unattendedHeld('job')) return false
  if (!resumes.has(resume)) {
    resumes.add(resume)
    void until(() => !unattendedHeld('job')).then(() => {
      resumes.delete(resume)
      resume()
    })
  }
  return true
}

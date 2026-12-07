import { cleanMarkNote, MARKS_MAX, withMark, type MeetingMark } from '@shared/meeting-marks'

/**
 * The marked moments of the meeting that is running, or just ended, in this window. The bar writes them; Review reads
 * them for a meeting that has no saved file yet. Each mark is also reported to main, which writes it into the saved
 * meeting. A rejected or false write stays pending and is retried on the next add, setNote, or flush; the newest note
 * wins for the same instant. A mark the live list has dropped is not retried. An instant the file cannot store is
 * refused, and the current meeting stays. clear and a new meeting try that meeting's pending marks once more, then
 * drop them. Instants and one-line notes only, never transcript.
 */
interface LiveMarks {
  startedAt: number
  marks: readonly MeetingMark[]
}

type MarkReport = { startedAt: number; mark: MeetingMark }
type MarkSetter = (report: MarkReport) => Promise<boolean> | boolean

let current: LiveMarks | null = null
const listeners = new Set<() => void>()
const pending = new Map<number, MeetingMark[]>()
/** Bumped once per leave. A failed send from an older generation gets one last try, then stops. */
const generation = new Map<number, number>()
const inflightNote = new Map<string, string>()
const inflightToken = new Map<string, number>()
const wanted = new Map<string, MeetingMark>()
let sendSeq = 0

const emit = (): void => {
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch {
      // A listener must not stop the mark from being saved.
    }
  }
}

function flightKey(startedAt: number, t: number): string {
  return `${startedAt}:${t}`
}

function epochOf(startedAt: number): number {
  return generation.get(startedAt) ?? 0
}

function forgetInstant(startedAt: number, t: number): void {
  wanted.delete(flightKey(startedAt, t))
}

/** Drops pending marks Review no longer shows, so a later flush cannot write them back. */
function dropEvicted(startedAt: number, list: readonly MeetingMark[]): MeetingMark[] {
  if (!current || current.startedAt !== startedAt) return [...list]
  const keep = new Set(current.marks.map((item) => item.t))
  let changed = false
  const next: MeetingMark[] = []
  for (const mark of list) {
    if (!keep.has(mark.t)) {
      forgetInstant(startedAt, mark.t)
      changed = true
      continue
    }
    next.push(mark)
  }
  if (!changed) return [...list]
  if (next.length === 0) pending.delete(startedAt)
  else pending.set(startedAt, next)
  return next
}

function remember(startedAt: number, mark: MeetingMark): void {
  if (current?.startedAt === startedAt && !current.marks.some((item) => item.t === mark.t)) {
    forgetInstant(startedAt, mark.t)
    const stale = pending.get(startedAt)
    if (stale?.some((item) => item.t === mark.t)) {
      const next = stale.filter((item) => item.t !== mark.t)
      if (next.length === 0) pending.delete(startedAt)
      else pending.set(startedAt, next)
    }
    return
  }
  const list = pending.get(startedAt) ?? []
  const index = list.findIndex((item) => item.t === mark.t)
  const next = list.slice()
  if (index >= 0) next[index] = mark
  else next.push(mark)
  while (next.length > MARKS_MAX) {
    let drop = 0
    for (let i = 1; i < next.length; i++) {
      if (next[i].t < next[drop].t) drop = i
    }
    const dropped = next.splice(drop, 1)[0]
    if (dropped) forgetWanted(startedAt, dropped)
  }
  pending.set(startedAt, next)
}

function forgetWanted(startedAt: number, mark: MeetingMark): void {
  const key = flightKey(startedAt, mark.t)
  if (wanted.get(key)?.note === mark.note) wanted.delete(key)
}

function dropSaved(startedAt: number, mark: MeetingMark): void {
  forgetWanted(startedAt, mark)
  const list = pending.get(startedAt)
  if (!list) return
  const next = list.filter((item) => item.t !== mark.t || item.note !== mark.note)
  if (next.length === list.length) return
  if (next.length === 0) pending.delete(startedAt)
  else pending.set(startedAt, next)
}

function releaseFlight(key: string, token: number): void {
  if (inflightToken.get(key) !== token) return
  inflightToken.delete(key)
  inflightNote.delete(key)
}

function markSetter(): MarkSetter | null {
  try {
    const host = window as unknown as { toto?: { meetingMarkSet?: MarkSetter } }
    const set = host.toto?.meetingMarkSet
    return typeof set === 'function' ? set : null
  } catch {
    return null
  }
}

function isThenable(result: Promise<boolean> | boolean): result is Promise<boolean> {
  return typeof result === 'object' && result !== null && typeof result.then === 'function'
}

function beginSend(startedAt: number, mark: MeetingMark, epoch: number, last = false): void {
  const key = flightKey(startedAt, mark.t)
  const preferred = wanted.get(key)
  const sending = last && preferred ? preferred : mark
  if (!(last && preferred)) wanted.set(key, sending)
  if (inflightNote.get(key) === sending.note) return
  const token = ++sendSeq
  inflightToken.set(key, token)
  inflightNote.set(key, sending.note)
  try {
    const set = markSetter()
    if (!set) {
      releaseFlight(key, token)
      if (!last && epochOf(startedAt) === epoch) remember(startedAt, sending)
      else forgetWanted(startedAt, sending)
      return
    }
    const result = set({ startedAt, mark: sending })
    if (isThenable(result)) {
      void Promise.resolve(result).then(
        (value) => finish(startedAt, sending, epoch, token, value === true, last),
        () => finish(startedAt, sending, epoch, token, false, last)
      )
      return
    }
    finish(startedAt, sending, epoch, token, result === true, last)
  } catch {
    releaseFlight(key, token)
    if (!last && epochOf(startedAt) === epoch) remember(startedAt, sending)
    else forgetWanted(startedAt, sending)
  }
}

function finish(startedAt: number, mark: MeetingMark, epoch: number, token: number, ok: boolean, last: boolean): void {
  try {
    const key = flightKey(startedAt, mark.t)
    if (inflightToken.get(key) !== token) return
    releaseFlight(key, token)
    if (epochOf(startedAt) !== epoch) {
      if (!ok && !last) beginSend(startedAt, wanted.get(key) ?? mark, epoch, true)
      else if (!pending.get(startedAt)?.some((item) => item.t === mark.t)) forgetWanted(startedAt, mark)
      return
    }
    const queued = (pending.get(startedAt) ?? []).find((item) => item.t === mark.t)
    if (!ok) {
      if (!queued || queued.note === mark.note) remember(startedAt, mark)
      return
    }
    if (queued && queued.note !== mark.note) {
      beginSend(startedAt, queued, epoch, false)
      return
    }
    dropSaved(startedAt, mark)
  } catch {
    // Bookkeeping must never disturb the meeting.
  }
}

function sendMark(startedAt: number, mark: MeetingMark): void {
  const prior = dropEvicted(startedAt, pending.get(startedAt) ?? [])
  const index = prior.findIndex((item) => item.t === mark.t)
  let batch: MeetingMark[]
  if (index >= 0) {
    const next = prior.slice()
    next[index] = mark
    pending.set(startedAt, next)
    batch = next
  } else batch = [...prior, mark]
  const epoch = epochOf(startedAt)
  for (const item of batch) beginSend(startedAt, item, epoch, false)
}

function finalFlush(startedAt: number): void {
  const batch = (pending.get(startedAt) ?? []).slice()
  pending.delete(startedAt)
  const epoch = epochOf(startedAt)
  generation.set(startedAt, epoch + 1)
  for (const mark of batch) beginSend(startedAt, mark, epoch, true)
}

function safe(work: () => void): void {
  try {
    work()
  } catch {
    // Bookkeeping must never disturb the meeting.
  }
}

export const liveMeetingMarks = {
  get: (): LiveMarks | null => current,
  /** Marks this instant, with an optional one-line note. Returns the mark, or null when there is no meeting start. */
  add(startedAt: number, note = '', at = Date.now()): MeetingMark | null {
    if (!Number.isFinite(startedAt) || startedAt <= 0) return null
    const instant = Math.round(at)
    if (!Number.isFinite(instant) || instant <= 0) return null
    const mark: MeetingMark = { t: instant, note: cleanMarkNote(note) }
    const previous = current
    if (previous && previous.startedAt !== startedAt) safe(() => finalFlush(previous.startedAt))
    const kept = previous && previous.startedAt === startedAt ? previous.marks : []
    current = { startedAt, marks: withMark(kept, mark) }
    safe(() => sendMark(startedAt, mark))
    safe(emit)
    return mark
  },
  /** Gives the mark at `t` its note. */
  setNote(startedAt: number, t: number, note: string): void {
    if (!current || current.startedAt !== startedAt || !current.marks.some((item) => item.t === t)) return
    const mark: MeetingMark = { t, note: cleanMarkNote(note) }
    current = { startedAt, marks: withMark(current.marks, mark) }
    safe(() => sendMark(startedAt, mark))
    safe(emit)
  },
  /** The marks of this meeting, oldest first. */
  forMeeting: (startedAt: number | null | undefined): readonly MeetingMark[] =>
    current && current.startedAt === startedAt ? current.marks : [],
  /** Failed writes for this meeting that have not landed yet. */
  pendingCount(startedAt: number): number {
    if (typeof startedAt !== 'number' || !Number.isFinite(startedAt)) return 0
    return pending.get(startedAt)?.length ?? 0
  },
  /** Retries this meeting's pending marks, in pending order. */
  flush(startedAt: number): void {
    safe(() => {
      if (!Number.isFinite(startedAt) || startedAt <= 0) return
      const epoch = epochOf(startedAt)
      for (const mark of dropEvicted(startedAt, pending.get(startedAt) ?? [])) {
        beginSend(startedAt, mark, epoch, false)
      }
    })
  },
  clear(): void {
    if (current === null) return
    const startedAt = current.startedAt
    current = null
    safe(() => finalFlush(startedAt))
    safe(emit)
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }
}

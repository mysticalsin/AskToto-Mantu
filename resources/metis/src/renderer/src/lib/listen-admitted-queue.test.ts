import { describe, expect, it } from 'vitest'
import {
  admittedOverflowCount,
  admittedSlot,
  drainAdmittedOverflow,
  noteAdmittedWindow,
  offerParkedWindow,
  publishAdmittedPlaceholder,
  refillAdmittedLive,
  releaseAdmittedQueue,
  relocateAdmittedOverflow,
  retargetAdmittedPlaceholder,
  syncAdmittedEpoch,
  waitingBeyondInFlight,
  windowIsAdmitted
} from './listen-admitted-queue'
import { offerWindow } from './listen-queue-policy'

function speech(id: number, speaker = 'them'): { audio: Float32Array; speaker: string; id: number } {
  const audio = new Float32Array(8)
  audio.fill(0.25)
  audio[0] = id
  return { audio, speaker, id }
}

function silence(id: number, speaker = 'them'): { audio: Float32Array; speaker: string; id: number } {
  return { audio: new Float32Array(8), speaker, id }
}

describe('admitted overflow queue', () => {
  it('treats empty, missing, and below-gate audio as not admitted', () => {
    expect(windowIsAdmitted(undefined)).toBe(false)
    expect(windowIsAdmitted(null)).toBe(false)
    expect(windowIsAdmitted(new Float32Array(0))).toBe(false)
    const quiet = new Float32Array(8)
    quiet.fill(0.004)
    expect(windowIsAdmitted(quiet)).toBe(false)
    // 0.005 does not survive Float32 rounding, so the sample sits clearly above the worklet floor.
    const floor = new Float32Array(4)
    floor.fill(0.02)
    expect(windowIsAdmitted(floor)).toBe(true)
  })

  it('appends to the overflow tail once the live cap has already spilled', () => {
    const live = [speech(1), speech(2)]
    const overflow = [speech(3)]
    const newest = speech(4)
    offerParkedWindow(live, overflow, newest, false, 2, (queue, job) => queue.push(job))
    expect(live.map((window) => window.id)).toEqual([1, 2])
    expect(overflow.map((window) => window.id)).toEqual([3, 4])
    expect(overflow[1]).toBe(newest)
  })

  it('drops silence that arrives after the overflow tail exists', () => {
    const parked = speech(3)
    const samples = parked.audio
    const live = [speech(1), speech(2)]
    const overflow = [parked]
    offerParkedWindow(live, overflow, silence(9), true, 2, offerWindow)
    expect(live.map((window) => window.id)).toEqual([1, 2])
    expect(overflow.map((window) => window.id)).toEqual([3])
    expect(parked.audio).toBe(samples)
    expect(parked.audio.length).toBe(8)
  })

  it('parks a burst past the cap as the same window objects, in order', () => {
    const live = [speech(1), speech(2), speech(3), speech(4)]
    const overflow: typeof live = []
    const parked = live[3]
    relocateAdmittedOverflow(live, overflow, 3)
    expect(live.map((window) => window.id)).toEqual([1, 2, 3])
    expect(overflow.map((window) => window.id)).toEqual([4])
    expect(overflow[0]).toBe(parked)
    expect(overflow[0]?.audio).toBe(parked?.audio)
  })

  it('keeps both speakers in capture order across the cap', () => {
    const live = [speech(1, 'them'), speech(2, 'you'), speech(3, 'them'), speech(4, 'you')]
    const overflow: typeof live = []
    relocateAdmittedOverflow(live, overflow, 2)
    refillAdmittedLive(live, overflow, 2)
    const decoded: number[] = []
    while (live.length > 0 || overflow.length > 0) {
      refillAdmittedLive(live, overflow, 2)
      const next = live.shift()
      if (next) decoded.push(next.id)
    }
    expect(decoded).toEqual([1, 2, 3, 4])
  })

  it('drops a non-admitted tail and keeps admitted windows past the cap', () => {
    const heard = speech(2)
    const live = [speech(1), silence(9), heard]
    const overflow: typeof live = []
    relocateAdmittedOverflow(live, overflow, 1)
    expect(live.map((window) => window.id)).toEqual([1])
    expect(overflow).toEqual([heard])
    expect(overflow[0]?.audio).toBe(heard.audio)
  })

  it('leaves a silence-only backlog for the existing trim', () => {
    const live = [silence(1), silence(2), silence(3)]
    const snapshot = live.slice()
    relocateAdmittedOverflow(live, [], 1)
    expect(live).toEqual(snapshot)
  })

  it('ignores a non-finite cap and does not throw on a short queue', () => {
    const live = [speech(1)]
    relocateAdmittedOverflow(live, [], Number.NaN)
    relocateAdmittedOverflow(live, [], 4)
    expect(live.map((window) => window.id)).toEqual([1])
    refillAdmittedLive(live, [], Number.POSITIVE_INFINITY)
    expect(live).toHaveLength(1)
  })

  it('refill and drain move references in order and ignore a useless cap', () => {
    const first = speech(1)
    const second = speech(2)
    const live: typeof first[] = []
    const overflow = [first, second]
    refillAdmittedLive(live, overflow, 0)
    expect(overflow).toHaveLength(2)
    refillAdmittedLive(live, overflow, 1)
    expect(live[0]).toBe(first)
    expect(overflow).toEqual([second])
    drainAdmittedOverflow(live, overflow)
    expect(live[1]).toBe(second)
    expect(overflow).toEqual([])
  })

  it('a new epoch and an explicit release both forget parked audio', () => {
    const queue = { current: [] as ReturnType<typeof speech>[] }
    const slot = syncAdmittedEpoch(queue, 1)
    const window = speech(7)
    slot.overflow.push(window)
    noteAdmittedWindow(slot, 'you', 40, window.audio)
    expect(admittedOverflowCount(queue)).toBe(1)
    syncAdmittedEpoch(queue, 2)
    expect(admittedOverflowCount(queue)).toBe(0)
    expect(admittedSlot(queue).newest).toBeNull()
    admittedSlot(queue).overflow.push(speech(8))
    releaseAdmittedQueue(queue)
    expect(admittedOverflowCount(queue)).toBe(0)
    releaseAdmittedQueue({})
  })

  it('does not remember silence as the newest admitted window', () => {
    const slot = admittedSlot({})
    noteAdmittedWindow(slot, 'them', 5, new Float32Array(0))
    expect(slot.newest).toBeNull()
    const quiet = new Float32Array(4)
    noteAdmittedWindow(slot, 'them', 6, quiet)
    expect(slot.newest).toBeNull()
  })

  it('reports waiters in the live tail or the overflow', () => {
    const queue = {}
    expect(waitingBeyondInFlight(queue, 0)).toBe(false)
    expect(waitingBeyondInFlight(queue, 2)).toBe(true)
    admittedSlot(queue).overflow.push(speech(1))
    expect(waitingBeyondInFlight(queue, 0)).toBe(true)
  })

  it('moves the placeholder onto the newest admission without touching a real caption', () => {
    const caption = { speaker: 'them', text: 'partial words', t: 10, provisional: true }
    const first = retargetAdmittedPlaceholder([caption], { t: 40, speaker: 'you' })
    expect(first.changed).toBe(true)
    expect(first.lines).toEqual([caption, { speaker: 'you', text: '…', t: 40, provisional: true }])
    const again = retargetAdmittedPlaceholder(first.lines, { t: 40, speaker: 'you' })
    expect(again.changed).toBe(false)
    expect(again.lines).toBe(first.lines)
    const moved = retargetAdmittedPlaceholder(first.lines, { t: 50, speaker: 'them' })
    expect(moved.lines.filter((line) => line.text === '…')).toEqual([
      { speaker: 'them', text: '…', t: 50, provisional: true }
    ])
    expect(moved.lines[0]).toEqual(caption)
  })

  it('publish writes the line once and ignores a missing host', () => {
    const lines: { speaker: string; text: string; t: number; provisional?: boolean }[] = []
    const ref = { current: lines }
    const seen: unknown[] = []
    const provisional = { current: null as { t: number; speaker: string } | null }
    publishAdmittedPlaceholder(ref, (next) => seen.push(next), provisional, { t: 3, speaker: 'them' })
    expect(seen).toHaveLength(1)
    expect(ref.current).toEqual([{ speaker: 'them', text: '…', t: 3, provisional: true }])
    expect(provisional.current).toEqual({ t: 3, speaker: 'them' })
    publishAdmittedPlaceholder(ref, (next) => seen.push(next), provisional, { t: 3, speaker: 'them' })
    expect(seen).toHaveLength(1)
    publishAdmittedPlaceholder(undefined, undefined, null, { t: 1, speaker: 'you' })
    publishAdmittedPlaceholder(ref, (next) => seen.push(next), provisional, null)
    expect(seen).toHaveLength(1)
  })
})

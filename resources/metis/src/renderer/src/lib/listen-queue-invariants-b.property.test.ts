import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { nextJob, offerWindow, trimQueue } from './listen-queue-policy'

const SEED = 20261129

type Job = { id: string; speaker: string; partial?: boolean; audio: Float32Array; startedAt?: number }

function job(id: string, speaker: string, partial: boolean | undefined, samples: number): Job {
  const audio = new Float32Array(samples)
  audio.fill(samples)
  return { id, speaker, partial, audio }
}

function drain(queue: Job[]): string[] {
  const ids: string[] = []
  while (queue.length > 0) {
    const next = nextJob(queue)
    if (!next) break
    ids.push(next.id)
  }
  return ids
}

type Frame = { speaker: 'you' | 'them'; partial: boolean | undefined; n: number; coalesce: boolean }

function samplesOf(queue: Job[], speaker: string): number[] {
  const out: number[] = []
  for (const item of queue) {
    if (item.speaker !== speaker) continue
    for (const sample of item.audio) out.push(sample)
  }
  return out
}

describe('INV-16 coalesce must not pass a same-speaker partial', () => {
  it('INV-16 a newer final stays behind a same-speaker partial', () => {
    const queue: Job[] = []
    const first = job('t0', 'you', false, 2)
    first.startedAt = 0
    const partial = job('t1', 'you', true, 2)
    partial.startedAt = 1
    const newer = job('t2', 'you', false, 2)
    newer.startedAt = 2
    offerWindow(queue, first, true, 10)
    offerWindow(queue, partial, true, 10)
    offerWindow(queue, newer, true, 10)
    expect(queue.map((item) => item.id)).toEqual(['t0', 't1', 't2'])
    expect(Array.from(queue[0].audio)).toEqual([2, 2])
    expect(queue[0].startedAt).toBe(0)
    // The partial is now a stale preview in front of a later final, so nextJob drops it.
    // It is no longer glued onto t0, which is what played t2 before t1.
    expect(drain(queue)).toEqual(['t0', 't2'])
  })

  it('INV-16 a different speaker does not block a same-speaker merge', () => {
    const queue: Job[] = []
    offerWindow(queue, job('you', 'you', false, 2), true, 10)
    offerWindow(queue, job('them', 'them', true, 2), true, 10)
    offerWindow(queue, job('you-2', 'you', false, 2), true, 10)
    expect(queue.map((item) => item.id)).toEqual(['you', 'them'])
    expect(queue[0].audio.length).toBe(4)
  })

  it('INV-16 a missing partial flag is a final and still cannot pass a partial', () => {
    const queue: Job[] = []
    offerWindow(queue, job('t0', 'you', undefined, 2), true, 8)
    offerWindow(queue, job('t1', 'you', true, 2), true, 8)
    offerWindow(queue, job('t2', 'you', undefined, 2), true, 8)
    expect(queue.map((item) => item.id)).toEqual(['t0', 't1', 't2'])
    expect(drain(queue)).toEqual(['t0', 't2'])
  })

  it('INV-16 permutations of speaker, partial, and length stay in capture order', () => {
    const frame = fc.record({
      speaker: fc.constantFrom('you' as const, 'them' as const),
      partial: fc.constantFrom(true, false, undefined),
      n: fc.integer({ min: 1, max: 4 }),
      coalesce: fc.boolean()
    })
    fc.assert(
      fc.property(
        fc.array(frame, { minLength: 0, maxLength: 8 }),
        fc.integer({ min: 4, max: 16 }),
        (frames, holdMax) => {
          const queue: Job[] = []
          const captured: Record<string, number[]> = { you: [], them: [] }
          frames.forEach((item, index) => {
            const id = index + 1
            const audio = new Float32Array(item.n)
            audio.fill(id)
            captured[item.speaker].push(...audio)
            offerWindow(
              queue,
              { id: String(id), speaker: item.speaker, partial: item.partial, audio },
              item.coalesce,
              holdMax
            )
          })
          expect(samplesOf(queue, 'you')).toEqual(captured.you)
          expect(samplesOf(queue, 'them')).toEqual(captured.them)
          for (const item of queue) expect(item.audio.length).toBeLessThanOrEqual(holdMax)
          frames.forEach((item, index) => {
            if (item.partial !== true) return
            const id = index + 1
            const holder = queue.find((entry) => entry.speaker === item.speaker && entry.audio[0] === id)
            expect(holder?.partial).toBe(true)
            expect(holder?.audio.length).toBe(item.n)
          })
          for (const speaker of ['you', 'them']) {
            const held = queue.filter((entry) => entry.speaker === speaker)
            for (let index = 0; index < held.length; index += 1) {
              if (held[index].partial !== true) continue
              const boundary = held[index].audio[0]
              for (let earlier = 0; earlier < index; earlier += 1) {
                for (const sample of held[earlier].audio) expect(sample).toBeLessThan(boundary)
              }
            }
          }
        }
      ),
      { seed: SEED, numRuns: 200 }
    )
  })

  it('INV-16 an empty queue, a zero hold, and a single oversized frame do not throw', () => {
    const queue: Job[] = []
    offerWindow(queue, job('only', 'you', false, 3), true, 0)
    expect(queue.map((item) => item.id)).toEqual(['only'])
    offerWindow(queue, job('next', 'you', false, 1), false, 0)
    expect(queue.map((item) => item.id)).toEqual(['only', 'next'])
    expect(drain([])).toEqual([])
  })
})

describe('trimQueue keeps the newest window of a speaker behind a longer burst', () => {
  it('a longer them burst does not erase the newest you window', () => {
    const queue = [
      { speaker: 'them', id: 1 },
      { speaker: 'them', id: 2 },
      { speaker: 'them', id: 3 },
      { speaker: 'them', id: 4 },
      { speaker: 'them', id: 5 },
      { speaker: 'you', id: 6 }
    ]
    const trimmed = trimQueue(queue, 2)
    expect(trimmed.map((item) => item.id)).toEqual(expect.arrayContaining([5, 6]))
    expect(trimmed.map((item) => item.id)).toEqual([5, 6])
  })

  it('random you and them queues keep each newest window and capture order', () => {
    const speakers = fc.constantFrom('you', 'them')
    fc.assert(
      fc.property(
        fc.array(speakers, { minLength: 0, maxLength: 24 }),
        fc.integer({ min: 2, max: 16 }),
        (labels, maxLen) => {
          const queue = labels.map((speaker, id) => ({ speaker, id }))
          const trimmed = trimQueue(queue, maxLen)
          for (const speaker of ['you', 'them']) {
            const present = queue.filter((item) => item.speaker === speaker)
            if (present.length === 0) {
              expect(trimmed.some((item) => item.speaker === speaker)).toBe(false)
              continue
            }
            const newest = present[present.length - 1]
            expect(trimmed.some((item) => item.id === newest.id)).toBe(true)
          }
          const ids = trimmed.map((item) => item.id)
          expect(ids).toEqual([...ids].sort((left, right) => left - right))
          expect(trimmed.length).toBeLessThanOrEqual(maxLen)
        }
      ),
      { seed: SEED, numRuns: 200 }
    )
  })

  it('an empty queue, a zero cap, and a negative cap keep the newest of each speaker', () => {
    expect(trimQueue([], 4)).toEqual([])
    const queue = [
      { speaker: 'you', id: 1 },
      { speaker: 'them', id: 2 },
      { speaker: 'you', id: 3 }
    ]
    expect(trimQueue(queue, 0).map((item) => item.id)).toEqual([2, 3])
    expect(trimQueue(queue, -1).map((item) => item.id)).toEqual([2, 3])
  })
})

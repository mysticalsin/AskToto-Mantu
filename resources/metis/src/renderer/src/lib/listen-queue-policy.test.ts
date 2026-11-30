import { describe, expect, it } from 'vitest'
import {
  clearCloudHold,
  cloudHold,
  dropHeldCloudAudio,
  nextJob,
  unheldLength,
  offerWindow,
  onCloudTrack,
  stitchEmbed,
  takeCloudJob,
  trackCloudPush,
  trimQueue
} from './listen-queue-policy'

type Job = { id: string; speaker: string; partial?: boolean; audio: Float32Array; startedAt?: number }

function job(id: string, speaker: string, partial?: boolean, samples = 1): Job {
  const audio = new Float32Array(samples)
  audio[0] = samples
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

describe('nextJob — stale partials', () => {
  it('decodes them-final then you-final and skips the you partial already behind its final', () => {
    const queue = [job('you-partial', 'you', true), job('them-final', 'them', false), job('you-final', 'you', false)]
    expect(drain(queue)).toEqual(['them-final', 'you-final'])
    expect(queue).toEqual([])
  })

  it('keeps a partial when no later final for that speaker is queued', () => {
    const queue = [job('you-partial', 'you', true), job('them-final', 'them', false)]
    expect(drain(queue)).toEqual(['you-partial', 'them-final'])
  })

  it('never skips or reorders a final, including a partial that arrived after it', () => {
    const queue = [job('you-final', 'you', false), job('you-partial', 'you', true), job('them-final', 'them')]
    expect(drain(queue)).toEqual(['you-final', 'you-partial', 'them-final'])
  })

  it('skips every stale partial of one speaker and still decodes the other speaker partial', () => {
    const queue = [
      job('you-a', 'you', true),
      job('you-b', 'you', true),
      job('them-partial', 'them', true),
      job('you-final', 'you', false)
    ]
    expect(drain(queue)).toEqual(['them-partial', 'you-final'])
  })

  it('skips stale partials for both speakers and still decodes the two finals in order', () => {
    const queue = [
      job('you-partial', 'you', true),
      job('them-partial', 'them', true),
      job('you-final', 'you', false),
      job('them-final', 'them', false)
    ]
    expect(drain(queue)).toEqual(['you-final', 'them-final'])
  })

  it('keeps a run of partials when the final has not arrived', () => {
    const queue = [job('you-a', 'you', true), job('them-a', 'them', true)]
    expect(drain(queue)).toEqual(['you-a', 'them-a'])
  })

  it('returns undefined on an empty queue and treats a missing partial flag as a final', () => {
    expect(nextJob([])).toBeUndefined()
    const bare = job('you-window', 'you')
    expect(nextJob([bare])).toBe(bare)
  })
})

describe('offerWindow — cloud startup hold', () => {
  it('appends same-speaker non-partial audio while coalescing and keeps every sample', () => {
    const queue: Job[] = []
    offerWindow(queue, job('a', 'you', false, 4), true, 10)
    offerWindow(queue, job('b', 'you', false, 4), true, 10)
    expect(queue).toHaveLength(1)
    expect(Array.from(queue[0].audio)).toEqual([4, 0, 0, 0, 4, 0, 0, 0])
  })

  it('does not merge across speakers, partials, or once the hold is released', () => {
    const queue: Job[] = []
    offerWindow(queue, job('you', 'you', false, 2), true, 10)
    offerWindow(queue, job('them', 'them', false, 2), true, 10)
    offerWindow(queue, job('partial', 'you', true, 2), true, 10)
    offerWindow(queue, job('live', 'you', false, 2), false, 10)
    expect(queue.map((item) => item.id)).toEqual(['you', 'them', 'partial', 'live'])
  })

  it('starts a new held window before the merged buffer would exceed the push limit', () => {
    const queue: Job[] = []
    offerWindow(queue, job('a', 'you', false, 6), true, 8)
    offerWindow(queue, job('b', 'you', false, 4), true, 8)
    expect(queue.map((item) => item.audio.length)).toEqual([6, 4])
  })

  it('merges when the held buffers fit exactly and splits one sample past the cap', () => {
    const exact: Job[] = []
    offerWindow(exact, job('a', 'you', false, 4), true, 10)
    offerWindow(exact, job('b', 'you', false, 6), true, 10)
    expect(exact).toHaveLength(1)
    expect(exact[0].audio.length).toBe(10)
    const over: Job[] = []
    offerWindow(over, job('a', 'you', false, 4), true, 10)
    offerWindow(over, job('b', 'you', false, 7), true, 10)
    expect(over.map((item) => item.audio.length)).toEqual([4, 7])
  })

  it('keeps the earlier startedAt when two held frames merge', () => {
    const queue: Job[] = []
    const first = job('a', 'them', false, 2)
    first.startedAt = 10
    const second = job('b', 'them', false, 2)
    second.startedAt = 20
    offerWindow(queue, first, true, 8)
    offerWindow(queue, second, true, 8)
    expect(queue[0].startedAt).toBe(10)
  })

  it('folds a frame into an earlier same-speaker hold that is not the tail', () => {
    const queue: Job[] = []
    offerWindow(queue, job('you', 'you', false, 2), true, 10)
    offerWindow(queue, job('them', 'them', false, 2), true, 10)
    offerWindow(queue, job('you-2', 'you', false, 2), true, 10)
    expect(queue.map((item) => item.id)).toEqual(['you', 'them'])
    expect(queue[0].audio.length).toBe(4)
  })

  it('starts a new frame when the latest same-speaker hold is full even if an older one has room', () => {
    const queue: Job[] = []
    offerWindow(queue, job('you-a', 'you', false, 3), true, 8)
    offerWindow(queue, job('you-b', 'you', false, 8), true, 8)
    offerWindow(queue, job('them', 'them', false, 1), true, 8)
    offerWindow(queue, job('you-c', 'you', false, 2), true, 8)
    expect(queue.map((item) => item.audio.length)).toEqual([3, 8, 1, 2])
  })

  it('keeps every alternating sample inside the trim bound', () => {
    const queue: Job[] = []
    for (let index = 0; index < 40; index++) {
      offerWindow(queue, { id: `you-${index}`, speaker: 'you', audio: new Float32Array([index + 1]) }, true, 479_999)
      offerWindow(
        queue,
        { id: `them-${index}`, speaker: 'them', audio: new Float32Array([-(index + 1)]) },
        true,
        479_999
      )
    }
    expect(queue.length).toBeLessThanOrEqual(32)
    const trimmed = queue.length > 32 ? trimQueue(queue, 32) : queue
    const samples = (speaker: string): number[] =>
      trimmed.filter((item) => item.speaker === speaker).flatMap((item) => Array.from(item.audio))
    expect(samples('you')).toEqual(Array.from({ length: 40 }, (_, index) => index + 1))
    expect(samples('them')).toEqual(Array.from({ length: 40 }, (_, index) => -(index + 1)))
  })
})

describe('stitchEmbed — cloud frame voiceprint', () => {
  it('joins short frames up to the cap and then keeps only the newest tail', () => {
    const first = new Float32Array([1, 2])
    const second = new Float32Array([3])
    expect(Array.from(stitchEmbed(null, first, 4))).toEqual([1, 2])
    expect(Array.from(stitchEmbed(first, second, 4))).toEqual([1, 2, 3])
    expect(Array.from(stitchEmbed(new Float32Array([1, 2, 3]), new Float32Array([4, 5]), 4))).toEqual([2, 3, 4, 5])
  })

  it('returns the incoming frame when the previous buffer is empty', () => {
    const next = new Float32Array([9])
    expect(stitchEmbed(new Float32Array(0), next, 4)).toBe(next)
  })

  it('caps a long buffer that has no previous embed and keeps a shorter one whole', () => {
    const short = new Float32Array(4_000)
    short[0] = 3
    const shortStored = stitchEmbed(null, short, 96_000)
    expect(shortStored).toHaveLength(4_000)
    expect(shortStored[0]).toBe(3)
    const held = new Float32Array(100_000)
    held[held.length - 1] = 9
    const stored = stitchEmbed(null, held, 96_000)
    expect(stored).toHaveLength(96_000)
    expect(stored[stored.length - 1]).toBe(9)
  })

  it('pre-allocated embed ring buffer wraps cleanly without reallocating on push', async () => {
    const mod = (await import('./listen-queue-policy')) as {
      createEmbedRingBuffer?: (cap: number) => {
        readonly capacity: number
        readonly length: number
        push(frame: Float32Array): void
        replace(frame: Float32Array): void
        read(): Float32Array
        clear(): void
      }
    }
    expect(typeof mod.createEmbedRingBuffer).toBe('function')
    const ring = mod.createEmbedRingBuffer!(4)
    expect(ring.capacity).toBe(4)
    expect(ring.length).toBe(0)
    ring.push(new Float32Array([1, 2]))
    expect(Array.from(ring.read())).toEqual([1, 2])
    ring.push(new Float32Array([3]))
    expect(Array.from(ring.read())).toEqual([1, 2, 3])
    ring.push(new Float32Array([4, 5]))
    expect(ring.length).toBe(4)
    expect(Array.from(ring.read())).toEqual([2, 3, 4, 5])
    ring.replace(new Float32Array([6, 7, 8, 9, 10]))
    expect(Array.from(ring.read())).toEqual([7, 8, 9, 10])
    ring.clear()
    expect(ring.length).toBe(0)
    expect(Array.from(ring.read())).toEqual([])
  })
})

describe('takeCloudJob — reconnect hold', () => {
  const frame = (speaker: string, partial?: boolean, samples = 1): Job => job(speaker, speaker, partial, samples)

  it('returns a live speaker queued behind a held one and leaves the hold in place', () => {
    const queue = [frame('them'), frame('you'), frame('them')]
    const held = new Set(['them'])
    expect(takeCloudJob(queue, held)?.speaker).toBe('you')
    expect(queue.map((item) => item.speaker)).toEqual(['them', 'them'])
    expect(takeCloudJob(queue, held)).toBeUndefined()
  })

  it('discards a partial or an empty buffer without blocking the next live frame', () => {
    const empty = frame('you')
    empty.audio = new Float32Array(0)
    const queue = [frame('you', true), empty, frame('them')]
    expect(takeCloudJob(queue, new Set())?.speaker).toBe('them')
    expect(queue).toEqual([])
  })

  it('returns undefined for an empty queue', () => {
    expect(takeCloudJob([], new Set(['you']))).toBeUndefined()
  })
})

describe('onCloudTrack — renderer reconnect hold', () => {
  const attempt = (): { code: string; epoch: number }[] => []

  it('holds one channel, then pushes it once when that track recovers', () => {
    const slot = {}
    const queue = [job('them', 'them', false, 2), job('you', 'you', false, 2)]
    const resumed: number[] = []
    const lost = attempt()
    const device = {
      attempt: (code: string, epoch: number): void => {
        lost.push({ code, epoch })
      }
    }
    onCloudTrack(slot, queue, 'them', true, () => resumed.push(1), 7, device)
    expect(cloudHold(slot).has('them')).toBe(true)
    expect(resumed).toEqual([])
    expect(lost).toEqual([])
    expect(takeCloudJob(queue, cloudHold(slot))?.speaker).toBe('you')
    onCloudTrack(slot, queue, 'them', undefined, () => resumed.push(1), 7, device)
    expect(cloudHold(slot).has('them')).toBe(false)
    expect(resumed).toEqual([1])
    expect(queue.map((item) => item.speaker)).toEqual(['them'])
  })

  it('drops only a channel main has given up, and only if it was held', () => {
    const slot = {}
    const queue = [job('them', 'them'), job('you', 'you')]
    const lost: string[] = []
    const device = {
      attempt: (code: string): void => {
        lost.push(code)
      }
    }
    onCloudTrack(slot, queue, 'you', false, () => lost.push('resume'), 3, device)
    expect(queue.map((item) => item.speaker)).toEqual(['them', 'you'])
    expect(lost).toEqual(['TRANSPORT'])
    cloudHold(slot).add('them')
    onCloudTrack(slot, queue, 'them', false, () => lost.push('resume'), 3, device)
    expect(queue.map((item) => item.speaker)).toEqual(['you'])
    expect(lost).toEqual(['TRANSPORT', 'TRANSPORT'])
  })

  it('clears a fresh session hold', () => {
    const slot = { current: 'old' }
    cloudHold(slot).add('you')
    clearCloudHold(slot)
    expect(slot.current).toBeNull()
    expect(cloudHold(slot).size).toBe(0)
  })
})

describe('unheldLength — Stop must not wait on a closed cloud track', () => {
  it('counts every job when nothing is held', () => {
    expect(unheldLength([job('you', 'you'), job('them', 'them')], {})).toBe(2)
  })

  it('omits a speaker whose track is still reconnecting', () => {
    const slot = {}
    cloudHold(slot).add('them')
    const queue = [job('them', 'them'), job('you', 'you'), job('them-2', 'them')]
    expect(unheldLength(queue, slot)).toBe(1)
    expect(queue).toHaveLength(3)
  })
})

describe('dropHeldCloudAudio — leave the cloud route', () => {
  it('removes every held speaker and keeps audio that was not held', () => {
    const slot = {}
    cloudHold(slot).add('them')
    const queue = [job('them', 'them'), job('you', 'you'), job('them-2', 'them')]
    expect(dropHeldCloudAudio(queue, slot).map((item) => item.id)).toEqual(['you'])
    expect(cloudHold(slot).size).toBe(0)
    expect(dropHeldCloudAudio(queue, slot)).toBe(queue)
  })
})

describe('trackCloudPush — session epoch', () => {
  it('does not recreate a push set a newer session already cleared', async () => {
    const map = new Map<number, Set<Promise<void>>>()
    let finish = (): void => {}
    const push = new Promise<void>((resolve) => {
      finish = resolve
    })
    trackCloudPush(map, 4, push)
    expect(map.get(4)?.size).toBe(1)
    map.delete(4)
    finish()
    await push
    expect(map.has(4)).toBe(false)
  })
})

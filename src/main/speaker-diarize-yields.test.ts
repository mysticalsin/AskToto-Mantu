import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { isPackaged: false, getPath: () => '/tmp' } }))
vi.mock('./logger', () => ({ mainLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() }, auditLog: vi.fn() }))

import type { DiarizedSpeakerSegment } from './speaker-embedding-client'
import { createSpeakerId } from './speaker-id'
import { refineDiarizationWithVBx } from './speaker-vbx'

/** Three invented voices with a little deterministic noise, one short turn each. */
function turns(count: number): DiarizedSpeakerSegment[] {
  let seed = 1
  const noise = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5
  const voices = [0, 1, 2].map(() => Float32Array.from({ length: 64 }, noise))
  return Array.from({ length: count }, (_, i) => ({
    startSec: i * 3.5,
    endSec: i * 3.5 + 3,
    speaker: `S${i % 3}`,
    overlap: false,
    nonOverlappedRatio: 1,
    embedding: Float32Array.from(voices[(i >> 1) % 3]!, (v) => v + noise() * 0.6)
  }))
}

describe('speaker clustering after a meeting', () => {
  it('lets the main process handle other work while it clusters, and gives the same answer', async () => {
    const segments = turns(300)
    let turnsOfTheLoop = 0
    let clustering = false
    const count = (): void => {
      if (!clustering) return
      turnsOfTheLoop += 1
      setImmediate(count)
    }
    const speakerId = createSpeakerId({
      diarizeSegments: async () => {
        clustering = true
        setImmediate(count)
        return segments
      }
    })

    const result = await speakerId.diarizeAudio(new Float32Array(16), { owner: 'import' })
    clustering = false

    // A turn between the heavy parts of each pass, not only between passes: with 3000 segments a whole pass holds
    // the main process longer than a frame.
    expect(turnsOfTheLoop).toBeGreaterThan(25)
    expect(result?.segments).toEqual(refineDiarizationWithVBx(segments).segments)
  })
})

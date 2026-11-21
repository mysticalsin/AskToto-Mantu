import { performance } from 'node:perf_hooks'
import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from './ipc'
import { applySpeakerNames, type VttEntry } from './transcript-align'

const WORDS = [
  'alpha',
  'bravo',
  'charlie',
  'delta',
  'echo',
  'foxtrot',
  'golf',
  'hotel',
  'india',
  'juliet',
  'kilo',
  'lima',
  'mike',
  'november',
  'oscar',
  'papa',
  'quebec',
  'romeo',
  'sierra',
  'tango',
  'budget',
  'timeline',
  'customer',
  'renewal',
  'security',
  'deploy',
  'invoice',
  'roadmap',
  'hiring',
  'latency',
  'speaker',
  'meeting',
  'action',
  'owner',
  'friday',
  'platform'
]

function lineText(i: number, n = 14): string {
  const words: string[] = []
  for (let k = 0; k < n; k++) words.push(WORDS[(i * 3 + k * 5) % WORDS.length]!)
  return words.join(' ')
}

function collapsed(): { lines: TranscriptLine[]; entries: VttEntry[] } {
  const lines: TranscriptLine[] = []
  const entries: VttEntry[] = []
  for (let i = 0; i < 2000; i++) {
    lines.push({ speaker: 'them', text: lineText(i, 8), t: 0, name: 'Speaker 1' })
    entries.push({
      name: i % 2 === 0 ? 'Ada Lovelace' : 'Grace Hopper',
      text: lineText(i + 1, 8),
      tSec: 0
    })
  }
  return { lines, entries }
}

describe('applySpeakerNames budgets', () => {
  it('finishes 2000 lines that share one timestamp in under 50 ms', () => {
    const { lines, entries } = collapsed()
    applySpeakerNames(lines, entries)
    const samples: number[] = []
    for (let i = 0; i < 5; i++) {
      const started = performance.now()
      applySpeakerNames(lines, entries)
      samples.push(performance.now() - started)
    }
    samples.sort((a, b) => a - b)
    const median = samples[2]!
    expect(median).toBeLessThanOrEqual(50)
  })
})

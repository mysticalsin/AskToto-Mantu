import { createHash } from 'node:crypto'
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
const NAMES = ['Ada Lovelace', 'Grace Hopper', 'Alan Turing', 'Barbara Liskov']

function lineText(i: number, n = 14): string {
  const words: string[] = []
  for (let k = 0; k < n; k++) words.push(WORDS[(i * 3 + k * 5) % WORDS.length]!)
  return words.join(' ')
}

function realistic(): { lines: TranscriptLine[]; entries: VttEntry[]; operatorName: string } {
  const lines: TranscriptLine[] = []
  const entries: VttEntry[] = []
  for (let i = 0; i < 1200; i++) {
    const t = i * 6000
    const text = lineText(i)
    const speaker = i % 4 === 0 ? 'you' : 'them'
    const line: TranscriptLine = { speaker, text, t }
    if (speaker === 'them') line.name = `Speaker ${(i % 3) + 1}`
    if (i % 17 === 0) line.name = 'Already Named'
    lines.push(line)
    entries.push({
      name: speaker === 'you' ? 'Alex Operator' : NAMES[i % NAMES.length]!,
      text,
      tSec: t / 1000 + ((i % 5) - 2) * 0.4
    })
  }
  return { lines, entries, operatorName: 'Alex Operator' }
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

function nameChecksum(lines: readonly TranscriptLine[]): string {
  return createHash('sha256')
    .update(lines.map((line) => line.name || '').join('\n'))
    .digest('hex')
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

  it('keeps the measured names for a realistic 2 h transcript', () => {
    const fix = realistic()
    const out = applySpeakerNames(fix.lines, fix.entries, { operatorName: fix.operatorName })
    expect(out.named).toBe(282)
    expect(nameChecksum(out.lines)).toBe('16ed67237d9c097ffc9917eb7e85be3a36547879740df2e81093341f18216401')
  })

  it('keeps the measured names when all 2000 timestamps are equal', () => {
    const { lines, entries } = collapsed()
    const out = applySpeakerNames(lines, entries)
    expect(out.named).toBe(2000)
    expect(nameChecksum(out.lines)).toBe('63a983db25b1b6885ab92c875051ea3913ad766ce4a7d87bf2f7feb026e8d474')
  })
})

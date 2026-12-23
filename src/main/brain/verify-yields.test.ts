/**
 * Checking a long meeting's reading takes long enough to freeze the windows: the main process must get turns while it
 * runs.
 */
import { describe, it, expect, vi } from 'vitest'
import { readExtraction } from './cheapest-first'

vi.mock('electron')

const THINGS = ['budget', 'launch', 'team', 'review', 'client', 'contract', 'migration', 'platform', 'report', 'audit']
const thing = (i: number): string => THINGS[i % THINGS.length]
const LINES = Array.from(
  { length: 2000 },
  (_, i) =>
    `**[${i}] Them:** The ${thing(i)} ${thing(i + 3)} is on the ${(i % 27) + 1}th of March for ${i % 80} percent of ` +
    `the ${thing(i + 7)}${i % 40 === 0 ? '. It is on the 5th, sorry, the 12th' : ''}.`
)

describe('reading a long meeting', () => {
  it('lets the main process run while the reading is checked', async () => {
    let turns = 0
    let replied = false
    let done = false
    const tick = (): void => {
      if (replied) turns++
      if (!done) setImmediate(tick)
    }
    setImmediate(tick)
    const transcript = LINES.join('\n')
    const reply = JSON.stringify({
      commitments: Array.from({ length: 20 }, (_, i) => ({
        text: `Send the ${thing(i)} on the 5th`,
        by: 'them',
        due_hint: '',
        quote: `we will circle back on the ${thing(i)} with somebody else entirely`,
        confidence: 'EXTRACTED'
      }))
    })

    const out = await readExtraction({
      fit: { size: transcript.length, local: false },
      transcriptMd: transcript,
      sourceFile: 'long.md',
      rules: '',
      prepare: () => [transcript],
      cheap: null,
      complete: async () => {
        replied = true
        return { text: reply, provider: 'anthropic' }
      }
    })
    done = true

    expect(out.extraction.commitments).toHaveLength(20)
    expect(turns).toBeGreaterThanOrEqual(3)
  })
})

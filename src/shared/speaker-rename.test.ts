import { describe, expect, it } from 'vitest'
import { RenameSpeakerPayloadSchema, renameSpeakerLines } from './speaker-rename'

const lines = [
  { speaker: 'them', name: 'Speaker 1', text: 'a', t: 1 },
  { speaker: 'them', text: 'b', t: 2 },
  { speaker: 'you', text: 'c', t: 3 }
]

describe('renaming a speaker of a saved meeting', () => {
  it('renames every line shown under that label and no other', () => {
    const out = renameSpeakerLines(lines, 'Speaker 1', 'Dana Reyes')
    expect(out.renamed).toBe(1)
    expect(out.lines.map((l) => (l as { name?: string }).name)).toEqual(['Dana Reyes', undefined, undefined])
    expect(renameSpeakerLines(lines, 'Them', 'Sam').renamed).toBe(1)
  })

  it('keeps the saved line format safe', () => {
    const parsed = RenameSpeakerPayloadSchema.parse({ file: 'a.md', from: 'Them', to: ' Dana (Acme)\nReyes ' })
    expect(parsed.to).toBe('Dana Acme Reyes')
    expect(RenameSpeakerPayloadSchema.safeParse({ file: 'a.md', from: 'Them', to: '()' }).success).toBe(false)
  })
})

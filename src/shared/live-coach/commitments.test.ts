import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '../transcript-line'
import { detectCommitment } from './commitments'

const T = 1_700_000_000_000
const line = (speaker: TranscriptLine['speaker'], text: string) => ({ speaker, text, t: T }) as TranscriptLine

describe('detectCommitment', () => {
  it('reads a first person promise on a you line', () => {
    const found = detectCommitment(line('you', "I'll send you the deck tomorrow"))
    expect(found).toMatchObject({ by: 'you', t: T })
    expect(found?.text).toContain('send you the deck')
  })

  it('reads French promises and let me phrases', () => {
    expect(detectCommitment(line('you', "Je t'envoie le fichier ce soir"))).toMatchObject({ by: 'you' })
    expect(detectCommitment(line('you', 'Je vous envoie le compte rendu'))).not.toBeNull()
    expect(detectCommitment(line('you', 'On se revoit jeudi'))).not.toBeNull()
    expect(detectCommitment(line('you', 'Let me check with Marie'))).not.toBeNull()
    expect(detectCommitment(line('you', 'Je vais préparer une offre'))).not.toBeNull()
  })

  it('mirrors the rule for the other side', () => {
    expect(detectCommitment(line('them', "I'll send you the deck tomorrow"))).toMatchObject({ by: 'them' })
  })

  it('does not match a negation, a condition or a question', () => {
    expect(detectCommitment(line('you', 'I will not send anything'))).toBeNull()
    expect(detectCommitment(line('you', 'If I send it'))).toBeNull()
    expect(detectCommitment(line('you', 'Will you send it?'))).toBeNull()
  })

  it('ignores provisional lines and unknown speakers', () => {
    expect(detectCommitment({ ...line('you', "I'll send it"), provisional: true })).toBeNull()
    expect(detectCommitment(line('unknown', "I'll send it"))).toBeNull()
  })

  it('returns the sentence that holds the promise, clipped cleanly on a word boundary within 120 characters', () => {
    const long = `I'll send ${'the long attachment '.repeat(20)}`
    const found = detectCommitment(line('you', `Thanks for that. ${long}`))
    expect(found).not.toBeNull()
    expect(found!.text.length).toBeLessThanOrEqual(120)
    expect(found!.text.endsWith('…')).toBe(true)
    expect(found!.text.startsWith("I'll send")).toBe(true)
  })

  it('filters bare non-actionable fragments and preserves real remote speaker names (MET-020)', () => {
    expect(detectCommitment(line('you', 'Je vais voir.'))).toBeNull()
    expect(detectCommitment(line('you', 'Let me check.'))).toBeNull()
    expect(detectCommitment(line('them', 'On se voit.'))).toBeNull()
    const named = detectCommitment({
      speaker: 'them',
      name: 'Sarah Poncet',
      text: "Euh, du coup je t'envoie le budget détaillé vendredi matin.",
      t: T
    } as TranscriptLine)
    expect(named).toMatchObject({
      by: 'them',
      ownerName: 'Sarah Poncet'
    })
    expect(named?.text).toMatch(/^Je t'envoie le budget/)
  })
})

import { describe, expect, it } from 'vitest'
import { coachRequestPrompt, coachTranscriptText } from './coach-transcript'

const KNOWN = ['Ana', 'Beatriz', 'José', 'Zoë Müller', 'Mark']

describe('coach transcript name redaction', () => {
  it('removes known names, mentions, and emails from the coach request', () => {
    const prompt = coachRequestPrompt(
      'Coach from the transcript alone.',
      'Hi Ana, @Beatriz, José, Zoë Müller, Mark, ada@example.com',
      KNOWN
    )
    for (const secret of ['Hi Ana', '@Beatriz', 'José', 'Zoë Müller', 'Mark', 'ada@example.com']) {
      expect(prompt).not.toContain(secret)
    }
    expect(prompt).toContain('[name]')
    expect(prompt).toContain('[email]')
  })

  it('does not redact when no names are known, and does not redact a name inside another word', () => {
    expect(coachTranscriptText('Hi Ana and banana', [])).toBe('Hi Ana and banana')
    expect(coachTranscriptText('banana', ['Ana'])).toBe('banana')
    expect(coachTranscriptText('marketing plan', ['Mark'])).toBe('marketing plan')
  })

  it('redacts generated names and emails, including accents, and keeps substring carriers', () => {
    const rand = mulberry32(0x61344)
    const pieces = ['Ana', 'José', 'Zoë', 'Müller', 'Beatriz', 'Mark', 'Åsa', 'Renée']
    for (let i = 0; i < 40; i++) {
      const first = pieces[Math.floor(rand() * pieces.length)]!
      const last = pieces[Math.floor(rand() * pieces.length)]!
      const full = `${first} ${last}`
      const local = `user${Math.floor(rand() * 10000)}`
      const email = `${local}@example.com`
      const spoken = `Hello ${full}, mail ${email}, note x${first}x`
      const out = coachTranscriptText(spoken, [full])
      expect(out).not.toContain(full)
      expect(out).not.toContain(email)
      expect(out).toContain(`x${first}x`)
    }
  })
})

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

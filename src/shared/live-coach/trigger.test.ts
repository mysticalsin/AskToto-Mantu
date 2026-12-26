import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '../transcript-line'
import { COACH_WINDOW_MAX_LINES } from './analysis'
import { hasUrgentSignal, recentWindow } from './trigger'

describe('recentWindow', () => {
  it('sends no more lines than the request accepts, keeping the newest', () => {
    const lines: TranscriptLine[] = Array.from({ length: 120 }, (_, i) => ({
      speaker: i % 2 ? 'you' : 'them',
      text: `line ${i}`,
      t: 1_000 + i * 500
    }))
    const sent = recentWindow(lines)
    expect(sent).toHaveLength(COACH_WINDOW_MAX_LINES)
    expect(sent[sent.length - 1]?.text).toBe('line 119')
  })
})

describe('hasUrgentSignal, the French word for nobody', () => {
  const heard = (text: string): boolean => hasUrgentSignal([{ speaker: 'them', text, t: 1_000 }], 0)

  it.each([
    'Il y aura une personne de notre côté',
    'La personne qui gère le projet arrive',
    'On se voit en personne',
    'Chaque personne aura son accès',
    'A person from our side will join'
  ])('does not call on "%s"', (text) => {
    expect(heard(text)).toBe(false)
  })

  it.each([
    "Personne n'a repris le sujet",
    "Il n'y a personne pour le faire",
    "J'ai personne sur ce point",
    'Y a personne côté client'
  ])('calls on "%s"', (text) => {
    expect(heard(text)).toBe(true)
  })
})

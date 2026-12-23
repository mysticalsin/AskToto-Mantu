import { describe, expect, it } from 'vitest'
import { detectCommitment } from './commitments'

const said = (text: string): string | undefined => detectCommitment({ speaker: 'you', text, t: 1 })?.text

describe('what is done on the spot is not a promise', () => {
  it.each([
    'Let me share my screen so you can see the plan.',
    'I will share my screen now, one second.',
    'Let me ask you a question about your current setup.',
    'Let me check if I understood you correctly.',
    'Je vais vous partager mon écran maintenant.',
    'Je vais vous faire une petite démonstration rapide.'
  ])('%s', (text) => {
    expect(said(text)).toBeUndefined()
  })

  it.each([
    'Let me ask my manager about the discount.',
    'I will check with finance and come back to you.',
    'Je vais vous envoyer la proposition demain.'
  ])('still keeps: %s', (text) => {
    expect(said(text)).toBeDefined()
  })
})

describe('a screen recording is something to send, not something done on the spot', () => {
  it('keeps the promise', () => {
    expect(said('I will share the screen recording with your team.')).toBeDefined()
  })
})

import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '@shared/ipc'
import { correctTaskOwners } from './recap-task-owners'

const said = (text: string, name?: string, t = 1): TranscriptLine => ({
  speaker: 'them',
  text,
  t,
  ...(name ? { name } : {})
})

const doc = (task: string): string =>
  `# Pricing\n\n## Notes & follow-ups\n\n## Overview\nPricing.\n\n## Action items\n${task}\n\n## Open questions\nNone.\n\n` +
  '## Full transcript\n\n[00:00] Them: I will send the revised quote\n'

const QUOTE = "I'll send the revised quote to the client by Friday"

describe('task owners once the voices have names', () => {
  it('gives a task with no owner to the person who took it on', () => {
    const out = correctTaskOwners(doc('- Send the revised quote | Due: Friday'), [said(QUOTE, 'Dana Reyes')])
    expect(out).toContain('- Send the revised quote | Owner: Dana Reyes | Due: Friday')
  })

  it('replaces the wrong person', () => {
    const out = correctTaskOwners(doc('- Send the revised quote | Owner: Sam | Due: Friday'), [
      said('Thanks Sam, that helps', 'Dana Reyes'),
      said(QUOTE, 'Dana Reyes', 2)
    ])
    expect(out).toContain('| Owner: Dana Reyes | Due: Friday')
    expect(out).not.toContain('Owner: Sam')
  })

  it('reads a French promise', () => {
    const out = correctTaskOwners(doc('- Envoyer le devis révisé'), [
      said('Je vais envoyer le devis révisé demain', 'Camille Roux')
    ])
    expect(out).toContain('- Envoyer le devis révisé | Owner: Camille Roux')
  })

  it.each([
    ['two people took it on', [said(QUOTE, 'Dana Reyes'), said(QUOTE, 'Sam Cole', 2)]],
    ['the line still names nobody', [said(QUOTE)]],
    ['the voice is only numbered', [said(QUOTE, 'Speaker 2')]],
    ['it is a refusal', [said("I can't send the revised quote", 'Dana Reyes')]],
    ['it is handed to someone', [said("I'll ask Sam to send the revised quote", 'Dana Reyes')]],
    ['it is another subject', [said("I'll book the room", 'Dana Reyes')]]
  ])('leaves the task alone when %s', (_why, lines) => {
    const text = doc('- Send the revised quote | Owner: Sam')
    expect(correctTaskOwners(text, lines)).toBe(text)
  })

  it.each([
    'Let me know when you send the revised quote',
    'I need to know if you sent the revised quote',
    'I can see you sent the revised quote',
    "I'll wait for you to send the revised quote",
    "I'll let Sam send the revised quote",
    "I don't think I can send the revised quote",
    "I'm not sure I will send the revised quote",
    'I will never send the revised quote',
    'I need to make sure you send the revised quote',
    'Do you think I should say I will send the revised quote?',
    "I'll book the room. Sam sends the revised quote.",
    'Je dois savoir si tu as envoyé le devis révisé, send the revised quote',
    'Je vais te laisser send the revised quote'
  ])('names nobody from "%s"', (words) => {
    const text = doc('- Send the revised quote | Owner: Sam')
    expect(correctTaskOwners(text, [said(words, 'Dana Reyes')])).toBe(text)
  })

  it('still reads a promise that carries a condition or comes after other talk', () => {
    for (const words of [
      "If that works, I'll send the revised quote",
      'Good point. Let me send the revised quote when you approve',
      "Can you hear me? I'll send you the revised quote"
    ]) {
      expect(correctTaskOwners(doc('- Send the revised quote'), [said(words, 'Dana Reyes')])).toContain(
        'Owner: Dana Reyes'
      )
    }
  })

  it('names nobody when two people took it on, however closely each said it', () => {
    const text = doc('- Send the revised quote to the client | Owner: Sam')
    const lines = [
      said("I'll send the revised quote to the client", 'Dana Reyes'),
      said('I can send the revised quote', 'Sam Cole', 2)
    ]
    expect(correctTaskOwners(text, lines)).toBe(text)
  })

  it('leaves a task alone when the name of its line did not change', () => {
    const lines = [said(QUOTE, 'Dana Reyes')]
    const edited = doc('- Send the revised quote | Owner: Alex')
    expect(correctTaskOwners(edited, lines, lines)).toBe(edited)
    expect(correctTaskOwners(edited, lines, [said(QUOTE)])).toContain('Owner: Dana Reyes')
  })

  it('never touches anything outside the tasks', () => {
    const text = doc('None.').replace('Pricing.\n', '- Send the revised quote\n')
    expect(correctTaskOwners(text, [said(QUOTE, 'Dana Reyes')])).toBe(text)
  })
})

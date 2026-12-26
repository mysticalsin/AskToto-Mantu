import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from './transcript-line'
import { certainOwners } from './recap-certain-owners'

const them = (name: string, text: string): TranscriptLine => ({ speaker: 'them', text, t: 1, name })
const LINES = [them('Marie', 'Je vous envoie le contrat vendredi.'), them('Paul', 'Moi je vais relire le budget.')]
const SAID = '"Je vous envoie le contrat vendredi"'

describe('a citation written in another shape is still never shown or saved', () => {
  it.each([
    [`1. Send the contract | Owner: Marie | Said: ${SAID}`, '1. Send the contract | Owner: Marie'],
    [`1. Send the contract | Owner: Paul | Said: ${SAID}`, '1. Send the contract'],
    [
      '2) Send the contract | Owner: Marie | Said: Je vous envoie le contrat vendredi',
      '2) Send the contract | Owner: Marie'
    ],
    [`- Send the contract | Said: ${SAID} | Owner: Marie | Said: ${SAID}`, '- Send the contract | Owner: Marie'],
    [`They agreed on the contract. | Said: ${SAID}`, 'They agreed on the contract.'],
    [`- Send the contract | Owner: Marie\n  Said: ${SAID}`, '- Send the contract'],
    [`- Send the contract | Owner: Marie\n  - Said: ${SAID}\n- Next task`, '- Send the contract\n- Next task']
  ])('%s', (written, kept) => {
    const out = certainOwners(`## Action items\n${written}`, LINES)
    expect(out).toBe(`## Action items\n${kept}`)
  })

  it('takes off a citation in brackets, also when the owner stays', () => {
    const lines = [them('Marie', "I'll send the contract.")]
    const row = '- Send the contract | Owner: Marie (Said: "I\'ll send the contract") | Due: Friday'
    expect(certainOwners(row, lines)).toBe('- Send the contract | Owner: Marie | Due: Friday')
  })

  it('takes citations off a numbered row when there are no lines to check it', () => {
    expect(certainOwners('1. Send it | Owner: Sam | Said: I will send it', [])).toBe('1. Send it | Owner: Sam')
  })

  it("leaves a person's own line that starts with Said when no task precedes it", () => {
    const notes = '## Notes\nSaid: "we ship in May"'
    expect(certainOwners(notes, [])).toBe(notes)
  })
})

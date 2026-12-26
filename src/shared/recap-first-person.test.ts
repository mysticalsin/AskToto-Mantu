import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from './transcript-line'
import { certainOwners } from './recap-certain-owners'
import { withSavedOwners } from './recap-saved-owners'

const you = (text: string): TranscriptLine => ({ speaker: 'you', text, t: 1 })
const them = (text: string): TranscriptLine => ({ speaker: 'them', text, t: 2 })

describe('first person means the speaker of the line and nobody else', () => {
  it.each([
    ["I'll send the contract.", 'Nadia has the last version.', '- Send the contract', '"I\'ll send the contract"'],
    [
      "J'envoie le contrat demain.",
      'Nadia a la dernière version.',
      '- Envoyer le contrat',
      '"J\'envoie le contrat demain"'
    ],
    [
      "J'envoie le contrat demain.",
      'Nadia has the last version.',
      '- Send the contract',
      '"J\'envoie le contrat demain"'
    ]
  ])('%s gives no task to a person only the other side mentions', (mine, theirs, task, said) => {
    const out = certainOwners(`${task} | Owner: Nadia | Said: ${said}`, [them(theirs), you(mine)])
    expect(out).toBe(task)
  })

  it("keeps the user's own name on their own microphone line, although nobody says it", () => {
    const row = '- Send the contract | Owner: Alex'
    const mine: TranscriptLine = { ...you("I'll send the contract."), name: 'Alex Martin' }
    expect(certainOwners(row, [them('Good morning.'), mine])).toBe(row)
  })

  it("keeps the user's own name when the other side calls them by it", () => {
    const row = '- Send the contract | Owner: Alex'
    expect(certainOwners(row, [them('Hi Alex, thanks for joining.'), you("I'll send the contract.")])).toBe(row)
  })
})

describe('an open Review takes the owners the saved file gained', () => {
  const shown = '## Next steps\n- Send the contract | Due: Friday\n- Book the room'
  it('adds them to the same tasks and changes nothing else', () => {
    const file = '## Next steps\n- Send the contract | Owner: Marie | Due: Friday\n- Book another room | Owner: Paul'
    expect(withSavedOwners(shown, file)).toBe(
      '## Next steps\n- Send the contract | Owner: Marie | Due: Friday\n- Book the room'
    )
    expect(withSavedOwners(shown, undefined)).toBe(shown)
  })
})

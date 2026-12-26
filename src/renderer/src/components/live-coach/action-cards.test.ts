import { describe, expect, it } from 'vitest'
import type { CaptureItem } from '@shared/live-coach/types'
import { actionItemFor, agendaLineFor, emailDraftFor, teamsMessageFor } from './action-cards'

const mine: CaptureItem = {
  kind: 'commitment',
  text: "I'll send you the deck by Friday.",
  t: 1_700_000_080_000,
  by: 'you',
  source: 'local'
}
const tomorrow: CaptureItem = { ...mine, text: "I'll send you the deck tomorrow." }
const undated: CaptureItem = { ...mine, text: "I'll send you the deck." }
const theirs: CaptureItem = { ...mine, text: 'Je vous envoie le fichier ce soir.', by: 'them' }
const unsaid: CaptureItem = { ...mine, by: null }
const DASHES = [String.fromCharCode(0x2014), String.fromCharCode(0x2013)]

describe('emailDraftFor', () => {
  it('starts the subject with Follow-up and names the meeting when it has a title', () => {
    expect(emailDraftFor(mine, 'Weekly sync').subject).toBe('Follow-up: Weekly sync')
    expect(emailDraftFor(mine, null).subject).toBe('Follow-up')
  })

  it('quotes the commitment in the body, with no recipient and no dash', () => {
    for (const c of [mine, theirs, unsaid]) {
      const { body } = emailDraftFor(c, 'Weekly sync')
      expect(body).toContain(c.text)
      for (const dash of DASHES) expect(body.includes(dash)).toBe(false)
      expect(body).not.toMatch(/^(hi|hello|dear)\b/i)
    }
  })

  it('says whose promise it is', () => {
    expect(emailDraftFor(mine, null).body).toContain('I would')
    expect(emailDraftFor(theirs, null).body).toContain('your side')
  })
})

describe('teamsMessageFor', () => {
  it('is one paragraph under 400 characters that holds the commitment', () => {
    for (const c of [mine, theirs, unsaid, { ...mine, text: 'x'.repeat(120) }]) {
      const message = teamsMessageFor(c)
      expect(message).toContain(c.text)
      expect(message).not.toMatch(/[\r\n]/)
      expect(message.length).toBeLessThan(400)
      for (const dash of DASHES) expect(message.includes(dash)).toBe(false)
    }
  })
})

describe('agendaLineFor', () => {
  it('is one plain line with the commitment and who made it', () => {
    expect(agendaLineFor(mine)).toBe("Follow up: I'll send you the deck by Friday. (you)")
    expect(agendaLineFor(theirs)).toBe('Follow up: Je vous envoie le fichier ce soir. (them)')
    expect(agendaLineFor(unsaid)).toBe("Follow up: I'll send you the deck by Friday.")
  })
})

describe('actionItemFor', () => {
  it('owns your own commitment with the label given and takes the date from the line', () => {
    expect(actionItemFor(mine, 'Tony')).toEqual({ text: mine.text, owner: 'Tony', dueText: 'by Friday' })
  })

  it('takes a spoken day such as tomorrow as the date', () => {
    expect(actionItemFor(tomorrow, 'Tony').dueText).toBe('tomorrow')
  })

  it('leaves the date empty when the line gives none', () => {
    expect(actionItemFor(undated, 'Tony')).toEqual({ text: undated.text, owner: 'Tony', dueText: null })
  })

  it('never invents an owner for their commitment or an unknown speaker', () => {
    expect(actionItemFor(theirs, 'Tony').owner).toBeNull()
    expect(actionItemFor(unsaid, 'Tony').owner).toBeNull()
  })

  it('reads a French date phrase', () => {
    const item = actionItemFor({ ...theirs, text: "Je vous l'envoie d'ici la semaine prochaine." }, 'Tony')
    expect(item.dueText).toBe("d'ici")
  })
})

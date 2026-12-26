import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from './transcript-line'
import { certainOwners } from './recap-certain-owners'
import { citedLineShows } from './recap-owner-evidence'

const you = (text: string): TranscriptLine => ({ speaker: 'you', text, t: 1 })
const them = (name: string, text: string): TranscriptLine => ({
  speaker: 'them',
  text,
  t: 1,
  ...(name ? { name } : {})
})

/** French speech, English summary. */
const FRENCH = [
  you('Bonjour Marie, bonjour Paul. On reprend le dossier.'),
  them('Marie', 'Je vous envoie le contrat vendredi.'),
  them('Paul', 'Moi je vais relire le budget avant lundi.'),
  you('Paul, tu peux réserver la salle pour mardi ?'),
  them('Paul', "Oui, d'accord.")
]
/** English speech, French summary. */
const ENGLISH = [
  you('Thanks both, let us wrap up.'),
  them('Sarah', "I'll send you the signed agreement on Monday."),
  you('Tom, can you book the room for the workshop?')
]

const task = (line: string): string => `## Action items\n${line}`
const kept = (lines: TranscriptLine[], line: string): string => certainOwners(task(line), lines).split('\n')[1]

describe('a cited transcript line shows who owns a task, in any language', () => {
  it.each([
    [FRENCH, '- Send the contract | Owner: Marie', 'Je vous envoie le contrat vendredi'],
    [FRENCH, '- Proofread the budget | Owner: Paul', 'je vais relire le budget'],
    [FRENCH, '- Book the meeting room | Owner: Paul', 'Paul, tu peux réserver la salle'],
    [ENGLISH, "- Envoyer l'accord signé | Owner: Sarah", "I'll send you the signed agreement"],
    [ENGLISH, "- Réserver la salle de l'atelier | Owner: Tom", 'Tom, can you book the room']
  ])('keeps the owner the cited line shows, and hides the citation', (lines, row, said) => {
    expect(kept(lines, `${row} | Said: "${said}" | Due: Friday`)).toBe(`${row} | Due: Friday`)
  })

  it('keeps the owner whose bare yes answers a request by name', () => {
    const lines = [you('Lena, please also check the figures with finance.'), them('Lena', 'Okay.')]
    expect(kept(lines, '- Vérifier les chiffres | Owner: Lena | Said: "Okay."')).toBe(
      '- Vérifier les chiffres | Owner: Lena'
    )
  })

  it.each([
    // Another voice said the cited line.
    [FRENCH, '- Send the contract', 'Paul', 'Je vous envoie le contrat vendredi'],
    // The line was never said.
    [FRENCH, '- Send the contract', 'Marie', 'Marie va envoyer le contrat'],
    // The line only greets the person.
    [FRENCH, '- Send the contract', 'Marie', 'Bonjour Marie, bonjour Paul'],
    // The line is about another action.
    [FRENCH, '- Send the contract', 'Paul', 'je vais relire le budget'],
    // The user's own line does not give a task to somebody they name.
    [[...ENGLISH, you("I'll send Sarah the slides.")], '- Envoyer les diapos', 'Sarah', "I'll send Sarah the slides"],
    // Refused right after.
    [
      [you('Tom, can you book the room?'), them('Tom', "I can't, sorry.")],
      '- Réserver la salle',
      'Tom',
      'Tom, can you book the room'
    ],
    // Handed to somebody else later.
    [
      [them('Marie', "I'll send the contract."), you('Actually Paul will send the contract.')],
      '- Envoyer le contrat',
      'Marie',
      "I'll send the contract"
    ]
  ])('leaves the owner out when the cited line does not show it', (lines, row, owner, said) => {
    expect(kept(lines, `${row} | Owner: ${owner} | Said: "${said}"`)).toBe(row)
  })

  it('a word the speech recognition repeats does not hold the app up', () => {
    const line = (times: number) => them('Marie', `Je ${"m'en ".repeat(times)}de toute façon pour le contrat.`)
    const shows = (times: number) =>
      citedLineShows('de toute façon pour le contrat', 'marie', 'Send the contract', [line(times)], new Set())
    const start = performance.now()
    expect(shows(29)).toBe(shows(1))
    expect(performance.now() - start).toBeLessThan(1000)
  })

  it('hides citations when there are no lines to check them', () => {
    expect(certainOwners(task('- Send it | Owner: Sam | Said: "I will send it"'), [])).toBe(
      task('- Send it | Owner: Sam')
    )
  })
})

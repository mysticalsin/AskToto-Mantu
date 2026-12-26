import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from '@shared/transcript-line'
import { generatedNotes, micNamed, ownersAfterNaming } from './recap-task-owners'
import { formatTranscript } from './transcript-format'

/** Weak PC: the summary is written at Stop, the voices get their names later. */
const AT = new Date(2026, 0, 12, 14, 0, 0).getTime()
const line = (n: number, speaker: 'you' | 'them', text: string): TranscriptLine => ({ speaker, text, t: AT + n * 1000 })
const STOP = [
  line(0, 'you', 'Merci à tous, on commence.'),
  line(1, 'them', 'Je vous envoie le contrat vendredi.'),
  line(2, 'them', "I'll book the room for the workshop.")
]
const named = (french: string, english: string): TranscriptLine[] => [
  STOP[0],
  { ...STOP[1], name: french },
  { ...STOP[2], name: english }
]
const RECAP = [
  '## Next steps',
  '- Send the contract | Due: Friday | Said: "Je vous envoie le contrat vendredi"',
  '- Réserver la salle de l\'atelier | Owner: Nadia | Said: "I\'ll book the room for the workshop"'
].join('\n')

const saved = (lines: TranscriptLine[], recap = RECAP, extra = ''): string => {
  const notes = generatedNotes(recap, lines)
  const mark = notes.taskLines ? `task_lines: ${notes.taskLines}\n` : ''
  return `---\ntype: meeting-transcript\n${mark}${extra}---\n# M\n\n## Notes & follow-ups\n\n${notes.recap}\n\n## Full transcript\n\n${formatTranscript(lines)}\n`
}
const same = (doc: string): string => doc
const name = (doc: string, after: TranscriptLine[], before: TranscriptLine[] = STOP): string =>
  ownersAfterNaming(doc, after, before, same)

describe('owners dropped at Stop come back once the voices are named', () => {
  it('shows neither owner nor transcript words at Stop', () => {
    const doc = saved(STOP)
    const notes = doc.split('## Full transcript')[0]
    expect(notes).toContain('- Send the contract | Due: Friday\n')
    expect(notes).not.toContain('Owner:')
    expect(notes).not.toContain('envoie')
    expect(notes).not.toContain('book the room')
  })

  it('gives each task the voice that took it, across languages', () => {
    const out = name(saved(STOP), named('Marie Roy', 'Paul Diaz'))
    expect(out).toContain('- Send the contract | Owner: Marie Roy | Due: Friday')
    expect(out).toContain("- Réserver la salle de l'atelier | Owner: Paul Diaz")
  })

  it('follows a rename by hand after that', () => {
    const first = named('Marie Roy', 'Paul Diaz')
    const out = name(name(saved(STOP), first), named('Maria Roy', 'Paul Diaz'), first)
    expect(out).toContain('| Owner: Maria Roy | Due: Friday')
    expect(out).not.toContain('Marie Roy | Due')
  })

  it('never touches a task the person changed', () => {
    const edited = saved(STOP, RECAP, 'recap_edited: true\n')
      .replace('- Send the contract | Due: Friday', '- Send the contract | Owner: Sam | Due: Friday')
      .replace("- Réserver la salle de l'atelier", '- Réserver la grande salle')
    const out = name(edited, named('Marie Roy', 'Paul Diaz'))
    expect(out).toContain('- Send the contract | Owner: Sam | Due: Friday')
    expect(out).toContain('- Réserver la grande salle\n')
  })

  it('does not put back an owner the person removed', () => {
    const first = named('Marie Roy', 'Paul Diaz')
    const removed = name(saved(STOP), first)
      .replace(' | Owner: Marie Roy', '')
      .replace('---\n# M', 'recap_edited: true\n---\n# M')
    const out = name(removed, named('Maria Roy', 'Paul Diaz'), first)
    expect(out).toContain('- Send the contract | Due: Friday')
  })

  it('leaves a file from an earlier version as it was', () => {
    const old = saved(STOP).replace(/^task_lines:.*\n/m, '')
    expect(name(old, named('Marie Roy', 'Paul Diaz'))).toBe(old)
  })
})

describe('the microphone lines carry the name from the profile', () => {
  it('names only unnamed lines from the microphone, and nothing without a name', () => {
    const lines: TranscriptLine[] = [
      { speaker: 'you', text: 'one', t: 1 },
      { speaker: 'you', name: 'Dana', text: 'two', t: 2 },
      { speaker: 'them', text: 'three', t: 3 }
    ]
    expect(micNamed(lines, ' Alex Martin ').map((line) => line.name)).toEqual(['Alex Martin', 'Dana', undefined])
    expect(micNamed(lines, '  ')).toBe(lines)
  })
})

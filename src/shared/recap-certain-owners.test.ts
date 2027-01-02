import { describe, expect, it } from 'vitest'
import type { TranscriptLine } from './transcript-line'
import { certainOwners } from './recap-certain-owners'

const line = (speaker: 'you' | 'them', text: string, name?: string): TranscriptLine => ({
  speaker,
  text,
  t: 1,
  ...(name ? { name } : {})
})

/** A meeting with two voices on the other side, before any voice has a name. */
const call = (priya?: string, helene?: string): TranscriptLine[] => [
  line('them', 'Hi Alex, this is Priya from Northwind. Thank you for joining the call today.', priya),
  line('you', 'Thanks Priya, I would like to start with the budget for the pilot.'),
  line('them', 'Our budget for the pilot is 120,000 euros. We cannot go above that.', priya),
  line('them', 'This is Helene from legal. Our main concern is data residency.', helene),
  line('them', 'Good, I still need to sign off the data processing agreement before anything starts.', helene),
  line('you', 'I will send you the proposal and the agreement by Friday.'),
  line('them', 'Perfect. What is your price for an additional site if we add Lyon later?', priya),
  line('you', 'Let me check that and come back to you next week.')
]

const SUMMARY = [
  '## Topics',
  '- Legal: Priya still needs to sign off the data processing agreement before anything starts.',
  '- Alex will send the proposal and the data processing agreement by Friday.',
  '',
  '## Action items',
  '- Send the proposal and the data processing agreement | Owner: Alex | Due: Friday',
  '- Check pricing for an additional site and reply to Priya | Owner: Alex | Due: next week',
  '- Sign off the data processing agreement before the pilot starts | Owner: Priya',
  '- Approve the data processing agreement | Owner: Priya Raman',
  '',
  '## Open questions',
  "- Timing of Priya's data processing agreement sign-off, which must happen before anything starts."
].join('\n')

describe('a summary names a person for a task only when that is certain', () => {
  it('shows no owner and no name while the voice that took the task has none', () => {
    const out = certainOwners(SUMMARY, call())
    expect(out).toContain('- Legal: someone still needs to sign off the data processing agreement')
    expect(out).toContain('- Sign off the data processing agreement before the pilot starts\n')
    expect(out).toContain('- Approve the data processing agreement\n')
    expect(out).toContain('- Timing of the data processing agreement sign-off')
  })

  it('keeps what the user took on', () => {
    const out = certainOwners(SUMMARY, call())
    expect(out).toContain('- Alex will send the proposal and the data processing agreement by Friday.')
    expect(out).toContain('the data processing agreement | Owner: Alex | Due: Friday')
    expect(out).toContain('reply to Priya | Owner: Alex | Due: next week')
  })

  it('names the voice that took the task once it has a name', () => {
    const out = certainOwners(SUMMARY, call('Priya Raman', 'Helene Martin'))
    expect(out).toContain('- Legal: Helene Martin still needs to sign off')
    expect(out).toContain('before the pilot starts\n')
  })

  it('keeps an owner the words name', () => {
    const lines = [line('you', 'Priya, can you sign off the data processing agreement?')]
    const text = '- Sign off the data processing agreement | Owner: Priya'
    expect(certainOwners(text, lines)).toBe(text)
  })

  it('never touches the transcript, and changes nothing without lines', () => {
    const doc = `${SUMMARY}\n\n## Full transcript\n\n[00:00] Them: x | Owner: Priya\n`
    expect(certainOwners(doc, call())).toContain('x | Owner: Priya')
    expect(certainOwners(SUMMARY, [])).toBe(SUMMARY)
  })

  it('keeps a right name when another voice promised something else about the same thing', () => {
    const lines = [
      line('them', 'Hi, this is Priya.', 'Priya Raman'),
      line('you', 'I will send you the proposal and the agreement by Friday.')
    ]
    const text = [
      '- Priya will review the proposal and the agreement next week.',
      "- Priya's comments on the proposal and the agreement are welcome.",
      "- Alex will send Priya's revised proposal and agreement."
    ].join('\n')
    expect(certainOwners(text, lines)).toBe(text)
  })

  it('never rewrites a title the person gave the meeting', () => {
    const head =
      '---\ntitle: "Priya\'s data processing agreement"\n---\n\n# Priya will sign off the data processing agreement\n\n'
    const doc = `${head}## Notes & follow-ups\n\n- Priya still needs to sign off the data processing agreement.\n`
    const out = certainOwners(doc, call())
    expect(out.startsWith(head)).toBe(true)
    expect(out).toContain('- Someone still needs to sign off')
    expect(certainOwners(head, call())).toBe(head)
  })
})

import { describe, expect, it } from 'vitest'
import { parse } from './meeting-document'
import { retitledFromSummary, titleTakenFromSpeech } from './recap-speaker-renames'

const saved = (marker: string): string =>
  `---\ntitle: "Hi Dana, this is Sam from Northwind. Thank you…"\n${marker}---\n# Hi Dana, this is Sam from Northwind. Thank you…\n\n## Full transcript\n`

describe('a meeting with no invite is renamed by its summary', () => {
  it('knows a title quoted from the speech', () => {
    const lines = [{ text: 'Hi Dana, this is Sam from Northwind. Thank you for the time.' }]
    expect(titleTakenFromSpeech('Hi Dana, this is Sam from Northwind. Thank you…', 'meeting', lines)).toBe(true)
    expect(titleTakenFromSpeech('meeting meeting', 'meeting', lines)).toBe(true)
    expect(titleTakenFromSpeech('2026-10-26 planning call', 'meeting', lines)).toBe(false)
  })

  it('takes the summary title when the summary is saved after the meeting', () => {
    const doc = retitledFromSummary(parse(saved('title_from: speech\n'))!, '## Title: Northwind hosting terms\n')
    expect(doc.lines).toEqual(['title: "Northwind hosting terms"'])
    expect(doc.body).toContain('# Northwind hosting terms\n')
  })

  it('leaves a title the person or an invite gave', () => {
    const doc = parse(saved(''))!
    expect(retitledFromSummary(doc, '## Title: Northwind hosting terms\n')).toEqual(doc)
  })
})

import { describe, expect, it } from 'vitest'
import { parseRecapMarkdown } from './transcripts-recap'

const actions = (...lines: string[]) =>
  parseRecapMarkdown(`## Action items:\n${lines.map((l) => `- ${l}`).join('\n')}`).actionItems

describe('parseRecapMarkdown never cuts words out of an action item', () => {
  it('keeps a "by" that is not followed by a date', () => {
    for (const line of [
      'Reduce cost by 15%',
      'Follow up on the report requested by the client',
      'Review the proposal prepared by Sarah'
    ]) {
      expect(actions(line)).toEqual([{ text: line, owner: null, dueDateText: null }])
    }
  })

  it('still reads a date after "by"', () => {
    for (const due of [
      'Friday',
      'June 5',
      'next week',
      'end of Q3',
      'EOD',
      'the 15th',
      '2026-01-09',
      'tomorrow',
      '3pm'
    ]) {
      expect(actions(`Send the deck by ${due}`)).toEqual([{ text: 'Send the deck', owner: null, dueDateText: due }])
    }
  })

  it('takes a trailer as the owner only when it reads as one', () => {
    for (const line of ['Prepare the Q3 review - include churn numbers', 'Send the deck (draft v2)']) {
      expect(actions(line)).toEqual([{ text: line, owner: null, dueDateText: null }])
    }
    expect(actions('Book it — Bob', 'Book it (Speaker 2)', 'Book it (Ana de la Cruz)', 'Book it (you)')).toEqual(
      ['Bob', 'Speaker 2', 'Ana de la Cruz', 'you'].map((owner) => ({ text: 'Book it', owner, dueDateText: null }))
    )
  })

  it('lists no task for an empty section that names this meeting', () => {
    expect(actions('No action items were identified in this meeting.', 'None mentioned in this call.')).toEqual([])
  })

  it('keeps both lists when a heading appears twice', () => {
    const md = '## Action items:\n- Send the deck\n## Decisions:\n- Go\n## Action items:\n- Book the room'
    expect(parseRecapMarkdown(md).actionItems.map((a) => a.text)).toEqual(['Send the deck', 'Book the room'])
  })
})

describe('parseRecapMarkdown lists no task or owner that the summary did not name', () => {
  it('drops a row that only says there is nothing', () => {
    const empty = [
      'N/A',
      'n/a',
      'None',
      'Aucune',
      'Néant',
      's/o',
      '-',
      '**None.**',
      'Rien à signaler',
      'N/A | Owner: N/A'
    ]
    for (const line of empty) expect(actions(line)).toEqual([])
    expect(actions('1. None')).toEqual([])
  })

  it('keeps a task that only contains such a word', () => {
    for (const line of ['Replace every N/A cell in the sheet', 'None of the slides are final, fix them']) {
      expect(actions(line)).toEqual([{ text: line, owner: null, dueDateText: null }])
    }
  })

  it('takes "N/A" or "TBD" after "Owner:" as nobody', () => {
    for (const owner of ['N/A', 'TBD', '-']) {
      expect(actions(`Send the deck | Owner: ${owner}`)).toEqual([
        { text: 'Send the deck', owner: null, dueDateText: null }
      ])
    }
  })

  it('keeps Nil as a name', () => {
    expect(actions('Send the deck | Owner: Nil')).toEqual([{ text: 'Send the deck', owner: 'Nil', dueDateText: null }])
  })

  it('leaves the number of a list row in its text: what a person changed in the meeting record is found by it', () => {
    expect(parseRecapMarkdown('## Decisions\n1. Ship it\n2) Wait\n3. None').decisions).toEqual([
      '1. Ship it',
      '2) Wait'
    ])
  })

  it('reads a named team in brackets as the owner, not as part of the date', () => {
    expect(actions('Send the offer by Friday (Sales team)')).toEqual([
      { text: 'Send the offer', owner: 'Sales team', dueDateText: 'Friday' }
    ])
  })
})

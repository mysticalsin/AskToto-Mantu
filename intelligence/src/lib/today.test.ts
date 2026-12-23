import { describe, expect, it } from 'vitest'
import type { DashboardData } from '../types/data'
import { findTargets, newMeetings, openPromises, recentAccounts, todoRows } from './today'

const TODAY = '2026-12-22'
const promise = (text: string, by: string, date: string, extra: Record<string, string> = {}) => ({
  text,
  by,
  date,
  status: 'open',
  due_hint: '',
  quote: '',
  meeting: `${date}.md`,
  ...extra
})
const deal = (bid: string, account: string, commitments: unknown[], meetingDays: string[], outcome = 'open') => ({
  bid_id: bid,
  display_name: `${account} deal`,
  account,
  outcome,
  commitments,
  meetingDays,
  meetings: meetingDays.map((date) => ({ file: `${date}.md`, date, title: `${account} call` }))
})

const data = {
  deals: [
    deal('northwind', 'Northwind', [promise('Send two profiles', 'Alex Reed', '2026-09-01')], ['2026-09-01']),
    deal('contoso', 'Contoso', [
      promise('Send the revised proposal', 'you', '2026-12-10', { due_hint: 'by Friday' }),
      promise('Book the workshop', 'you', '2026-12-18'),
      promise('Send the budget range', 'them', '2026-12-21', { due_hint: 'after the board' }),
      promise('No source', 'you', '2026-12-01', { meeting: '' })
    ], ['2026-12-10', '2026-12-21']),
    deal('fabrikam', 'Fabrikam', [promise('Confirm the start date', 'you', '2026-12-01', { status: 'broken' })], ['2026-12-01']),
    deal('tailspin', 'Tailspin', [], ['2026-12-20']),
    deal('closed', 'Litware', [promise('Old work', 'you', '2026-01-01')], ['2026-01-01'], 'won')
  ],
  people: [{ slug: 'alex', name: 'Alex Reed', account: 'Northwind', meetings: [], commitments: [promise('Send two profiles', 'Alex Reed', '2026-09-01')] }],
  accounts: [
    { slug: 'contoso', name: 'Contoso', meetings: [{ file: 'a.md', date: '2026-12-21', title: 't' }] },
    { slug: 'northwind', name: 'Northwind', meetings: [{ file: 'b.md', date: '2026-09-01', title: 't' }] },
    { slug: 'tailspin', name: 'Tailspin', meetings: [{ file: 'c.md', date: '2026-12-20', title: 't' }] },
    { slug: 'empty', name: 'Empty', meetings: [] }
  ],
  calls: [
    { file: '2026-12-20.md', date: '2026-12-20', title: 'Tailspin call', dealBid: 'tailspin', category: 'sales', status: 'complete',
      objections: [{ category: 'price', objection: 'Day rate above the figure', resolved: 'open', quote: 'too high' }] }
  ],
  meetings_feed: [
    { slug: '2026-12-21-md', file: '2026-12-21.md', title24: 'Contoso kickoff', date: '2026-12-21', topics: [] },
    { slug: '2026-09-01-md', file: '2026-09-01.md', title24: 'Old call', date: '2026-09-01', topics: [] }
  ]
} as unknown as DashboardData

describe('Today', () => {
  it('orders one row per open deal: your promise, broken, objection, quiet', () => {
    const rows = todoRows(data, TODAY)
    expect(rows.map((r) => [r.kind, r.account])).toEqual([
      ['yours', 'Contoso'],
      ['broken', 'Fabrikam'],
      ['objection', 'Tailspin'],
      ['quiet', 'Northwind']
    ])
    expect(rows[0]).toMatchObject({ text: 'You promised: Send the revised proposal', days: 12, said: 'by Friday', meeting: '2026-12-10.md' })
  })

  it('lists open promises once, sourced, oldest first, without inventing a name or a date', () => {
    const { yours, theirs } = openPromises(data, TODAY)
    expect(yours.map((p) => p.text)).toEqual(['Old work', 'Send the revised proposal', 'Book the workshop'])
    expect(theirs.map((p) => [p.who, p.text])).toEqual([
      ['Alex Reed', 'Send two profiles'],
      ['their side, no name said', 'Send the budget range']
    ])
    expect(theirs[1]).toMatchObject({ said: 'after the board', days: 1 })
  })

  it('counts what each meeting of the last seven days added', () => {
    const fresh = newMeetings(data, TODAY)
    expect(fresh.since).toBe('2026-12-15')
    expect(fresh.rows).toEqual([expect.objectContaining({ title: 'Contoso kickoff', promises: 1, objections: 0 })])
  })

  it('offers the three most recently met accounts, and matches what is typed', () => {
    expect(recentAccounts(data).map((a) => a.label)).toEqual(['Contoso', 'Tailspin', 'Northwind'])
    expect(findTargets(data, 'alex').map((t) => [t.kind, t.label])).toEqual([['person', 'Alex Reed']])
    expect(findTargets(data, 'contoso').map((t) => t.kind)).toEqual(['account', 'deal'])
  })
})

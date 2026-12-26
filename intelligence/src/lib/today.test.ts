import { describe, expect, it } from 'vitest'
import type { DashboardData } from '../types/data'
import { dueText } from './dates'
import { findTargets, newMeetings, olderPromises, openPromises, recentAccounts, todoRows } from './today'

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

describe('a promise a later statement disputes', () => {
  it('keeps the words as said and gives no firm date', () => {
    const disputed = promise('Send the plan (unconfirmed)', 'you', '2026-12-10', { due_hint: 'by Friday' })
    const only = { ...data, deals: [deal('contoso', 'Contoso', [disputed], ['2026-12-10'])], people: [] }
    expect(openPromises(only as unknown as DashboardData, TODAY).yours.map((row) => row.due)).toEqual([''])
    expect(dueText('by Friday', '2026-12-10', TODAY, disputed.text)).toBe('said "by Friday"')
  })
})

describe('Today', () => {
  it('orders one row per open deal by what can be acted on now', () => {
    const { first, rest } = todoRows(data, TODAY)
    // "by Friday", said on Thursday 10 December, was due the next day: a date comes first. Then broken before
    // objection. Northwind's only promise is over 60 days old, so it has no row.
    expect([...first, ...rest].map((r) => [r.kind, r.account])).toEqual([
      ['due', 'Contoso'],
      ['broken', 'Fabrikam'],
      ['objection', 'Tailspin']
    ])
    expect(first[0]).toMatchObject({ text: 'You promised: Send the revised proposal', due: '2026-12-11', meeting: '2026-12-10.md' })
  })

  it('puts a stated date first and sums up old undated promises in one place', () => {
    const dated = {
      ...data,
      deals: [...data.deals, deal('dated', 'Vauclair', [promise('Sign the order', 'you', '2026-07-01', { due_hint: '2026-12-20' })], ['2026-07-01'])]
    } as unknown as DashboardData
    // Contoso's "by Friday" (11 December) is the earlier date.
    expect(todoRows(dated, TODAY).first[1]).toMatchObject({ kind: 'due', account: 'Vauclair', due: '2026-12-20' })
    expect(olderPromises(openPromises(dated, TODAY)).map((p) => p.text)).toEqual(['Old work', 'Send two profiles'])
  })

  it('shows at most two of a kind in the first lines', () => {
    const many = {
      ...data,
      calls: [],
      deals: ['a', 'b', 'c'].map((id) => deal(id, id, [promise(`Send ${id}`, 'you', '2026-12-20')], ['2026-12-20']))
    } as unknown as DashboardData
    const { first, rest } = todoRows(many, TODAY)
    expect([first.length, rest.length]).toEqual([2, 1])
  })

  it('lists open promises once, sourced, newest first, without inventing a name or a date', () => {
    const { yours, theirs } = openPromises(data, TODAY)
    expect(yours.map((p) => p.text)).toEqual(['Send the revised proposal', 'Book the workshop', 'Old work'])
    expect(theirs.map((p) => [p.who, p.text])).toEqual([
      ['their side, no name said', 'Send the budget range'],
      ['Alex Reed', 'Send two profiles']
    ])
    expect(theirs[0]).toMatchObject({ said: 'after the board', days: 1 })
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

describe('timing words become a date from the day of the meeting', () => {
  // Met on Wednesday 9 December with no calendar invite: the meeting's own day is all there is.
  const data = {
    deals: [deal('d1', 'Contoso', [promise('Send the quote', 'you', '2026-12-09', { due_hint: 'by Friday' })], ['2026-12-09'])],
    people: [],
    accounts: [],
    calls: [],
    meetings_feed: []
  } as unknown as DashboardData

  it('lists it as overdue, keeping the words said', () => {
    expect(openPromises(data, TODAY).yours[0]).toMatchObject({ due: '2026-12-11', said: 'by Friday', old: false })
    expect(todoRows(data, TODAY).first[0]).toMatchObject({ kind: 'due', due: '2026-12-11', said: 'by Friday' })
  })
})

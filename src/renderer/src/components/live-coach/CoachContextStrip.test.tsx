import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { COACH_NEWS_GAP, type CoachMeetingContext } from '@shared/live-coach/meeting-context'
import { CoachContextBody } from './CoachContextStrip'

const ready: CoachMeetingContext = {
  kind: 'ready',
  company: 'Northwind Example',
  accountId: 'northwind-example',
  people: [
    { name: 'Avery Quinn', role: 'Operations Lead' },
    { name: 'Sam Ortiz', role: null }
  ],
  deals: [{ name: 'Warehouse pilot', stage: 'Proposal' }],
  meetings: [
    {
      date: '2026-10-20',
      recap: 'Pricing review: security questionnaire still open',
      followUps: ['Send the pricing note']
    },
    { date: '2026-09-14', recap: 'Kickoff: warehouse pilot agreed', followUps: ['Send the pilot scope'] }
  ],
  wins: [{ text: 'A regional distributor cut receiving time after the same pilot.', source: 'Kickoff' }],
  news: [],
  newsGap: COACH_NEWS_GAP
}

describe('coach context strip', () => {
  it('shows the account, people, open deal, both meetings and the win, and no news block', () => {
    const html = renderToStaticMarkup(createElement(CoachContextBody, { value: ready }))
    expect(html).toContain('Northwind Example')
    expect(html).toContain('Avery Quinn, Operations Lead')
    expect(html).toContain('Sam Ortiz')
    expect(html).toContain('Warehouse pilot (Proposal)')
    expect(html).toContain('2026-10-20')
    expect(html).toContain('2026-09-14')
    expect(html).toContain('Send the pricing note')
    expect(html).toContain('cut receiving time')
    expect(html).not.toContain('data-coach-news')
    expect(html).not.toContain('animate')
    expect(html).not.toContain('transition')
    expect(html).toContain('aria-label="Customer context"')
  })

  it('shows the calm empty line and nothing else when the account is missing', () => {
    const html = renderToStaticMarkup(
      createElement(CoachContextBody, {
        value: {
          kind: 'none',
          company: 'Northwind Example',
          line: 'No history with Northwind Example yet',
          newsGap: COACH_NEWS_GAP
        }
      })
    )
    expect(html).toContain('No history with Northwind Example yet')
    expect(html).toContain('data-coach-empty')
    expect(html).not.toContain('Warehouse')
  })

  it('renders nothing for unavailable, empty, or a missing value, including on a narrow reading', () => {
    expect(renderToStaticMarkup(createElement(CoachContextBody, { value: null }))).toBe('')
    expect(renderToStaticMarkup(createElement(CoachContextBody, { value: { kind: 'unavailable' } }))).toBe('')
    expect(
      renderToStaticMarkup(createElement(CoachContextBody, { value: { kind: 'empty', newsGap: COACH_NEWS_GAP } }))
    ).toBe('')
  })

  it('shows a cached news headline and still no motion', () => {
    const html = renderToStaticMarkup(
      createElement(CoachContextBody, {
        value: {
          ...ready,
          news: [{ text: 'Sample warehouse opens.', source: 'Reuters', date: '2026-11-01' }],
          newsGap: null
        }
      })
    )
    expect(html).toContain('data-coach-news')
    expect(html).toContain('Sample warehouse opens.')
    expect(html).not.toContain('animate')
    expect(html).not.toContain('transition')
  })

  it('renders scannable account counts, people pills, deal stage chips, and structured meeting follow-ups', () => {
    const html = renderToStaticMarkup(createElement(CoachContextBody, { value: ready }))
    expect(html).toContain('data-coach-account')
    expect(html).toContain('2 people')
    expect(html).toContain('1 open deal')
    expect(html).toContain('data-coach-person')
    expect(html).toContain('data-coach-deal')
    expect(html).toContain('data-coach-meeting')
    expect(html).toContain('data-coach-followups')
    expect(html).toContain('truncate')
    expect(html).toContain('min-w-0')
  })

  it('shows the loading state with data-coach-loading and no motion', () => {
    const html = renderToStaticMarkup(
      createElement(CoachContextBody, { value: { kind: 'loading', title: 'Northwind sync' } })
    )
    expect(html).toContain('data-coach-context')
    expect(html).toContain('data-coach-loading')
    expect(html).toContain('Loading Northwind sync')
    expect(html).not.toContain('animate')
    expect(html).not.toContain('transition')
  })
})

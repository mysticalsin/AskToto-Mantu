import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { DecisionRow } from '../../lib/opportunity/decisions'
import { DecisionLines } from './DecisionLines'

// react-router-dom is not installed for the root test run (intelligence/ has its own node_modules); parts.tsx
// only needs Link, so it is stubbed to a plain anchor.
vi.mock('react-router-dom', () => ({
  Link: ({ to, children }: { to: string; children?: unknown }) => <a href={to}>{children as never}</a>
}))

const row = (over: Partial<DecisionRow> = {}): DecisionRow => ({
  dealName: 'Acme renewal',
  result: 'won',
  openedOn: '2026-01-01',
  decidedOn: '2026-01-31',
  daysToDecision: 30,
  meetingDays: ['2026-01-01', '2026-01-16', '2026-01-31'],
  ...over
})
const render = (rows: DecisionRow[], today = '2026-03-01') => renderToStaticMarkup(<DecisionLines rows={rows} today={today} />)
const count = (html: string, needle: string) => html.split(needle).length - 1

describe('DecisionLines', () => {
  it('draws one dot per meeting day', () => {
    expect(count(render([row()]), 'data-dot="meeting"')).toBe(3)
    expect(count(render([row({ meetingDays: [] })]), 'data-dot="meeting"')).toBe(0)
  })

  it('places dots proportionally between opened and decided', () => {
    const html = render([row()])
    expect(html).toContain('left:0%')
    expect(html).toContain('left:50%')
    expect(html).toContain('left:100%')
  })

  it('colours the end marker by result', () => {
    expect(render([row({ result: 'won' })])).toContain('data-end="won"')
    expect(render([row({ result: 'won' })])).toContain('var(--color-band-positive)')
    expect(render([row({ result: 'lost' })])).toContain('var(--color-band-negative)')
    expect(render([row({ result: 'killed' })])).toContain('var(--color-band-negative)')
    expect(render([row({ result: 'no_bid' })])).toContain('var(--color-band-stalled)')
    const open = render([row({ result: 'open', decidedOn: null, daysToDecision: null })])
    expect(open).toContain('data-end="open"')
    expect(open).not.toContain('--color-band-')
  })

  it('labels the time to kill in every variant', () => {
    expect(render([row()])).toContain('30 days')
    expect(render([row({ daysToDecision: 1 })])).toContain('1 day<')
    expect(render([row({ daysToDecision: null })])).toContain('days unknown')
    const open = render([row({ result: 'open', decidedOn: null, daysToDecision: null })], '2026-01-11')
    expect(open).toContain('open, 10 days so far')
  })

  it('shows the deal name and a result pill', () => {
    const html = render([row({ result: 'no_bid' })])
    expect(html).toContain('Acme renewal')
    expect(html).toContain('No-bid')
  })

  it('gives each track an aria-label that summarises it', () => {
    const html = render([row()])
    expect(html).toContain('aria-label="Acme renewal: won, 30 days, 3 meetings"')
  })

  it('does not draw a legacy closed deal (no decision date) up to today', () => {
    const legacy = row({ result: 'won', decidedOn: null, openedOn: null, daysToDecision: null })
    const html = render([legacy], '2030-01-01')
    expect(html).toContain('Won')
    expect(html).toContain('no decision recorded')
    expect(html).not.toContain('days so far')
    expect(html).not.toContain('data-end=')
    expect(html).not.toContain('days unknown')
    expect(html).toContain('aria-label="Acme renewal: won, no decision recorded, 3 meetings"')
    // dots stay within the meetings themselves, never stretched towards today
    expect(html).toContain('left:100%')
    expect(count(html, 'data-dot="meeting"')).toBe(3)
  })

  it('renders nothing for no rows', () => {
    expect(render([])).toBe('')
  })
})

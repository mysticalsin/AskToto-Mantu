import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DashboardData } from '../types/data'
import { AccountsView } from './AccountsView'

// react-router-dom is not installed for the root test run (intelligence/ has its own node_modules), so the
// router is stubbed: Link renders a plain anchor, which is all these markup tests need.
vi.mock('react-router-dom', () => ({
  Link: ({ to, children, ...rest }: { to: string; children?: unknown }) => <a href={to} {...rest}>{children as never}</a>,
  MemoryRouter: ({ children }: { children?: unknown }) => <>{children as never}</>,
  useSearchParams: () => [new URLSearchParams(), () => {}]
}))


const data = {
  accounts: [{ slug: 'acme', name: 'Acme', sector: 'Retail', strategic: false, win_reasons: [], loss_reasons: [], meetings: [] }],
  account_graph: { nodes: [], edges: [] },
  deals: [],
  people: [],
  calls: []
} as unknown as DashboardData

const render = (d: DashboardData = data) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <AccountsView data={d} />
    </MemoryRouter>
  )

afterEach(() => vi.useRealTimers())

describe('AccountsView account detail', () => {
  it('calls call signals what they are, not decision reasons', () => {
    const html = render()
    expect(html).toContain('Positive signals heard (0)')
    expect(html).toContain('Objections heard (0)')
    expect(html).not.toContain('Why you win')
    expect(html).not.toContain('Why you lose')
  })

  it('tags each heard signal as a signal or objection, never as a win or loss', () => {
    const heard = {
      ...data,
      accounts: [
        {
          ...data.accounts[0],
          win_reasons: [{ statement: 'Liked the plan', quote: '', meeting: 'a.md' }],
          loss_reasons: [{ statement: 'Budget worries', quote: '', meeting: 'b.md' }]
        }
      ]
    } as unknown as DashboardData
    const html = render(heard)
    expect(html).toContain('>Signal<')
    expect(html).toContain('>Objection<')
    expect(html).not.toContain('Won on')
    expect(html).not.toContain('Lost on')
  })

  it('has a Decisions section above the signal lists', () => {
    const html = render()
    expect(html.indexOf('Decisions')).toBeGreaterThan(-1)
    expect(html.indexOf('No decisions recorded for this customer yet')).toBeLessThan(html.indexOf('Positive signals heard'))
  })

  it('reports decisions unavailable on this device', () => {
    expect(render({ ...data, decisionsUnavailable: true })).toContain('Decisions are not readable on this device yet.')
  })

  it('measures an open deal against the local day, not the UTC day', () => {
    const realTz = process.env.TZ
    process.env.TZ = 'America/Toronto'
    vi.useFakeTimers()
    // 22:30 on 2026-11-05 in Toronto, already 2026-11-06 in UTC
    vi.setSystemTime(new Date('2026-11-06T03:30:00Z'))
    try {
      const withDeal = {
        ...data,
        deals: [{ account: 'Acme', display_name: 'Acme renewal', outcome: 'open', meetingDays: ['2026-11-01'] }]
      } as unknown as DashboardData
      expect(render(withDeal)).toContain('open, 4 days so far')
    } finally {
      vi.useRealTimers()
      if (realTz === undefined) delete process.env.TZ
      else process.env.TZ = realTz
    }
  })

  it('lists under an account only the people who are still there, as the list and Relationships do', () => {
    const [acme] = data.accounts
    const person = (slug: string, name: string, account: string) =>
      ({ slug, name, account, role: '', meetings: [], commitments: [] }) as unknown as DashboardData['people'][number]
    const moved = {
      ...data,
      accounts: [acme, { ...acme, slug: 'northwind', name: 'Northwind' }],
      people: [person('omar', 'Omar Lindqvist', 'Northwind'), person('priya', 'Priya Raman', 'Acme')],
      // The works-at line of an earlier meeting stays in the graph after somebody moves.
      account_graph: {
        nodes: [],
        edges: [{ from: 'person:omar', to: 'account:acme', relation: 'works-at', confidence: 'EXTRACTED' }]
      }
    } as unknown as DashboardData
    const html = render(moved)
    expect(html).toContain('Priya Raman')
    expect(html).not.toContain('Omar Lindqvist')
  })

  it('drops somebody who moved to a company with no account, and keeps one filed under an older name', () => {
    const [acme] = data.accounts
    const person = (slug: string, name: string, account: string) =>
      ({ slug, name, account, role: '', meetings: [], commitments: [] }) as unknown as DashboardData['people'][number]
    const worksAt = (who: string) =>
      ({ from: `person:${who}`, to: 'account:acme', relation: 'works-at', confidence: 'EXTRACTED' })
    const html = render({
      ...data,
      accounts: [{ ...acme, aliases: ['Acme Labs'] }],
      people: [person('priya', 'Priya Raman', 'Adventure Works'), person('omar', 'Omar Lindqvist', 'Acme Labs')],
      account_graph: { nodes: [], edges: [worksAt('priya'), worksAt('omar')] }
    } as unknown as DashboardData)
    expect(html).not.toContain('Priya Raman')
    expect(html).toContain('Omar Lindqvist')
  })
})

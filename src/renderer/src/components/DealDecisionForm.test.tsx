import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { DealDecisionForm } from './DealDecisionForm'
import { emptyDecisionForm } from '../lib/deal-decision-form'

const meetings = [
  { file: 'm1.md', date: '2026-09-01', title: 'Kickoff' },
  { file: 'm2.md', date: '2026-09-15', title: 'Pricing' }
]

function html(over: Partial<Parameters<typeof DealDecisionForm>[0]> = {}): string {
  return renderToStaticMarkup(
    <DealDecisionForm
      dealName="Big Deal"
      meetings={meetings}
      initial={emptyDecisionForm('2026-11-05')}
      hasDecision={false}
      saving={false}
      error={null}
      onSave={vi.fn()}
      onClear={vi.fn()}
      onCancel={vi.fn()}
      {...over}
    />
  )
}

describe('DealDecisionForm', () => {
  it('renders the four results, eight categories, dates and cited meetings', () => {
    const h = html()
    for (const l of ['Won', 'Lost', 'Killed', 'No-bid', 'Price', 'Timing', 'Competitor', 'Kickoff', 'Pricing']) {
      expect(h).toContain(l)
    }
    expect(h).toContain('value="2026-11-05"')
    expect(h).toContain('500 left')
  })
  it('disables the Save button, and only it, while the form is invalid', () => {
    const buttons = html().match(/<button\b[^>]*>[^]*?<\/button>/g) ?? []
    const save = buttons.find((b) => /Save/.test(b))
    expect(save).toBeDefined()
    expect(save).toMatch(/^<button[^>]*\sdisabled=""/)
    const cancel = buttons.find((b) => /Cancel/.test(b))
    expect(cancel).toBeDefined()
    expect(cancel).not.toMatch(/^<button[^>]*\sdisabled=""/)
  })
  it('shows Clear decision only when a decision exists', () => {
    expect(html()).not.toContain('Clear decision')
    expect(html({ hasDecision: true })).toContain('Clear decision')
  })
  it('lists a meeting under the day the person lived, not the UTC day', () => {
    const before = process.env.TZ
    process.env.TZ = 'America/Toronto'
    try {
      const h = html({ meetings: [{ file: 'm3.md', date: '2026-09-16T01:30:00.000Z', title: 'Evening call' }] })
      expect(h).toContain('Evening call · 2026-09-15')
    } finally {
      if (before === undefined) delete process.env.TZ
      else process.env.TZ = before
    }
  })
  it('shows the main error string', () => {
    expect(html({ error: 'Deal not found.' })).toContain('Deal not found.')
  })
})

import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AnalysePast, AnalysePastView } from './AnalysePast'

afterEach(() => {
  delete (globalThis as { window?: unknown }).window
})

const status = (over: Record<string, unknown> = {}) => ({
  running: false,
  total: 0,
  done: 0,
  failed: 0,
  stoppedBecause: null,
  pending: 4,
  analysed: 2,
  allowed: true,
  ...over
})
const gov = (over: Record<string, unknown> = {}) => ({
  managed: true,
  verified: true,
  enabled: true,
  opportunityPass: true,
  coaching: true,
  employment: 'recruiting' as const,
  ...over
})

describe('Analyse past calls', () => {
  it('offers the action with the number waiting', () => {
    const html = renderToStaticMarkup(<AnalysePastView status={status()} governance={gov()} message={null} onStart={() => {}} />)
    expect(html).toContain('4 indexed calls not analysed yet')
    expect(html).toContain('Analyse past calls')
    expect(html).not.toContain('disabled=""')
  })

  it('shows progress while it runs, with an accessible progress bar', () => {
    const html = renderToStaticMarkup(
      <AnalysePastView status={status({ running: true, total: 10, done: 3, failed: 1 })} governance={gov()} message={null} onStart={() => {}} />
    )
    expect(html).toContain('3 of 10 done')
    expect(html).toContain('1 could not be analysed')
    expect(html).toContain('role="progressbar"')
    expect(html).toContain('aria-valuenow="30"')
    expect(html).not.toContain('<button')
  })

  it('says why it stopped and that it can continue', () => {
    const html = renderToStaticMarkup(
      <AnalysePastView status={status({ stoppedBecause: 'no-provider' })} governance={gov()} message={null} onStart={() => {}} />
    )
    expect(html).toContain('continues where it stopped')
  })

  it('an organisation that switched the analysis off sees no action, only the reason', () => {
    const html = renderToStaticMarkup(
      <AnalysePastView status={status()} governance={gov({ opportunityPass: false })} message={null} onStart={() => {}} />
    )
    expect(html).toContain('switched the opportunity analysis off')
    expect(html).not.toContain('<button')
  })

  it('coaching off is explained, and the button is disabled when policy does not allow it right now', () => {
    const html = renderToStaticMarkup(
      <AnalysePastView status={status({ allowed: false })} governance={gov({ coaching: false })} message={null} onStart={() => {}} />
    )
    expect(html).toContain('coaching switched off')
    expect(html).toContain('disabled=""')
  })

  it('renders nothing when every call is analysed, and nothing outside Métis', () => {
    expect(renderToStaticMarkup(<AnalysePastView status={status({ pending: 0 })} governance={gov()} message={null} onStart={() => {}} />)).toBe('')
    expect(renderToStaticMarkup(<AnalysePast />)).toBe('')
    ;(globalThis as { window?: unknown }).window = { intelligence: { startSecondPass: vi.fn() } }
    expect(renderToStaticMarkup(<AnalysePast />)).toBe('')
  })
})

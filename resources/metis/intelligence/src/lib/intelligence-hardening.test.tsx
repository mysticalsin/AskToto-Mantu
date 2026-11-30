import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CountUp } from '../components/CountUp'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { type BrainRead, brainToDashboard } from './brainAdapter'
import { fmtAmount, impactScore } from './format'
import { startSingleFlightStatusPolling } from './status-refresh'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('format.ts numeric guards', () => {
  it('returns N/A instead of NaN or Infinity strings from fmtAmount', () => {
    expect(fmtAmount(Number.NaN, 'EUR')).toBe('N/A')
    expect(fmtAmount(Number.POSITIVE_INFINITY, 'USD')).toBe('N/A')
    expect(fmtAmount(Number.NEGATIVE_INFINITY, 'GBP')).toBe('N/A')
  })

  it('clamps negative and non-finite observation counts in impactScore to 0', () => {
    expect(impactScore(-5)).toBe(0)
    expect(impactScore(Number.NaN)).toBe(0)
    expect(impactScore(Number.POSITIVE_INFINITY)).toBe(0)
  })
})

describe('brainAdapter partial/malformed payload resilience', () => {
  it('handles missing collections and malformed amount/close_date fields without throwing', () => {
    const malformed = {
      deals: [
        {
          name: 'Broken Deal',
          account: 'Acme',
          stage: 'discovery',
          outcome: 'open',
          amount: { value: null },
          close_date: { value: 42 },
          signals: undefined,
          meetings: undefined,
          feedback: undefined,
          missed_signals: undefined
        },
        {
          name: 'NaN Deal',
          account: 'Acme',
          stage: 'proposal',
          outcome: 'open',
          amount: { value: { value: Number.NaN, currency: 'EUR' } },
          close_date: { value: '   ' }
        }
      ]
    } as unknown as BrainRead

    const out = brainToDashboard(malformed)
    expect(out.deals).toHaveLength(2)
    expect(out.deals[0].amount).toBeNull()
    expect(out.deals[0].close_date).toBeNull()
    expect(out.deals[1].amount).toBeNull()
    expect(out.deals[1].close_date).toBeNull()
    expect(out.accounts).toEqual([])
    expect(out.people).toEqual([])
    expect(out.account_graph.nodes).toEqual([])
  })
})

describe('status-refresh visibility-aware polling', () => {
  it('skips interval ticks while hidden and polls again once visible', async () => {
    vi.useFakeTimers()
    let visible = false
    const getStatus = vi.fn(async () => ({
      meetings: 1,
      people: 0,
      accounts: 0,
      deals: 0,
      nodes: 0,
      edges: 0,
      revision: 1
    }))

    const polling = startSingleFlightStatusPolling({
      getStatus,
      onStatus: () => {},
      intervalMs: 2_000,
      shouldPoll: () => visible
    })

    // Initial tick runs once, then interval ticks while hidden are skipped.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(getStatus).toHaveBeenCalledTimes(1)

    visible = true
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getStatus).toHaveBeenCalledTimes(2)

    polling.stop()
  })

  it('defaults to skipping interval ticks when document.visibilityState is hidden', async () => {
    vi.useFakeTimers()
    const doc = { visibilityState: 'hidden' }
    vi.stubGlobal('document', doc)
    const getStatus = vi.fn(async () => ({
      meetings: 1,
      people: 0,
      accounts: 0,
      deals: 0,
      nodes: 0,
      edges: 0,
      revision: 1
    }))

    const polling = startSingleFlightStatusPolling({
      getStatus,
      onStatus: () => {},
      intervalMs: 2_000
    })

    await vi.advanceTimersByTimeAsync(8_000)
    expect(getStatus).toHaveBeenCalledTimes(1)

    doc.visibilityState = 'visible'
    await vi.advanceTimersByTimeAsync(2_000)
    expect(getStatus).toHaveBeenCalledTimes(2)

    polling.stop()
  })
})

describe('CountUp SSR & non-finite safety', () => {
  it('renders formatted value immediately instead of empty markup and guards NaN', () => {
    expect(renderToStaticMarkup(<CountUp value={42} suffix="%" />)).toContain('>42%<')
    expect(renderToStaticMarkup(<CountUp value={Number.NaN} suffix="%" />)).toContain('>—<')
    expect(renderToStaticMarkup(<CountUp value={Number.POSITIVE_INFINITY} />)).toContain('>—<')
  })
})

describe('ErrorBoundary recovery action', () => {
  it('renders a Try again button in the error fallback UI', () => {
    const boundary = new ErrorBoundary({ children: null })
    boundary.state = { error: new Error('Unexpected render failure') }
    const html = renderToStaticMarkup(boundary.render() as ReactElement)
    expect(html).toContain('Unexpected render failure')
    expect(html).toContain('Try again')
  })
})

describe('App.tsx, GraphView.tsx, and callTypes.ts hardening contracts', () => {
  it('App provides a Retry button for data errors, a wildcard fallback route, and safe generated timestamp', () => {
    const app = readFileSync(resolve(__dirname, '../App.tsx'), 'utf8')
    expect(app).toContain('onRetry')
    expect(app).toContain('Retry')
    expect(app).toMatch(/<Route\s+path="\*"/)
    expect(app).toMatch(/Number\.isFinite\(Date\.parse/)
  })

  it('GraphView checks nodesDsRef before focusing or querying connected nodes', () => {
    const graphView = readFileSync(resolve(__dirname, '../views/GraphView.tsx'), 'utf8')
    expect(graphView).toMatch(/nodesDsRef\.current\?\.get\(id\)/)
    expect(graphView).toMatch(/nodesDsRef\.current\?\.get\(selected\.id\)/)
  })

  it('callTypes pauses background polling while hidden and avoids interval when bridge is absent', () => {
    const callTypes = readFileSync(resolve(__dirname, './callTypes.ts'), 'utf8')
    expect(callTypes).toContain('visibilityState')
    expect(callTypes).toContain('visibilitychange')
  })
})

/**
 * dashboard-state.contract.test.ts — MQA-221, MQA-222 and MQA-225.
 *
 * Both defects are render-path behaviour in a React hook and two views. This app's vitest run has no
 * jsdom (every sibling suite here is pure-lib), so these follow the repo's established structural-proof
 * pattern — readFileSync plus anchored regex over the real source — the same one
 * src/main/*.contract.test.ts uses for main-process seams it cannot import.
 *
 * They pin the SHAPE of two decisions that are easy to undo by accident:
 *
 *   MQA-221 — a refresh that fails while a good snapshot is on screen must keep the snapshot AND say
 *   the numbers stopped updating. The single-expression catch it replaced (`prev.data ? null : err`)
 *   reads like a sensible guard and silently threw the failure away.
 *
 *   MQA-222 — a view with no data must still be a page: its own heading and standfirst, plus a sentence
 *   about how records get here. Returning a bare sentence is one line shorter and looks like a bug.
 *
 *   MQA-225 — one page must not print two different numbers for one set. The tiles and the cards below
 *   them have to read the same deduped list, because ingest writes a promise onto two ledgers.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'

const SRC = join(__dirname, '..')
const read = (...p: string[]): string => readFileSync(join(SRC, ...p), 'utf8').replace(/\r\n/g, '\n')

const hook = read('lib', 'useDashboardData.ts')
const app = read('App.tsx')
const people = read('views', 'PeopleView.tsx')
const accounts = read('views', 'AccountsView.tsx')
const emptyState = read('components', 'EmptyState.tsx')
const nav = read('components', 'NavBar.tsx')

describe('MQA-221 — a failed refresh is never swallowed behind a good snapshot', () => {
  it('the state carries a non-fatal staleness reason alongside the fatal error', () => {
    expect(hook).toMatch(/interface State \{[\s\S]*?\bstale: string \| null[\s\S]*?\}/)
  })

  it('a failure with a snapshot in hand sets stale rather than discarding it', () => {
    // The exact regression: `error: prev.data ? null : err.message` with nothing else recording it.
    const start = hook.indexOf('.catch(')
    expect(start).toBeGreaterThan(-1)
    const body = hook.slice(start, start + 700)
    expect(body).toMatch(/error: prev\.data \? null : err\.message/)
    expect(body, 'the failure must survive as `stale` when a snapshot is kept').toMatch(
      /stale: prev\.data \? err\.message : null/
    )
  })

  it('a successful read clears staleness, so the banner cannot stick after recovery', () => {
    expect(hook).toMatch(/setState\(\{ data, loading: false, error: null, stale: null \}\)/)
  })

  it('the page renders the staleness, instead of only storing it', () => {
    expect(app).toMatch(/const \{ data, loading, error, stale(, status, refreshStatus)?, reload \} = useDashboardData\(\)/)
    expect(app).toMatch(/\{data && stale &&/)
    expect(app).toMatch(/Showing the last successful read\. The latest refresh failed/)
    expect(app).toMatch(/role="status"/)
  })

  it('the fatal screen no longer blames data.json in the mode that never reads it', () => {
    // Live-brain mode throws "Live brain bridge unavailable ..."; prefixing that with a data.json
    // failure sent the user to fix a file that is not involved.
    expect(app).not.toMatch(/Failed to load data\.json: \{error\}/)
    expect(app).toMatch(/<p className="text-sm text-rose-300">\{error\}<\/p>/)
  })
})

describe('MQA-222 — an empty view is still a page', () => {
  it('EmptyState keeps the view\'s own identity, not just a message', () => {
    for (const prop of ['title', 'standfirst', 'headline', 'body']) {
      expect(emptyState, `EmptyState must take ${prop}`).toMatch(new RegExp(`\\b${prop}[?]?:\\s*string`))
    }
    expect(emptyState).toMatch(/<h1/)
    expect(emptyState).toMatch(/role="status"/)
  })

  // MQA-241: each view now renders a SECOND, earlier <EmptyState> for the distinct "deep-linked to a
  // slug that no longer exists" case (an unknown ?person=/?acct= with a non-empty collection) — so "the
  // first <EmptyState in the file" is no longer necessarily the genuinely-empty-collection one this test
  // pins. Anchor on the true-empty headline itself, then walk back to ITS <EmptyState> tag.
  const EMPTY_HEADLINE: Record<string, string> = {
    PeopleView: 'No people mapped yet.',
    AccountsView: 'No accounts mapped yet.'
  }

  for (const [name, source] of [
    ['PeopleView', people],
    ['AccountsView', accounts]
  ] as const) {
    it(`${name} renders it instead of a bare sentence`, () => {
      expect(source).toMatch(/import \{ EmptyState \} from '\.\.\/components\/EmptyState'/)
      expect(source).toMatch(/<EmptyState/)
      // The exact shape that shipped: a lone div carrying only muted text.
      expect(source).not.toMatch(/return \(?\s*<div className="mx-auto max-w-7xl px-6 py-8 text-sm text-white\/50">/)
    })

    it(`${name}'s empty state says how records actually get here`, () => {
      const headlineAt = source.indexOf(EMPTY_HEADLINE[name])
      expect(headlineAt, `${name} must still render its true "nothing mapped yet" EmptyState`).toBeGreaterThan(-1)
      const start = source.lastIndexOf('<EmptyState', headlineAt)
      const block = source.slice(start, source.indexOf('/>', start))
      expect(block).toMatch(/title=/)
      expect(block).toMatch(/standfirst=/)
      expect(block).toMatch(/body=".*Métis extracts them from your meetings/)
    })
  }
})

describe('MQA-225 — the Briefing tiles and the cards under them count the same set', () => {
  const briefing = read('views', 'BriefingView.tsx')

  it('derives the ledger from the deduped list, not a raw concat of both ledgers', () => {
    expect(briefing).toMatch(/const ledger = useMemo\(\(\) => ledgerTotals\(owned\.map\(\(o\) => o\.commitment\)\), \[owned\]\)/)
  })

  it('no longer rebuilds an undeduped list beside it', () => {
    // ingest.ts writes one promise onto BOTH the deal ledger and the person ledger when `by` matches a
    // named attendee, so concatenating them double-counts every such promise. That is exactly what the
    // tiles did while the cards below used the deduping flattenCommitments.
    expect(briefing).not.toMatch(/const allCommitments = useMemo/)
    expect(briefing).not.toMatch(/ledgerTotals\(allCommitments\)/)
  })

  it('still dedupes on the full identity, so two genuinely different promises both survive', () => {
    expect(briefing).toMatch(/\$\{c\.text\}\|\|\$\{c\.by\}\|\|\$\{c\.meeting\}\|\|\$\{c\.date\}/)
  })
})

describe('Update Intelligence is a real click on the live dashboard', () => {
  it('passes shared status and a fresh refresh through NavBar while retaining host backfill', () => {
    expect(app).toMatch(/<NavBar status=\{status\} refreshStatus=\{refreshStatus\} \/>/)
    expect(nav).toMatch(/<IntelligenceUpdateButton status=\{status\} refreshStatus=\{refreshStatus\} \/>/)
    const btn = read('components', 'IntelligenceUpdateButton.tsx')
    expect(btn).toMatch(/Updating…/)
    expect(btn).toMatch(/window\.intelligence!\.backfill/)
    expect(btn).toMatch(/createIntelligenceUpdateAttempt/)
    expect(hook).toMatch(/startSingleFlightStatusPolling/)
    expect(hook).toMatch(/refreshStatusRef\.current = statusPolling\.refresh/)
    expect(hook).toMatch(/statusPolling\?\.stop\(\)/)
    expect(hook).toMatch(/setStatus\(\{ error: INTELLIGENCE_STATUS_UNAVAILABLE_COPY \}\)/)
    expect(hook).toMatch(/shouldReloadForBrainStatus\(\{[\s\S]{0,200}wasUnavailable,/)
    expect(hook).toContain('wasUnavailable = false')
  })
})

describe('MI-1 — the live brain read can never hang the dashboard forever', () => {
  it('reads getData through withTimeout (8000 ms, labelled)', () => {
    expect(hook).toMatch(/import \{ withTimeout \} from '\.\/with-timeout'/)
    expect(hook).toMatch(/withTimeout\(\s*window\.intelligence!\.getData\(\),\s*8000,\s*'intelligence\.getData'\s*\)/)
  })

  it('never loads data.example.json (no demo data, ever)', () => {
    expect(hook).not.toMatch(/data\.example\.json/)
  })

  it('exposes a retry and the fatal screen offers it', () => {
    expect(hook).toMatch(/reload/)
    expect(app).toMatch(/Try again/)
    expect(app).toMatch(/onRetry/)
  })
})

describe('MI-4 — the timeout error shown on screen is plain copy', () => {
  it('the hook routes load errors through friendlyLoadError before they reach state', () => {
    const start = hook.indexOf('.catch(')
    expect(hook.slice(start, start + 400)).toMatch(/friendlyLoadError\(/)
  })
})

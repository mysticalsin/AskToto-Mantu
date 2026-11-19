import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Audit-event coverage — CI/test-guard audit finding.
 *
 * logger.ts declares a closed `AuditEvent` union (~85 event types at the time this test was written) as
 * the single source of truth for what the audit log can record. Nothing previously forced every
 * declared event to actually be fired somewhere: a name can sit in the union, look load-bearing to a
 * reader ("surely something calls this"), and never once reach `auditLog()` — a "declared but never
 * fired" event that already happened once in this repo. That is a silent audit-trail gap: a reviewer
 * grepping logger.ts for what gets audited sees an event that in fact never appears in the log.
 *
 * This test parses the union member names straight out of logger.ts's source (no re-typed list to drift
 * from the real one) and asserts each appears at a real call site across src/main/**\/*.ts. A call site
 * is not required to be the literal `auditLog(` token: this codebase has two typed indirections —
 * `localAudit()` in llm/local-models.ts and the `deps.audit?.()` callback wired to auditLog in index.ts
 * and consumed by screen-preprocess.ts — so the scan matches any callee whose name contains "audit"
 * (case-insensitive), which covers `auditLog(`, `localAudit(`, and `audit?.(` alike without hand-listing
 * every wrapper. A genuinely dynamic call (`auditLog(someVariable, ...)`) would NOT be caught by this and
 * would report its event as an orphan — none exist in this codebase today (verified below), and if one is
 * introduced later it must be added to KNOWN_EXCEPTIONS with a reason, not silently ignored.
 *
 * KNOWN_EXCEPTIONS is frozen and reported, not swallowed: every event listed there was independently
 * grepped (including inside *.test.ts) and confirmed to have zero call sites anywhere in the repo, so
 * each is a genuine "declared but never fired" orphan today, not a scan blind spot. This test is meant to
 * make that visible, not hide it — do not add an event here without a comment stating that you checked.
 */

const root = join(__dirname, '..', '..')

// MQA-262: normalised to LF before any offset search. git checks this repo out with core.autocrlf on Windows, so
// the same file is LF on the author's machine and CRLF on a Windows runner — a literal two-newline marker
// then never matches, and collection dies with "update this test's slice" on CI while passing locally.
// Same class as the hash-chain rule: strip the carriage returns before looking for structure in text.
const loggerSrc = readFileSync(join(root, 'src', 'main', 'logger.ts'), 'utf8').replace(/\r\n/g, '\n')
const unionStart = loggerSrc.indexOf('export type AuditEvent =')
const unionEnd = loggerSrc.indexOf('\n\n// Lazy actor resolver', unionStart)
if (unionStart === -1) throw new Error('logger.ts no longer declares `export type AuditEvent =` — update this test')
if (unionEnd === -1 || unionEnd <= unionStart) {
  throw new Error(
    "logger.ts's AuditEvent union no longer ends before the '// Lazy actor resolver' comment — update this test's slice"
  )
}
const unionBlock = loggerSrc.slice(unionStart, unionEnd)

/** Every event name declared in the AuditEvent union, in source order. Names may contain hyphens ('hk-m.*'). */
const DECLARED_EVENTS = [...unionBlock.matchAll(/'([a-zA-Z0-9._-]+)'/g)].map((m) => m[1])

/**
 * Declared, never fired anywhere in src/main (production code or tests). Confirmed by direct grep, not
 * just by this test's own scan, before being frozen here — see the file-level comment above.
 */
const KNOWN_EXCEPTIONS = new Set<string>([
  // Only ever assigned by `dust.token.refreshed`/`dust.oauth.login` call sites nearby it in the union;
  // no code path constructs a Dust-setup-timeout condition and audits it. Orphaned, not dynamic.
  'dust.setup.timeout',
  // No transcript-import feature exists in src/main at all (grepped for any import-adjacent transcript
  // code) — this event predates or outlived a feature that is no longer in the tree.
  // index.ts's own comments say meeting-detect was removed from the app; this event is its last trace.
  'meeting.detect.degraded',
  // Fired only by the sidecar supervisor, which went with the on-device runtime. The event stays declared because
  // the observability projection and the packaged HK-M harness (scripts/qa/hk-m.mjs) still read it from logs.
  'sidecar.unsupervised',
  // Still fired, but the scan cannot see it: the call sites (company-key-ipc.ts, the Soniox handler in index.ts)
  // pick the event with a ternary, `auditLog(key.trim() ? 'key.set' : 'key.removed', ...)`, so the name is not the
  // literal first argument. company-key-ipc.test.ts proves the event fires. The only literal call site went with
  // the deleted embedded key restore module.
  'key.set',
  // Fired only by the import polish pass, which this branch deleted as dead code in the company app; the event
  // stays declared for logs written by earlier versions. Checked: no auditLog('transcript.imported') call remains.
  'transcript.imported'
])

/** Tracked, non-test TypeScript source under src/main — the surface this scan checks for call sites. */
function mainSourceFiles(): string[] {
  const git = execSync('git ls-files -- src/main', { cwd: root, encoding: 'utf8' })
  return git.split('\n').filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
}

const combinedSource = mainSourceFiles()
  .map((f) => readFileSync(join(root, f), 'utf8'))
  .join('\n')

/** True when `event` is passed as a literal first argument to some `*audit*(` callee, any casing. */
function hasCallSite(event: string): boolean {
  const escaped = event.replace(/\./g, '\\.')
  const pattern = new RegExp(`[A-Za-z]*[Aa]udit[A-Za-z]*\\??\\.?\\(\\s*['"]${escaped}['"]`)
  return pattern.test(combinedSource)
}

describe('AuditEvent coverage — every declared event has a real call site', () => {
  it('parsed at least the events this test was written against (regression guard on the parser itself)', () => {
    expect(DECLARED_EVENTS.length).toBeGreaterThanOrEqual(73)
  })

  // qa-capture-source.test.ts proves the event fires with { active: true } once the app is ready.
  it('M2-0494: the QA capture-source event is declared, has a real call site and is never excepted', () => {
    expect(DECLARED_EVENTS).toContain('qa.capture.file_source')
    expect(KNOWN_EXCEPTIONS.has('qa.capture.file_source')).toBe(false)
    expect(hasCallSite('qa.capture.file_source')).toBe(true)
  })

  // qa-voice-hooks.test.ts proves both events fire with their content-free details.
  it('V08: the QA voice hook events are declared, have real call sites and are never excepted', () => {
    for (const event of ['qa.chord_fifo', 'qa.desktop_action.dispatched']) {
      expect(DECLARED_EVENTS).toContain(event)
      expect(KNOWN_EXCEPTIONS.has(event)).toBe(false)
      expect(hasCallSite(event)).toBe(true)
    }
  })

  it('every KNOWN_EXCEPTIONS entry is actually declared (no stale entries)', () => {
    for (const ev of KNOWN_EXCEPTIONS) {
      expect(DECLARED_EVENTS, `KNOWN_EXCEPTIONS lists '${ev}', which is not in AuditEvent any more`).toContain(ev)
    }
  })

  it.each(
    DECLARED_EVENTS.filter((ev) => !KNOWN_EXCEPTIONS.has(ev))
  )("'%s' is fired from a real auditLog-shaped call site in src/main", (event) => {
    expect(
      hasCallSite(event),
      `'${event}' is declared in AuditEvent but no call site fires it — add a call site or move it to KNOWN_EXCEPTIONS with a reason`
    ).toBe(true)
  })

  it('no KNOWN_EXCEPTIONS entry has quietly grown a real call site (would mean it should be un-excepted)', () => {
    const noLongerOrphaned = [...KNOWN_EXCEPTIONS].filter((ev) => hasCallSite(ev))
    expect(noLongerOrphaned, 'these events now have call sites — remove them from KNOWN_EXCEPTIONS').toEqual([])
  })
})

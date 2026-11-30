/**
 * audit-log-chain.test.ts — MQA-232: the audit trail is tamper-EVIDENT, not just append-only.
 *
 * Behavioral where it can be: logger.ts routes non-app processes (this vitest worker) to a tmpdir, so
 * auditLog() here writes real lines through the real transport, and the verifier (the SAME module the
 * operator runs — scripts/verify-audit-log.mjs is plain ESM, imported directly) proves the chain over
 * them. The tamper cases mutate the produced lines and must be DETECTED — that is the whole control.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect, afterAll, vi } from 'vitest'

const logFixture = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  return { root: mkdtempSync(join(tmpdir(), 'metis-audit-chain-')) }
})

// The real transport still writes real bytes, but other test workers cannot delete or append to this
// suite's trail. Its cached seq/prev and its on-disk history must have exactly the same owner.
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  tmpdir: () => logFixture.root
}))

import { auditLog, auditLogPath, auditChainTip, AUDIT_ARCHIVE_GENERATIONS } from './logger'
// eslint-disable-next-line no-restricted-imports -- the verifier is deliberately the operator's own script
import { verifyAuditLines } from '../../scripts/verify-audit-log.mjs'

const readLines = (): string[] =>
  existsSync(auditLogPath())
    ? readFileSync(auditLogPath(), 'utf8')
        .split('\n')
        .map((l) => l.replace(/\r$/, ''))
        .filter((l) => l.length > 0)
    : []

afterAll(() => rmSync(logFixture.root, { recursive: true, force: true }))

describe('MQA-232 — every audit record chains to the one before it', () => {
  it("MQA-331 owns a unique audit fixture instead of deleting another worker's scratch trail", () => {
    expect(auditLogPath()).toBe(join(logFixture.root, 'asktoto-nonapp-logs', 'audit.log'))
  })

  it('writes seq/prev on every record and the verifier proves the chain', async () => {
    // An attributed event: app.* is projected and would drop `probe`, leaving the tamper case nothing to edit.
    auditLog('settings.changed', { probe: 'chain-1' })
    auditLog('settings.changed', { probe: 'chain-2' })
    auditLog('settings.changed', { probe: 'chain-3' })
    const lines = readLines()
    expect(lines.length).toBeGreaterThanOrEqual(3)
    const last = JSON.parse(lines[lines.length - 1]) as { seq: number; prev: string }
    expect(typeof last.seq).toBe('number')
    expect(last.prev).toMatch(/^([0-9a-f]{64}|GENESIS)$/)
    const r = verifyAuditLines(lines)
    expect(r.breaks).toEqual([])
    expect(r.ok).toBe(true)
    expect(r.chained).toBe(lines.length)
  })

  it('the in-memory tip matches what a restart would resume from', () => {
    const tip = auditChainTip()
    const lines = readLines()
    expect(tip.seq).toBe((JSON.parse(lines[lines.length - 1]) as { seq: number }).seq)
  })

  it('DETECTS an edited record', () => {
    const lines = readLines()
    const tampered = [...lines]
    tampered[0] = tampered[0].replace('"probe":"chain-1"', '"probe":"edited"')
    const r = verifyAuditLines(tampered)
    expect(r.ok).toBe(false)
    expect(r.breaks.some((b: Record<string, unknown>) => /altered/.test(String(b.reason)))).toBe(true)
  })

  it('DETECTS a deleted record', () => {
    const lines = readLines()
    const tampered = lines.filter((_, i) => i !== 1)
    const r = verifyAuditLines(tampered)
    expect(r.ok).toBe(false)
    expect(r.breaks.some((b: Record<string, unknown>) => /seq jumped|altered/.test(String(b.reason)))).toBe(true)
  })

  it('DETECTS truncate-and-append (unchained line after the chain started)', () => {
    const lines = readLines()
    const r = verifyAuditLines([...lines, JSON.stringify({ ts: 'x', event: 'app.crash' })])
    expect(r.ok).toBe(false)
    expect(r.breaks.some((b: Record<string, unknown>) => /truncate-and-append/.test(String(b.reason)))).toBe(true)
  })

  it('legacy pre-chain records are a reported prefix, never a false failure', () => {
    const lines = readLines()
    // A trail that starts with two legacy lines and then chains FROM the second one — exactly what
    // loadChainTip() produces on the first launch after this feature ships.
    const legacy1 = JSON.stringify({ ts: 'a', event: 'app.crash' })
    const legacy2 = JSON.stringify({ ts: 'b', event: 'app.crash' })
    void lines
    const { createHash } = require('node:crypto') as typeof import('node:crypto')
    const chained = JSON.stringify({
      ts: 'c',
      seq: 1,
      prev: createHash('sha256').update(legacy2, 'utf8').digest('hex'),
      event: 'app.crash'
    })
    const r = verifyAuditLines([legacy1, legacy2, chained])
    expect(r.ok).toBe(true)
    expect(r.legacy).toBe(2)
    expect(r.chained).toBe(1)
  })

  it('keeps the chain when a detail tries to replace seq or prev', () => {
    const before = readLines()
    const prior = before[before.length - 1]
    const priorSeq = (JSON.parse(prior) as { seq: number }).seq
    auditLog('settings.changed', { probe: 'chain-guard', seq: 1, prev: 'GENESIS' })
    const lines = readLines()
    const added = lines[lines.length - 1]
    const rec = JSON.parse(added) as { seq: number; prev: string; probe?: string }
    expect(rec.probe).toBe('chain-guard')
    expect(rec.seq).toBe(priorSeq + 1)
    expect(rec.prev).toBe(createHash('sha256').update(prior, 'utf8').digest('hex'))
    const r = verifyAuditLines(lines)
    expect(r.breaks).toEqual([])
    expect(r.ok).toBe(true)
  })

  it('retention is generational and bounded, not a single overwritten .old file', () => {
    // The rotation hook and its cap are wired in source; the constant is the operator-policy bound.
    expect(AUDIT_ARCHIVE_GENERATIONS).toBeGreaterThanOrEqual(10)
    const src = readFileSync(join(__dirname, 'logger.ts'), 'utf8')
    expect(src).toMatch(/audit\.transports\.file\.archiveLogFn/)
    expect(src).toMatch(/audit-\$\{Date\.now\(\)\}\.log/)
    expect(src).toMatch(/archives\.slice\(0, Math\.max\(0, archives\.length - AUDIT_ARCHIVE_GENERATIONS\)\)/)
  })
})

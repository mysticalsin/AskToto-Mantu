/**
 * audit-log-chain.test.ts — MQA-232: the audit trail is tamper-EVIDENT, not just append-only.
 *
 * Behavioral where it can be: this file clears ASKTOTO_USERDATA before importing logger, so the non-app
 * tmpdir route owns the trail. Cases that need a user-data folder use a private directory under
 * os.tmpdir() and never append to a shared audit.log. auditLog() writes real lines, and the verifier
 * (the SAME module the operator runs — scripts/verify-audit-log.mjs is plain ESM, imported directly)
 * proves the chain over them. The tamper cases mutate the produced lines and must be DETECTED — that
 * is the whole control.
 */
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync
} from 'node:fs'
import { join, sep } from 'node:path'
import { describe, it, expect, afterAll, vi } from 'vitest'

const logFixture = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  // logger.ts reads ASKTOTO_USERDATA at import. Clear it so this suite owns its temp trail, then restore.
  const savedUserData = process.env.ASKTOTO_USERDATA
  delete process.env.ASKTOTO_USERDATA
  const osTmp = tmpdir()
  return {
    root: mkdtempSync(join(osTmp, 'metis-audit-chain-')),
    // Private stand-in, including when the process variable was unset. Never the shared isolate trail.
    userData: mkdtempSync(join(osTmp, 'metis-audit-userdata-')),
    osTmp,
    savedUserData
  }
})

// The real transport still writes real bytes, but other test workers cannot delete or append to this
// suite's trail. Its cached seq/prev and its on-disk history must have exactly the same owner.
vi.mock('node:os', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:os')>()),
  tmpdir: () => logFixture.root
}))

import { auditLog, auditLogPath, auditChainTip, setAuditActor, AUDIT_ARCHIVE_GENERATIONS } from './logger'
// eslint-disable-next-line no-restricted-imports -- the verifier is deliberately the operator's own script
import { verifyAuditLines } from '../../scripts/verify-audit-log.mjs'

const readLines = (): string[] =>
  existsSync(auditLogPath()) ? readFileSync(auditLogPath(), 'utf8')
    .split('\n')
    .map((l) => l.replace(/\r$/, ''))
    .filter((l) => l.length > 0) : []

// Drop only the suffix this test appended to its private user-data file.
const dropForeignSuffix = (path: string, line: string): void => {
  if (!existsSync(path)) return
  const suffix = Buffer.from(`${line}\n`, 'utf8')
  const fh = openSync(path, 'r+')
  try {
    const size = fstatSync(fh).size
    if (size < suffix.length) return
    const tail = Buffer.alloc(suffix.length)
    readSync(fh, tail, 0, suffix.length, size - suffix.length)
    if (tail.equals(suffix) && fstatSync(fh).size === size) ftruncateSync(fh, size - suffix.length)
  } finally {
    closeSync(fh)
  }
}

const assertPrivateUserData = (root: string): void => {
  expect(root.trim()).toBeTruthy()
  expect(root.startsWith(logFixture.osTmp)).toBe(true)
  const saved = logFixture.savedUserData?.trim()
  expect(root).not.toBe(saved)
  if (saved) {
    const prefix = saved.endsWith(sep) ? saved : `${saved}${sep}`
    expect(root.startsWith(prefix)).toBe(false)
  }
  expect(root.includes(`${sep}Library${sep}Application Support`)).toBe(false)
  expect(root.includes(`${sep}Library${sep}CloudStorage`)).toBe(false)
  expect(root.includes(`${sep}Library${sep}Keychains`)).toBe(false)
  expect(root.includes(`${sep}Documents${sep}brain`)).toBe(false)
  expect(/[/\\]AppData[/\\]Roaming([/\\]|$)/.test(root)).toBe(false)
}

afterAll(() => {
  if (logFixture.savedUserData === undefined) delete process.env.ASKTOTO_USERDATA
  else process.env.ASKTOTO_USERDATA = logFixture.savedUserData
  rmSync(logFixture.userData, { recursive: true, force: true })
  rmSync(logFixture.root, { recursive: true, force: true })
})

describe('MQA-232 — every audit record chains to the one before it', () => {
  it('MQA-331 owns a unique audit fixture instead of deleting another worker\'s scratch trail', () => {
    expect(auditLogPath()).toBe(join(logFixture.root, 'asktoto-nonapp-logs', 'audit.log'))
  })

  it('keeps the suite temp trail when ASKTOTO_USERDATA is set on the process', () => {
    assertPrivateUserData(logFixture.userData)
    process.env.ASKTOTO_USERDATA = logFixture.userData
    const suitePath = join(logFixture.root, 'asktoto-nonapp-logs', 'audit.log')
    expect(process.env.ASKTOTO_USERDATA).toBe(logFixture.userData)
    expect(auditLogPath()).toBe(suitePath)
    expect(auditLogPath()).not.toBe(join(logFixture.userData, 'logs', 'audit.log'))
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
    const verdict = verifyAuditLines(lines)
    expect(verdict.breaks).toEqual([])
    expect(verdict.ok).toBe(true)
  })

  it('keeps the envelope seq when a detail repeats only seq', () => {
    const before = readLines()
    const prior = before[before.length - 1]
    const priorSeq = (JSON.parse(prior) as { seq: number }).seq
    auditLog('settings.changed', { probe: 'seq-only', seq: 0, note: 'kept' })
    const lines = readLines()
    const added = lines[lines.length - 1]
    const rec = JSON.parse(added) as { seq: number; prev: string; probe?: string; note?: string }
    expect(rec.probe).toBe('seq-only')
    expect(rec.note).toBe('kept')
    expect(rec.seq).toBe(priorSeq + 1)
    expect(rec.prev).toBe(createHash('sha256').update(prior, 'utf8').digest('hex'))
  })

  it('keeps the envelope prev when a detail repeats only prev', () => {
    auditLog('settings.changed', { probe: 'prev-anchor' })
    const before = readLines()
    const prior = before[before.length - 1]
    const priorSeq = (JSON.parse(prior) as { seq: number }).seq
    auditLog('settings.changed', { probe: 'prev-only', prev: 'GENESIS', nested: { ok: true } })
    const lines = readLines()
    const added = lines[lines.length - 1]
    const rec = JSON.parse(added) as {
      seq: number
      prev: string
      probe?: string
      nested?: { ok: boolean }
    }
    expect(rec.probe).toBe('prev-only')
    expect(rec.nested).toEqual({ ok: true })
    expect(rec.prev).toBe(createHash('sha256').update(prior, 'utf8').digest('hex'))
    expect(rec.seq).toBe(priorSeq + 1)
  })

  it('keeps neighbouring fields when seq and prev are the wrong types', () => {
    const before = readLines()
    const prior = before[before.length - 1]
    const priorSeq = (JSON.parse(prior) as { seq: number }).seq
    auditLog('settings.changed', {
      probe: 'typed-guard',
      seq: '9',
      prev: 0,
      sequence: 'kept',
      previous: 'kept',
      prevBootId: 'kept'
    })
    const lines = readLines()
    const added = lines[lines.length - 1]
    const rec = JSON.parse(added) as {
      seq: number
      prev: string
      probe?: string
      sequence?: string
      previous?: string
      prevBootId?: string
    }
    expect(rec.probe).toBe('typed-guard')
    expect(rec.sequence).toBe('kept')
    expect(rec.previous).toBe('kept')
    expect(rec.prevBootId).toBe('kept')
    expect(rec.seq).toBe(priorSeq + 1)
    expect(rec.prev).toBe(createHash('sha256').update(prior, 'utf8').digest('hex'))
  })

  it('keeps the envelope when a detail passes null, empty, or omitted chain keys', () => {
    const before = readLines()
    const prior = before[before.length - 1]
    const priorSeq = (JSON.parse(prior) as { seq: number }).seq
    auditLog('settings.changed', { probe: 'falsy-links', seq: null, prev: '', note: 'kept' })
    auditLog('settings.changed', { probe: 'omitted-links', seq: undefined, prev: undefined, flag: true })
    const lines = readLines()
    const falsy = JSON.parse(lines[lines.length - 2]) as {
      seq: number
      prev: string
      probe?: string
      note?: string
    }
    const omitted = JSON.parse(lines[lines.length - 1]) as {
      seq: number
      prev: string
      probe?: string
      flag?: boolean
    }
    expect(falsy.probe).toBe('falsy-links')
    expect(falsy.note).toBe('kept')
    expect(falsy.seq).toBe(priorSeq + 1)
    expect(falsy.prev).toBe(createHash('sha256').update(prior, 'utf8').digest('hex'))
    expect(omitted.probe).toBe('omitted-links')
    expect(omitted.flag).toBe(true)
    expect(omitted.seq).toBe(priorSeq + 2)
    expect(omitted.prev).toBe(createHash('sha256').update(lines[lines.length - 2], 'utf8').digest('hex'))
    const verdict = verifyAuditLines(lines)
    expect(verdict.breaks).toEqual([])
    expect(verdict.ok).toBe(true)
  })

  it('keeps ts, event and actor on the envelope when a detail repeats them', () => {
    const before = readLines()
    const prior = before[before.length - 1]
    const priorSeq = (JSON.parse(prior) as { seq: number }).seq
    const poisonedTs = '1999-01-01T00:00:00.000Z'
    setAuditActor(() => 'suite-actor')
    try {
      auditLog('settings.changed', {
        probe: 'envelope-guard',
        note: 'kept',
        ts: poisonedTs,
        event: 'app.crash',
        actor: 'not-the-signer',
        seq: 1,
        prev: 'GENESIS',
        actorId: 'kept',
        eventId: 'kept',
        timestamp: 'kept',
        nested: { ts: poisonedTs, event: 'app.crash', actor: 'not-the-signer' }
      })
    } finally {
      setAuditActor(() => undefined)
    }
    const lines = readLines()
    const added = lines[lines.length - 1]
    const rec = JSON.parse(added) as {
      ts: string
      seq: number
      prev: string
      event: string
      actor?: string
      probe?: string
      note?: string
      actorId?: string
      eventId?: string
      timestamp?: string
      nested?: { ts: string; event: string; actor: string }
    }
    expect(rec.probe).toBe('envelope-guard')
    expect(rec.note).toBe('kept')
    expect(rec.actorId).toBe('kept')
    expect(rec.eventId).toBe('kept')
    expect(rec.timestamp).toBe('kept')
    expect(rec.nested).toEqual({ ts: poisonedTs, event: 'app.crash', actor: 'not-the-signer' })
    expect(rec.ts).not.toBe(poisonedTs)
    expect(Number.isNaN(Date.parse(rec.ts))).toBe(false)
    expect(Math.abs(Date.parse(rec.ts) - Date.now())).toBeLessThan(60_000)
    expect(rec.event).toBe('settings.changed')
    expect(rec.actor).toBe('suite-actor')
    expect(rec.seq).toBe(priorSeq + 1)
    expect(rec.prev).toBe(createHash('sha256').update(prior, 'utf8').digest('hex'))
    const verdict = verifyAuditLines(lines)
    expect(verdict.breaks).toEqual([])
    expect(verdict.ok).toBe(true)
  })

  it('keeps the envelope when a detail blanks ts, event or actor', () => {
    const before = readLines()
    const prior = before[before.length - 1]
    const priorSeq = (JSON.parse(prior) as { seq: number }).seq
    setAuditActor(() => 'suite-actor')
    try {
      auditLog('settings.changed', {
        probe: 'blank-envelope',
        note: 'kept',
        ts: null,
        event: '',
        actor: undefined,
        seq: null,
        prev: ''
      })
    } finally {
      setAuditActor(() => undefined)
    }
    auditLog('settings.changed', {
      probe: 'empty-envelope',
      ts: '',
      event: '',
      actor: '',
      seq: 0,
      prev: 'GENESIS'
    })
    const lines = readLines()
    const blank = JSON.parse(lines[lines.length - 2]) as {
      ts: string | null
      seq: number
      prev: string
      event: string
      actor?: string
      probe?: string
      note?: string
    }
    const empty = JSON.parse(lines[lines.length - 1]) as {
      ts: string
      seq: number
      prev: string
      event: string
      actor?: string
      probe?: string
    }
    expect(blank.probe).toBe('blank-envelope')
    expect(blank.note).toBe('kept')
    expect(blank.ts).not.toBeNull()
    expect(blank.ts).not.toBe('')
    expect(blank.event).toBe('settings.changed')
    expect(blank.actor).toBe('suite-actor')
    expect(blank.seq).toBe(priorSeq + 1)
    expect(blank.prev).toBe(createHash('sha256').update(prior, 'utf8').digest('hex'))
    expect(empty.probe).toBe('empty-envelope')
    expect(empty.ts).not.toBe('')
    expect(empty.event).toBe('settings.changed')
    expect(empty.actor).toBeUndefined()
    expect(empty.seq).toBe(priorSeq + 2)
    expect(empty.prev).toBe(createHash('sha256').update(lines[lines.length - 2], 'utf8').digest('hex'))
    const verdict = verifyAuditLines(lines)
    expect(verdict.breaks).toEqual([])
    expect(verdict.ok).toBe(true)
  })

  it('a foreign line in the isolated user-data audit log does not break this suite chain', () => {
    const foreignRoot = logFixture.userData
    assertPrivateUserData(foreignRoot)
    process.env.ASKTOTO_USERDATA = foreignRoot
    const foreignPath = join(foreignRoot, 'logs', 'audit.log')
    expect(foreignPath).not.toBe(auditLogPath())
    const foreignLine = JSON.stringify({ ts: 'x', event: 'settings.changed', probe: 'foreign-userdata-line' })
    mkdirSync(join(foreignRoot, 'logs'), { recursive: true })
    appendFileSync(foreignPath, `${foreignLine}\n`)
    try {
      auditLog('settings.changed', { probe: 'suite-owns-chain' })
      const lines = readLines()
      expect(readFileSync(foreignPath, 'utf8')).toContain('foreign-userdata-line')
      expect(auditLogPath()).not.toBe(foreignPath)
      expect(lines.some((line) => line.includes('foreign-userdata-line'))).toBe(false)
      expect(lines.some((line) => line.includes('suite-owns-chain'))).toBe(true)
      const verdict = verifyAuditLines(lines)
      expect(verdict.breaks).toEqual([])
      expect(verdict.ok).toBe(true)
    } finally {
      try {
        dropForeignSuffix(foreignPath, foreignLine)
      } catch {
        /* the assertion already ran */
      }
    }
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

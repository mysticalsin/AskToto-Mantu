import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Settings } from '@shared/ipc'
import { MeetingExtractionSchema, type MeetingExtraction } from '@shared/brain'
import { brainPolicyOverride, DEFAULT_BRAIN_POLICY_BODY, type BrainPolicyBody } from '@shared/brain-policy'

const audit = vi.hoisted(() => vi.fn())
vi.mock('../logger', async (orig) => ({ ...(await orig<typeof import('../logger')>()), auditLog: audit }))
vi.mock('electron')

import { useStorageForTests } from '../infra/storage/meetings-storage'
import { onMeetingWithdrawn } from '../infra/meeting-withdrawn'
import { mergeExtraction } from './merge-extraction'
import { extractionSlug } from './inputs'
import { retractMeeting } from './retract-meeting'
import { runRetentionSweep, SWEEP_BATCH, addMonthsIso, isExpired } from './retention-sweep'
import { setAdminBrainPolicyProvider, setAdminBrainRetentionPolicy } from './retention-stage'
import type { CallTypeIngestPort } from './call-type-wiring'
import {
  listEntities,
  readIndex,
  readMeetingExtraction,
  readPerson,
  slugify,
  writeIndex,
  writeMeetingExtraction
} from './store'

const OLD = '2024-01-10_100000-old-call.md'
const NEW = '2026-09-01_100000-new-call.md'
const INT_OLD = '2025-09-01_100000-interview.md'
const INT_NEW = '2026-09-20_100000-interview.md'
const TODAY = new Date('2026-10-27T10:00:00Z')

// Stands for the saved answers made from meetings.
const savedAnswers = new Set<string>()
onMeetingWithdrawn(async () => savedAnswers.clear())

let folder: string
let s: Settings
let enqueued: string[]
let port: CallTypeIngestPort

const policy = (over: Partial<BrainPolicyBody> = {}) =>
  setAdminBrainPolicyProvider(() => brainPolicyOverride({ ...DEFAULT_BRAIN_POLICY_BODY, ...over }))

const md = (title: string, date: string): string =>
  [
    '---',
    'type: meeting-transcript',
    'mode: "meeting"',
    `date: ${date}`,
    `title: "${title}"`,
    '---',
    '',
    `# ${title}`,
    ''
  ].join('\n')

async function put(file: string, date: string, extra: Record<string, unknown> = {}): Promise<MeetingExtraction> {
  if (!file.startsWith('team/')) writeFileSync(join(folder, file), md(file, date))
  const x = MeetingExtractionSchema.parse({
    title24: file,
    account: { name: `Acct ${file.slice(0, 4)}`, sector: 'banking', confidence: 'EXTRACTED' },
    people: [{ name: `Person ${file.slice(0, 4)}`, role: 'CFO', org: `Acct ${file.slice(0, 4)}` }],
    commitments: [{ text: `Promise ${file.slice(0, 4)}`, by: 'you', quote: '', confidence: 'EXTRACTED' }],
    ...extra
  })
  x.source_file = file
  x.date = date
  if (!x.call_type) await mergeExtraction(s, x, { file, date, title: file })
  await writeMeetingExtraction(s, extractionSlug(file), x)
  const idx = readIndex(s)
  idx.ingested[file] = { at: 1, ok: true, sourceVersion: 'v1', ...(x.call_type ? { callType: x.call_type } : {}) }
  await writeIndex(s, idx)
  return x
}

const recruiting = { call_type: { category: 'recruiting', subtype: 'screening', source: 'user', confidence: 1 } }

beforeEach(() => {
  audit.mockClear()
  useStorageForTests()
  folder = mkdtempSync(join(tmpdir(), 'synthetic-sweep-'))
  s = { meetingsFolder: folder, encryptTranscripts: false, publishBrainPages: false } as Settings
  enqueued = []
  port = {
    updateIndex: async (settings, mutate) => {
      const idx = readIndex(settings)
      mutate(idx)
      await writeIndex(settings, idx)
    },
    enqueueIngest: async (file) => void enqueued.push(file),
    hasUsableProvider: () => true
  }
  policy()
})
afterEach(() => {
  setAdminBrainPolicyProvider(null)
  setAdminBrainRetentionPolicy(undefined)
  rmSync(folder, { recursive: true, force: true })
})

const run = () => runRetentionSweep(s, port, { now: () => TODAY })

describe('expiry rules', () => {
  it('adds months, and never expires an item whose date it cannot read', () => {
    expect(addMonthsIso('2025-10-27', 12)).toBe('2026-10-27')
    expect(addMonthsIso('not a date', 12)).toBeNull()
    const p = { recruitingRetentionMonths: 12, brainRetentionMonths: 24 }
    expect(isExpired({ date: '', call_type: { category: 'sales' } }, p, '2026-10-27')).toBeNull()
    expect(isExpired({ date: 'garbage' }, p, '2026-10-27')).toBeNull()
    expect(isExpired({ date: '2024-10-27' }, p, '2026-10-27')).toBe('brain')
    expect(isExpired({ date: '2024-10-28' }, p, '2026-10-27')).toBeNull()
    expect(isExpired({ date: '2025-10-27', call_type: { category: 'recruiting' } }, p, '2026-10-27')).toBe('recruiting')
    expect(
      isExpired(
        { date: '2026-01-01', retain_until: '2026-10-26', call_type: { category: 'recruiting' } },
        p,
        '2026-10-27'
      )
    ).toBe('recruiting')
  })
})

describe('retention sweep', () => {
  it('deletes recruiting items past retain_until and keeps the rest', async () => {
    await put(INT_OLD, '2025-09-01', {
      ...recruiting,
      retain_until: '2026-09-01',
      recruiting: { candidate: 'Cand One', role: 'Eng', evidence: [], questions: [] }
    })
    await put(INT_NEW, '2026-09-20', {
      ...recruiting,
      retain_until: '2027-09-20',
      recruiting: { candidate: 'Cand Two', role: 'Eng', evidence: [], questions: [] }
    })
    const r = await run()
    expect(r).toMatchObject({ recruitingExpired: 1, brainExpired: 0, incomplete: 0 })
    expect(readMeetingExtraction(s, slugify(INT_OLD))).toBeNull()
    expect(readMeetingExtraction(s, slugify(INT_NEW))).not.toBeNull()
    expect(readIndex(s).ingested[INT_OLD]).toMatchObject({
      skipped: 'retention_expired',
      ok: true,
      sourceVersion: 'v1'
    })
    expect(existsSync(join(folder, INT_OLD))).toBe(true) // the transcript is the user's own record
  })

  it('an admin shortening recruiting retention expires an item earlier than its stored retain_until', async () => {
    await put(INT_NEW, '2026-09-20', {
      ...recruiting,
      retain_until: '2027-09-20',
      recruiting: { candidate: 'Cand Two', role: 'Eng', evidence: [], questions: [] }
    })
    expect((await run()).recruitingExpired).toBe(0)
    policy({ recruitingRetentionMonths: 1 })
    expect((await run()).recruitingExpired).toBe(1)
  })

  it('deletes brain-derived data older than brainRetentionMonths through the per-meeting retraction, entities included', async () => {
    await put(OLD, '2024-01-10')
    await put(NEW, '2026-09-01')
    expect(readPerson(s, slugify('Person 2024'))).not.toBeNull()
    const r = await run()
    expect(r.brainExpired).toBe(1)
    expect(readMeetingExtraction(s, slugify(OLD))).toBeNull()
    expect(readPerson(s, slugify('Person 2024'))).toBeNull()
    expect(readPerson(s, slugify('Person 2026'))).not.toBeNull()
    expect(listEntities(s, 'account')).toEqual([slugify('Acct 2026')])
    expect(readIndex(s).ingested[OLD]?.skipped).toBe('retention_expired')
  })

  it('expires a shared-folder meeting without touching the own meeting of the same file name', async () => {
    const shared = `team/Robin/${NEW}`
    await put(NEW, '2026-09-01')
    await put(shared, '2024-01-10')
    const own = readIndex(s).ingested[NEW]

    expect(await run()).toMatchObject({ brainExpired: 1, incomplete: 0 })

    expect(readMeetingExtraction(s, extractionSlug(shared))).toBeNull()
    expect(readPerson(s, slugify('Person team'))).toBeNull()
    expect(readIndex(s).ingested[shared]?.skipped).toBe('retention_expired')
    expect(readMeetingExtraction(s, slugify(NEW))).not.toBeNull()
    expect(readPerson(s, slugify('Person 2026'))).not.toBeNull()
    expect(readIndex(s).ingested[NEW]).toEqual(own)
  })

  it('a shorter brain retention from the admin expires newer data; a longer local value cannot extend it', async () => {
    await put(NEW, '2026-09-01')
    expect((await run()).brainExpired).toBe(0)
    policy({ brainRetentionMonths: 1 })
    expect((await run()).brainExpired).toBe(1)
    await put(OLD, '2024-01-10')
    policy()
    s = { ...s, brainRetention: { brainRetentionMonths: 24 } } as Settings
    expect((await run()).brainExpired).toBe(1)
  })

  it('a retention retraction drops saved meeting answers, a reclassify does not', async () => {
    await put(OLD, '2024-01-10')
    await put(NEW, '2026-09-01')
    savedAnswers.add('What did we promise?')
    await retractMeeting(s, NEW, { reason: 'reclassify' })
    expect(savedAnswers.size).toBe(1)
    await run()
    expect(savedAnswers.size).toBe(0)
  })

  it('is idempotent: a second run finds nothing to do and writes no receipt', async () => {
    await put(OLD, '2024-01-10')
    await run()
    audit.mockClear()
    expect(await run()).toMatchObject({
      recruitingExpired: 0,
      brainExpired: 0,
      reevaluated: 0,
      incomplete: 0,
      more: false
    })
    expect(audit).not.toHaveBeenCalled()
  })

  it('emits one content-free receipt', async () => {
    await put(OLD, '2024-01-10')
    await run()
    const calls = audit.mock.calls.filter((c) => c[0] === 'brain.retention_sweep')
    expect(calls).toHaveLength(1)
    expect(calls[0]?.[1]).toMatchObject({ brain_expired: 1, recruiting_expired: 0 })
    const text = JSON.stringify(calls)
    expect(text).not.toContain('old-call')
    expect(text).not.toContain('Person')
    expect(text).not.toContain('Acct')
  })

  it('leaves nothing of an expired meeting in any file under .brain', async () => {
    await put(OLD, '2024-01-10')
    await put(NEW, '2026-09-01')
    await run()
    const hits: string[] = []
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        if (statSync(p).isDirectory()) walk(p)
        else if (![OLD, NEW].includes(name) && readFileSync(p, 'utf8').includes('Person 2024')) hits.push(p)
      }
    }
    walk(folder)
    expect(hits).toEqual([])
  })
})

describe('re-evaluation of skipped meetings', () => {
  async function skipped(
    file: string,
    reason: 'employment_excluded' | 'brain_disabled' | 'retention_expired'
  ): Promise<void> {
    writeFileSync(join(folder, file), md(file, '2026-09-01'))
    const idx = readIndex(s)
    idx.ingested[file] = { at: 1, ok: true, skipped: reason, attempts: 0 }
    await writeIndex(s, idx)
  }

  it('re-ingests employment_excluded meetings once the policy moves back to recruiting, and not before', async () => {
    await skipped(INT_NEW, 'employment_excluded')
    policy({ employment: 'exclude' })
    expect((await run()).reevaluated).toBe(0)
    expect(enqueued).toEqual([])
    policy({ employment: 'recruiting' })
    expect((await run()).reevaluated).toBe(1)
    expect(enqueued.map((f) => basename(f))).toEqual([INT_NEW])
  })

  it('re-ingests brain_disabled meetings only while the brain is enabled; retention_expired meetings never come back', async () => {
    await skipped(NEW, 'brain_disabled')
    await skipped(OLD, 'retention_expired')
    policy({ enabled: false })
    expect((await run()).reevaluated).toBe(0)
    policy({ enabled: true })
    await run()
    expect(enqueued.map((f) => basename(f))).toEqual([NEW])
  })

  it('drops the row of a skipped shared-folder meeting the policy admits again, so the next index finds it', async () => {
    const shared = `team/Robin/${NEW}`
    const idx = readIndex(s)
    idx.ingested[shared] = { at: 1, ok: true, skipped: 'brain_disabled', attempts: 0 }
    await writeIndex(s, idx)

    expect((await run()).reevaluated).toBe(1)

    expect(readIndex(s).ingested[shared]).toBeUndefined()
    expect(enqueued).toEqual([]) // it has no path in the own meetings folder
  })

  it('is throttled per run and resumable: the ledger rows are the cursor', async () => {
    const files = Array.from(
      { length: SWEEP_BATCH + 5 },
      (_, i) => `2026-09-${String((i % 28) + 1).padStart(2, '0')}_1000${String(i).padStart(2, '0')}-m${i}.md`
    )
    for (const f of files) await skipped(f, 'brain_disabled')
    const first = await run()
    expect(first.reevaluated).toBe(SWEEP_BATCH)
    expect(first.more).toBe(true)
    // the queue handles the first batch (rows are no longer skipped); the next run picks up the rest
    const idx = readIndex(s)
    for (const f of enqueued) delete idx.ingested[basename(f)]
    await writeIndex(s, idx)
    const second = await run()
    expect(second.reevaluated).toBe(5)
    expect(second.more).toBe(false)
    expect(new Set(enqueued).size).toBe(files.length)
  })
})

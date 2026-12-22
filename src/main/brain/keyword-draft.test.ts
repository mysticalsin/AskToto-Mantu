/**
 * A meeting no model read leaves only its state behind: no company, person, deal, promise or graph node. Records an
 * older version stored from a keyword guess are taken out again. Invented companies only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { PROVIDER_IDS } from '@shared/providers'
import type { StreamHandlers, StreamHandle, StreamOptions } from '../llm/shared'
import { clearApiKey, getSettings, setApiKey, setSettings } from '../store'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { installSpeechReadPolicy } from './__fixtures__/speech-read-policy'
import { ensureDeterministicMeetingGraph } from './deterministic-extraction'
import { brainBackfillProgress, ingestExtraction, startBackfill } from './ingest'
import { renameEntity } from './corrections'
import { brainDir, listEntities, readAccount, readIndex, readMeetingExtraction, readPerson } from './store'
import { extractMeetingDeterministically } from './deterministic-extraction'
import { slugify } from './entity-values'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'

vi.mock('electron')
vi.mock('./opportunity-pass', () => ({ runOpportunityPass: async (_port: unknown, extraction: unknown) => extraction }))
const createStreamMock = vi.hoisted(() => vi.fn())
vi.mock('../llm', () => ({ createStream: createStreamMock }))

const FILE = '2026-11-28_140000-northwind.md'
const MEETING = [
  '---',
  'type: meeting-transcript',
  'mode: "sales"',
  'date: 2026-11-28T14:00:00.000Z',
  'title: "Northwind renewal"',
  'attendees:',
  '  - Robin Vale <robin@northwindtrading.example>',
  '---',
  '',
  '## Overview',
  'Reviewed the renewal proposal with Northwind.',
  '',
  '## Decisions',
  '- Proceed to proposal stage',
  ''
].join('\n')

const MODEL_JSON = JSON.stringify({
  title24: 'Northwind renewal',
  call_type: { category: 'sales', confidence: 0.9 },
  account: { name: 'Northwind', sector: 'other', sector_confidence: 'INFERRED', confidence: 'EXTRACTED' }
})

const respondJson = (opts: StreamOptions & { handlers: StreamHandlers }): StreamHandle => {
  queueMicrotask(() => {
    opts.handlers.onDelta(MODEL_JSON)
    opts.handlers.onDone({})
  })
  return { abort: () => {} }
}

describe('keyword draft of a meeting the model did not read', () => {
  let userData = ''
  let meetingsFolder = ''
  let restorePolicy = (): void => {}

  const idle = async (): Promise<void> => {
    await vi.waitFor(() => expect(brainBackfillProgress().running).toBe(false), { timeout: 10_000 })
    await settleBrainWritesForTests()
  }

  beforeEach(() => {
    restorePolicy = installSpeechReadPolicy()
    useStorageForTests()
    userData = mkdtempSync(join(tmpdir(), 'metis-draft-'))
    meetingsFolder = mkdtempSync(join(tmpdir(), 'metis-draft-meetings-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? userData : join(userData, name)
    )
    for (const p of PROVIDER_IDS) clearApiKey(p)
    for (const name of Object.keys(process.env)) if (name.endsWith('_API_KEY')) vi.stubEnv(name, undefined)
    setSettings({ meetingsFolder, cliConnected: {} })
    createStreamMock.mockReset()
    writeFileSync(join(meetingsFolder, FILE), MEETING, 'utf8')
  })

  afterEach(async () => {
    await settleBrainWritesForTests()
    restorePolicy()
    vi.unstubAllEnvs()
    rmSync(userData, { recursive: true, force: true })
    rmSync(meetingsFolder, { recursive: true, force: true })
  })

  const repairs = async (): Promise<void> => {
    const path = './brain-repairs'
    const mod = (await import(path)) as { runBrainRepairs: (s: unknown, o?: { pauseMs: number }) => Promise<void> }
    await mod.runBrainRepairs(getSettings(), { pauseMs: 0 })
  }
  const everyEntity = (): string[] =>
    (['account', 'person', 'deal'] as const).flatMap((kind) => listEntities(getSettings(), kind))
  /** What an older version did: the keyword guess was merged and the meeting recorded as read. */
  const storeOldFallback = async (): Promise<void> => {
    const path = join(meetingsFolder, FILE)
    await ingestExtraction(getSettings(), extractMeetingDeterministically(MEETING, path), MEETING, path)
  }
  const modelRead = async (): Promise<void> => {
    setApiKey('anthropic', 'sk-ant-test-key')
    createStreamMock.mockImplementation(respondJson)
    await startBackfill(undefined, { trigger: 'user' })
    await idle()
  }

  it('stores only that the meeting is waiting to be read', async () => {
    const s = getSettings()
    await ensureDeterministicMeetingGraph(s, join(meetingsFolder, FILE))
    const record = readIndex(s).ingested[FILE]
    expect(record).toMatchObject({ ok: false, attempts: 0 })
    expect(record?.error).toBeUndefined()
    expect(everyEntity()).toEqual([])
    expect(readMeetingExtraction(s, slugify(FILE))).toBeNull()
  })

  it('takes an old guess out, even after a rename, and lets the model read the meeting', async () => {
    const s = getSettings()
    await storeOldFallback()
    expect((await renameEntity(s, { kind: 'account', id: 'northwindtrading', newName: 'Northwind Trading' })).ok).toBe(
      true
    )
    await repairs()
    expect(readIndex(s).ingested[FILE]?.ok).toBe(false)
    // The name a person typed stays, with none of the guessed items.
    expect(readAccount(s, 'northwindtrading')).toMatchObject({ name: 'Northwind Trading', meetings: [], deals: [] })
    expect(readPerson(s, 'robin-vale')).toBeNull()
    await modelRead()
    expect(readIndex(s).ingested[FILE]?.ok).toBe(true)
    expect(readAccount(s, 'northwindtrading')?.meetings).toEqual([])
    await repairs()
    expect(readAccount(s, 'northwind')?.meetings.map((m) => m.file)).toEqual([FILE])
  })

  it('leaves the record as it is while the removal cannot finish', async () => {
    const s = getSettings()
    await storeOldFallback()
    // A correction journal that cannot be read makes the removal report complete: false.
    mkdirSync(join(brainDir(s), 'corrections.json'), { recursive: true })
    await repairs()
    expect(readIndex(s).ingested[FILE]?.ok).toBe(true)
    expect(readMeetingExtraction(s, slugify(FILE))).not.toBeNull()
    rmSync(join(brainDir(s), 'corrections.json'), { recursive: true, force: true })
    await repairs()
    expect(readIndex(s).ingested[FILE]?.ok).toBe(false)
    expect(readMeetingExtraction(s, slugify(FILE))).toBeNull()
  })

  it('tries a meeting that failed only for lack of an AI again once one is ready', async () => {
    const path = './ledger-state'
    const mod = (await import(path)) as { reviveForAi: (ledger: Record<string, unknown>) => number }
    const failed = (error: string) => ({ at: 1, ok: false, attempts: 6, exhausted: true, error })
    const ledger = { a: failed('No configured AI provider.'), b: failed('fetch failed'), c: failed('Invalid JSON') }
    expect(mod.reviveForAi(ledger)).toBe(2)
    expect(ledger.a).toMatchObject({ attempts: 0 })
    expect(ledger.c).toMatchObject({ attempts: 6, exhausted: true })
  })

  it('reads the newest meetings first', async () => {
    const path = './inputs-order'
    const mod = (await import(path)) as { newestFirst: (x: Array<{ key: string }>) => Array<{ key: string }> }
    const keys = ['2026-01-05_090000-a.md', '2026-11-28_140000-b.md', '2026-03-01_100000-c.md']
    expect(mod.newestFirst(keys.map((key) => ({ key }))).map((x) => x.key)).toEqual([keys[1], keys[2], keys[0]])
  })
})

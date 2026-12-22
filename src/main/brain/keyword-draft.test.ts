/**
 * A meeting the model never read is not "indexed". The keyword fallback may fill a draft, but the ledger keeps
 * the meeting failed (so it is retried), the draft's facts stay out of the Ask context, and a later model read
 * replaces them. Invented companies only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
import { requeueKeywordDrafts } from './brain-repairs'
import { buildBrainContext } from './context'
import { readAccount, readIndex } from './store'
import { extractMeetingDeterministically } from './deterministic-extraction'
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

  it('leaves the meeting not ok, with an error and a receipt', async () => {
    const s = getSettings()
    await ensureDeterministicMeetingGraph(s, join(meetingsFolder, FILE))
    const record = readIndex(s).ingested[FILE]
    expect(record?.ok).toBe(false)
    expect(record?.error).toMatch(/keyword draft/)
    expect(record?.sourceDigest).toMatch(/^[a-f0-9]{64}$/)
  })

  it('keeps the draft out of the Ask context', async () => {
    const s = getSettings()
    await ensureDeterministicMeetingGraph(s, join(meetingsFolder, FILE))
    const { block } = await buildBrainContext(s, 'What happened with Northwindtrading?')
    expect(block).not.toContain('Northwindtrading')
  })

  it('reads it with the model once a provider is ready, and drops the guessed account', async () => {
    await ensureDeterministicMeetingGraph(getSettings(), join(meetingsFolder, FILE))
    expect(readAccount(getSettings(), 'northwindtrading')).not.toBeNull()
    setApiKey('anthropic', 'fake-anthropic-key')
    createStreamMock.mockImplementation(respondJson)
    expect((await startBackfill(undefined, { trigger: 'automatic' })).queued).toBe(1)
    await idle()
    const s = getSettings()
    expect(createStreamMock).toHaveBeenCalled()
    expect(readIndex(s).ingested[FILE]?.ok).toBe(true)
    expect(readAccount(s, 'northwind')).not.toBeNull()
    expect(readAccount(s, 'northwindtrading')).toBeNull()
  })

  it('queues an old store whose fallback was recorded as done, once', async () => {
    const s = getSettings()
    const draft = extractMeetingDeterministically(MEETING, join(meetingsFolder, FILE))
    // What earlier builds stored: the fallback result, merged and marked ok.
    await ingestExtraction(s, draft, MEETING, join(meetingsFolder, FILE), undefined, undefined, undefined, undefined)
    expect(readIndex(s).ingested[FILE]?.ok).toBe(true)
    expect((await requeueKeywordDrafts(s)).requeued).toBe(1)
    expect(readIndex(s).ingested[FILE]?.ok).toBe(false)
    expect((await requeueKeywordDrafts(s)).requeued).toBe(0)
  })
})

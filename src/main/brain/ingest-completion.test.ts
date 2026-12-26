import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { getSettings, setSettings, setApiKey, clearApiKey } from '../store'
import type { StreamOptions, StreamHandlers } from '../llm/shared'
import { createStream } from '../llm'
import * as brainStore from './store'
import * as publish from './publish'
import { MeetingExtractionSchema } from '@shared/brain'
import {
  extractionSlug,
  requestBackfillRun,
  requestSourceRefresh,
  resumeBackfillIfPending,
  startBackfill,
  startRebuild,
  enqueueIngest,
  brainBackfillProgress
} from './ingest'
import { useStorageForTests } from '../infra/storage/meetings-storage'
import { settleBrainWritesForTests } from '../test-helpers/settle-brain-writes'
import { installSpeechReadPolicy } from './__fixtures__/speech-read-policy'

// S3b: the focused opportunity pass adds its own model call for sales/delivery meetings; it has its own suites
// (opportunity-pass.test.ts, ingest-opportunity.test.ts), so this suite's exact call counts exercise the main extraction only.
vi.mock('./opportunity-pass', () => ({ runOpportunityPass: async (_port: unknown, extraction: unknown) => extraction }))

vi.mock('electron')
vi.mock('../llm', () => ({ createStream: vi.fn() }))
vi.mock('./publish', async (original) => {
  const actual = await original<typeof import('./publish')>()
  return {
    ...actual,
    publishForExtraction: vi.fn(actual.publishForExtraction),
    publishIndexes: vi.fn(actual.publishIndexes),
    publishAll: vi.fn(actual.publishAll)
  }
})

// A publication is several file writes away; a loaded Windows disk needs more than the 1s default.
const SLOW_DISK = { timeout: 15_000 }

function gate() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

describe('backfill run completion observes real work', () => {
  let profile: string
  let folder: string
  let releases: Array<() => void>
  let restoreSpeechReadPolicy: () => void = () => {}
  const success = (opts: StreamOptions & { handlers: StreamHandlers }) => {
    queueMicrotask(() => {
      opts.handlers.onDelta('{"call_type":{"category":"sales","confidence":0.9}}')
      opts.handlers.onDone({})
    })
    return { abort: () => {} }
  }
  const meeting = (name: string) => {
    const path = join(folder, name)
    writeFileSync(path, '---\ndate: 2026-01-01\n---\nSynthetic meeting transcript.\n')
    return path
  }
  const trackedGate = () => {
    const g = gate()
    releases.push(g.release)
    return g
  }

  beforeEach(() => {
    restoreSpeechReadPolicy = installSpeechReadPolicy()
    useStorageForTests()
    profile = mkdtempSync(join(tmpdir(), 'metis-completion-profile-'))
    folder = mkdtempSync(join(tmpdir(), 'metis-completion-meetings-'))
    vi.mocked(app.getPath).mockImplementation((name) => (name === 'userData' ? profile : join(profile, name)))
    for (const name of Object.keys(process.env)) if (name.endsWith('_API_KEY')) vi.stubEnv(name, undefined)
    // A picked model keeps today's route: these cases are about failover and retry, not about which model reads first.
    setSettings({
      meetingsFolder: folder,
      teamTranscriptFolders: [],
      publishBrainPages: false,
      providerModels: { anthropic: 'claude-sonnet-4-6' }
    })
    setApiKey('anthropic', 'synthetic-test-key')
    vi.mocked(createStream).mockReset().mockImplementation(success)
    vi.mocked(publish.publishIndexes).mockClear()
    releases = []
  })
  afterEach(async () => {
    try {
      releases.forEach((release) => release())
      vi.restoreAllMocks()
      setApiKey('anthropic', 'synthetic-test-key')
      vi.mocked(createStream).mockImplementation(success)
      setSettings({ meetingsFolder: folder, teamTranscriptFolders: [] })
      await startBackfill(undefined, { force: true })
      await vi.waitFor(() => expect(brainBackfillProgress().running).toBe(false), { timeout: 10_000 })
      await settleBrainWritesForTests()
    } finally {
      try {
        await settleBrainWritesForTests()
      } finally {
        restoreSpeechReadPolicy()
        restoreSpeechReadPolicy = () => {}
        rmSync(profile, { recursive: true, force: true })
        rmSync(folder, { recursive: true, force: true })
        vi.unstubAllEnvs()
      }
    }
  })

  it('does not complete an empty run before its deferred scan has executed', async () => {
    const run = await requestBackfillRun({ force: true })
    let settled = false
    void run.completion.then(() => {
      settled = true
    })
    expect(run.result).toEqual({ queued: 0, preparing: true })
    await Promise.resolve()
    expect(settled).toBe(false)
    await expect(run.completion).resolves.toEqual({ ok: true, total: 0, failed: 0 })
  })

  it('waits for final index publication after durable extraction and merge', async () => {
    meeting('one.md')
    const finalPublication = trackedGate()
    let reached!: () => void
    const publishing = new Promise<void>((done) => {
      reached = done
    })
    vi.mocked(publish.publishIndexes).mockImplementationOnce(async () => {
      reached()
      await finalPublication.promise
    })
    const run = await requestBackfillRun({ force: true })
    let settled = false
    void run.completion.then(() => {
      settled = true
    })
    // Awaits the publication itself: a polled deadline is missed on a slow Windows disk.
    await publishing
    expect(brainStore.readIndex(getSettings()).ingested['one.md']?.ok).toBe(true)
    expect(settled).toBe(false)
    finalPublication.release()
    await expect(run.completion).resolves.toEqual({ ok: true, total: 1, failed: 0 })
    expect(brainStore.readIndex(getSettings()).backfillRequested).toBe(false)
  })

  it('coalesces an existing legacy batch without an early callback or duplicate extraction', async () => {
    meeting('legacy.md')
    const extraction = trackedGate()
    vi.mocked(createStream).mockImplementationOnce((opts) => {
      void extraction.promise.then(() => success(opts))
      return { abort: () => {} }
    })
    const callback = vi.fn()
    await startBackfill(callback)
    const first = await requestBackfillRun({ force: true })
    const second = await requestBackfillRun({ force: true })
    expect(second.completion).toBe(first.completion)
    expect(callback).not.toHaveBeenCalled()
    extraction.release()
    await expect(first.completion).resolves.toEqual({ ok: true, total: 1, failed: 0 })
    expect(callback).toHaveBeenCalledTimes(1)
    expect(createStream).toHaveBeenCalledTimes(1)
  })

  it('returns a failed outcome for extraction errors and preserves retry intent', async () => {
    meeting('failed.md')
    vi.mocked(createStream).mockImplementation((opts) => {
      queueMicrotask(() => opts.handlers.onError('synthetic provider failure'))
      return { abort: () => {} }
    })
    await expect((await requestBackfillRun({ force: true })).completion).resolves.toEqual({
      ok: false,
      error: 'incomplete',
      total: 1,
      failed: 1
    })
    expect(brainStore.readIndex(getSettings()).ingested['failed.md']?.ok).toBe(false)
    expect(brainStore.readIndex(getSettings()).backfillRequested).toBe(true)
  })

  it('counts deferred sources without pretending no-provider work succeeded', async () => {
    meeting('a.md')
    meeting('b.md')
    clearApiKey('anthropic')
    await expect((await requestBackfillRun({ force: true })).completion).resolves.toEqual({
      ok: false,
      error: 'no-provider',
      total: 2,
      failed: 0
    })
    expect(brainStore.readIndex(getSettings()).backfillRequested).toBe(true)
  })

  it('settles a provider lost mid-batch without consuming the remaining source', async () => {
    for (const name of ['a.md', 'b.md', 'c.md', 'd.md']) meeting(name)
    const extraction = trackedGate()
    vi.mocked(createStream).mockImplementation((opts) => {
      void extraction.promise.then(() => success(opts))
      return { abort: () => {} }
    })
    const run = await requestBackfillRun({ force: true })
    await vi.waitFor(() => expect(createStream).toHaveBeenCalledTimes(3))
    clearApiKey('anthropic')
    extraction.release()
    await expect(run.completion).resolves.toEqual({ ok: false, error: 'no-provider', total: 4, failed: 0 })
    expect(Object.values(brainStore.readIndex(getSettings()).ingested).filter((row) => row.ok)).toHaveLength(3)
    expect(brainStore.readIndex(getSettings()).backfillRequested).toBe(true)
  })

  it('reports a deferred scan failure instead of succeeding or leaving preparation stuck', async () => {
    const blocked = join(profile, 'not-a-directory')
    writeFileSync(blocked, 'synthetic')
    setSettings({ teamTranscriptFolders: [blocked] })
    await expect((await requestBackfillRun({ force: true })).completion).resolves.toEqual({
      ok: false,
      error: 'scan-failed',
      total: 0,
      failed: 0
    })
    expect(brainBackfillProgress().preparing).toBeFalsy()
    expect(brainStore.readIndex(getSettings()).backfillRequested).toBe(true)
  })

  it('observes rejected detached index writes instead of trusting the swallowed lock tail', async () => {
    vi.spyOn(brainStore, 'writeIndex').mockRejectedValueOnce(new Error('synthetic disk failure'))
    await expect((await requestBackfillRun({ force: true })).completion).resolves.toEqual({
      ok: false,
      error: 'write-failed',
      total: 0,
      failed: 0
    })
    expect(brainStore.readIndex(getSettings()).backfillRequested).toBe(true)
  })

  it('reports final publication rejection and retains durable retry state', async () => {
    meeting('publish.md')
    vi.mocked(publish.publishIndexes).mockRejectedValueOnce(new Error('synthetic publication failure'))
    await expect((await requestBackfillRun({ force: true })).completion).resolves.toEqual({
      ok: false,
      error: 'publication-failed',
      total: 1,
      failed: 0
    })
    expect(brainStore.readIndex(getSettings()).backfillRequested).toBe(true)
  })

  it('repairs a local checkpoint without requiring a provider', async () => {
    const file = meeting('checkpoint.md')
    const sourceDigest = createHash('sha256').update(readFileSync(file)).digest('hex')
    const sourceRootId = createHash('sha256').update(realpathSync.native(folder), 'utf8').digest('hex')
    clearApiKey('anthropic')
    await brainStore.writeMeetingExtraction(
      getSettings(),
      brainStore.slugify('checkpoint.md'),
      MeetingExtractionSchema.parse({
        title24: 'Synthetic repair',
        sourceDigest,
        sourceRootId
      })
    )
    const persisted = brainStore.readMeetingExtraction(getSettings(), brainStore.slugify('checkpoint.md'))
    expect(persisted?.sourceDigest).toBe(sourceDigest)
    expect(persisted?.sourceRootId).toBe(sourceRootId)
    const providerCallsBefore = vi.mocked(createStream).mock.calls.length
    await expect((await requestBackfillRun({ force: true })).completion).resolves.toEqual({
      ok: true,
      total: 1,
      failed: 0
    })
    expect(createStream).not.toHaveBeenCalled()
    expect(vi.mocked(createStream).mock.calls.length - providerCallsBefore).toBe(0)
    const indexed = brainStore.readIndex(getSettings()).ingested['checkpoint.md']
    expect(indexed?.sourceDigest).toBe(sourceDigest)
    expect(indexed?.sourceRootId).toBe(sourceRootId)
  })

  it('awaits a source refresh replay and publication without blocking its drain callback', async () => {
    const file = meeting('refresh.md')
    await (await requestBackfillRun({ force: true })).completion
    await vi.waitFor(() => expect(brainBackfillProgress().running).toBe(false))
    await settleBrainWritesForTests()
    writeFileSync(file, '---\ndate: 2026-01-01\n---\nSynthetic edited meeting, new content.\n')
    const replayPublication = trackedGate()
    let replaying = false
    vi.mocked(publish.publishAll).mockImplementationOnce(async () => {
      replaying = true
      await replayPublication.promise
    })
    await requestSourceRefresh()
    const run = await requestBackfillRun({ force: true })
    let settled = false
    void run.completion.then(() => {
      settled = true
    })
    await vi.waitFor(() => expect(replaying).toBe(true))
    expect(settled).toBe(false)
    replayPublication.release()
    await expect(run.completion).resolves.toEqual({ ok: true, total: 1, failed: 0 })
  })

  it('waits for the recap gate then refuses a source version changed after extraction', async () => {
    const file = meeting('recap.md')
    const recap = trackedGate()
    const run = await requestBackfillRun({ force: true }, recap.promise)
    let settled = false
    void run.completion.then(() => {
      settled = true
    })
    await vi.waitFor(() => expect(brainStore.readIndex(getSettings()).ingested['recap.md']?.ok).toBe(true), {
      timeout: 10_000
    })
    expect(settled).toBe(false)
    writeFileSync(file, '---\ndate: 2026-01-01\n---\nSynthetic transcript with a newly saved recap.\n')
    recap.release()
    await expect(run.completion).resolves.toEqual({ ok: false, error: 'incomplete', total: 1, failed: 0 })
    expect(brainStore.readIndex(getSettings()).backfillRequested).toBe(true)
  })

  it('checks source freshness again when a file changes during final publication', async () => {
    const file = meeting('during-publication.md')
    await (await requestBackfillRun({ force: true })).completion
    const publication = trackedGate()
    let publishing = false
    vi.mocked(publish.publishIndexes).mockImplementationOnce(async () => {
      publishing = true
      await publication.promise
    })
    const run = await requestBackfillRun({ force: true })
    await vi.waitFor(() => expect(publishing).toBe(true), SLOW_DISK)
    writeFileSync(file, 'Synthetic changed transcript while publication was pending.\n')
    publication.release()
    await expect(run.completion).resolves.toEqual({ ok: false, error: 'incomplete', total: 1, failed: 0 })
  })

  it('includes a live meeting joining the lane while the recap gate is pending', async () => {
    const recap = trackedGate()
    const run = await requestBackfillRun({ force: true }, recap.promise)
    await vi.waitFor(() => expect(brainBackfillProgress().preparing).toBeFalsy())
    const file = meeting('new-live.md')
    await enqueueIngest(file)
    await vi.waitFor(() => expect(brainStore.readIndex(getSettings()).ingested['new-live.md']?.ok).toBe(true))
    recap.release()
    await expect(run.completion).resolves.toEqual({ ok: true, total: 1, failed: 0 })
  })

  it('waits for every coalesced prerequisite and contains a rejected recap', async () => {
    const firstGate = trackedGate()
    const secondGate = trackedGate()
    const first = await requestBackfillRun({ force: true }, firstGate.promise)
    const second = await requestBackfillRun(
      { force: true },
      secondGate.promise.then(() => {
        throw new Error('synthetic recap failure')
      })
    )
    expect(first.completion).toBe(second.completion)
    let settled = false
    void first.completion.then(() => {
      settled = true
    })
    firstGate.release()
    await vi.waitFor(() => expect(brainBackfillProgress().preparing).toBeFalsy())
    expect(settled).toBe(false)
    secondGate.release()
    await expect(first.completion).resolves.toEqual({ ok: false, error: 'incomplete', total: 0, failed: 0 })
    expect(brainStore.readIndex(getSettings()).backfillRequested).toBe(true)
  })

  it('reports source refresh publication failure without wedging its completion callback', async () => {
    const file = meeting('refresh-failure.md')
    await (await requestBackfillRun({ force: true })).completion
    writeFileSync(file, 'Synthetic edited source for a failed final replay publication.\n')
    vi.mocked(publish.publishAll).mockRejectedValueOnce(new Error('synthetic replay publication failure'))
    await requestSourceRefresh()
    await expect((await requestBackfillRun({ force: true })).completion).resolves.toEqual({
      ok: false,
      error: 'publication-failed',
      total: 1,
      failed: 0
    })
    expect(brainBackfillProgress().running).toBe(false)
    expect(brainStore.readIndex(getSettings()).backfillRequested).toBe(true)
  })

  it('still runs legacy drain callbacks and settles when the index stays unwritable', async () => {
    vi.spyOn(brainStore, 'writeIndex').mockImplementation(async () => {
      await new Promise<void>((resolve) => setImmediate(resolve))
      throw new Error('synthetic persistent disk failure')
    })
    const callback = vi.fn()
    await startBackfill(callback, { force: true })
    const run = await requestBackfillRun({ force: true })
    await vi.waitFor(() => expect(callback).toHaveBeenCalledTimes(1), { timeout: 200, interval: 10 })
    await expect(run.completion).resolves.toEqual({ ok: false, error: 'write-failed', total: 0, failed: 0 })
  })

  it('counts a failed durable job even when writing its failure record also rejects', async () => {
    meeting('write-failure.md')
    const write = brainStore.writeIndex
    vi.spyOn(brainStore, 'writeMeetingExtraction').mockRejectedValueOnce(new Error('synthetic extraction disk failure'))
    vi.spyOn(brainStore, 'writeIndex').mockImplementation(async (settings, idx) => {
      if (idx.ingested['write-failure.md'] && !idx.ingested['write-failure.md'].ok)
        throw new Error('synthetic failure-ledger write failure')
      return write(settings, idx)
    })
    await expect((await requestBackfillRun({ force: true })).completion).resolves.toEqual({
      ok: false,
      error: 'write-failed',
      total: 1,
      failed: 1
    })
    expect(brainBackfillProgress()).toMatchObject({ running: false, total: 1, done: 1, failed: 1 })
    expect(brainStore.readIndex(getSettings()).backfillRequested).toBe(true)
  })

  it('waits for a newly joined live job even when final publication fails', async () => {
    const publication = trackedGate()
    const extraction = trackedGate()
    let publishing = false
    vi.mocked(publish.publishIndexes).mockImplementationOnce(async () => {
      publishing = true
      await publication.promise
      throw new Error('synthetic late publication failure')
    })
    const run = await requestBackfillRun({ force: true })
    let settled = false
    void run.completion.then(() => {
      settled = true
    })
    await vi.waitFor(() => expect(publishing).toBe(true), SLOW_DISK)
    vi.mocked(createStream).mockImplementationOnce((opts) => {
      void extraction.promise.then(() => success(opts))
      return { abort: () => {} }
    })
    await enqueueIngest(meeting('late-live.md'))
    publication.release()
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
    expect(settled).toBe(false)
    extraction.release()
    await expect(run.completion).resolves.toEqual({ ok: false, error: 'publication-failed', total: 1, failed: 0 })
  })

  it('retries failed rebuild page publication rather than only refreshing index pages', async () => {
    const file = meeting('retry-replay.md')
    await (await requestBackfillRun({ force: true })).completion
    writeFileSync(file, 'Synthetic edited source awaiting replay publication.\n')
    vi.mocked(publish.publishAll).mockClear().mockRejectedValueOnce(new Error('synthetic replay publication failure'))
    await requestSourceRefresh()
    await expect((await requestBackfillRun({ force: true })).completion).resolves.toMatchObject({
      ok: false,
      error: 'publication-failed'
    })
    await expect((await requestBackfillRun({ force: true })).completion).resolves.toEqual({
      ok: true,
      total: 0,
      failed: 0
    })
    expect(publish.publishAll).toHaveBeenCalledTimes(2)
    expect(brainStore.readIndex(getSettings()).replayPending).toBe(false)
    expect(brainStore.readIndex(getSettings()).backfillRequested).toBe(false)
  })

  it('resumes both pending refresh and replay markers without another purge or duplicate replay', async () => {
    const file = meeting('boot-replay.md')
    await (await requestBackfillRun({ force: true })).completion
    writeFileSync(file, 'Synthetic changed source for boot publication recovery.\n')
    const purge = vi.spyOn(brainStore, 'purgeBrain')
    vi.mocked(publish.publishAll).mockClear().mockRejectedValueOnce(new Error('synthetic interrupted publication'))
    await requestSourceRefresh()
    await expect((await requestBackfillRun({ force: true })).completion).resolves.toMatchObject({
      ok: false,
      error: 'publication-failed'
    })
    expect(brainStore.readIndex(getSettings())).toMatchObject({
      replayPending: true,
      sourceRefreshRequested: true,
      backfillRequested: true
    })
    const publication = trackedGate()
    let retrying = false
    vi.mocked(publish.publishAll).mockImplementationOnce(async () => {
      retrying = true
      await publication.promise
    })
    resumeBackfillIfPending()
    resumeBackfillIfPending()
    const run = await requestBackfillRun({ force: true })
    await vi.waitFor(() => expect(retrying).toBe(true), SLOW_DISK)
    expect(brainStore.readIndex(getSettings())).toMatchObject({ replayPending: true, sourceRefreshRequested: true })
    publication.release()
    await expect(run.completion).resolves.toEqual({ ok: true, total: 0, failed: 0 })
    expect(publish.publishAll).toHaveBeenCalledTimes(2)
    expect(purge).toHaveBeenCalledTimes(1)
    expect(createStream).toHaveBeenCalledTimes(2)
    expect(brainStore.readIndex(getSettings())).toMatchObject({
      replayPending: false,
      sourceRefreshRequested: false,
      backfillRequested: false
    })
  })

  it('can retry replay after a refresh scan throws before registering its drain callback', async () => {
    meeting('scan-retry.md')
    await (await requestBackfillRun({ force: true })).completion
    const blocked = join(profile, 'unavailable-shared-folder')
    writeFileSync(blocked, 'synthetic regular file, not a directory')
    setSettings({ teamTranscriptFolders: [blocked] })
    await requestSourceRefresh()
    await expect((await requestBackfillRun({ force: true })).completion).resolves.toEqual({
      ok: false,
      error: 'scan-failed',
      total: 1,
      failed: 0
    })
    setSettings({ teamTranscriptFolders: [] })
    await expect((await requestBackfillRun({ force: true })).completion).resolves.toEqual({
      ok: true,
      total: 1,
      failed: 0
    })
    expect(brainStore.readIndex(getSettings())).toMatchObject({
      replayPending: false,
      sourceRefreshRequested: false,
      backfillRequested: false
    })
  })

  it('refuses an overlapping rebuild during publication instead of losing its lifecycle callback', async () => {
    meeting('overlap-replay.md')
    const publication = trackedGate()
    let publishing = false
    vi.mocked(publish.publishAll).mockImplementationOnce(async () => {
      publishing = true
      await publication.promise
    })
    const purge = vi.spyOn(brainStore, 'purgeBrain')
    await startRebuild(getSettings())
    await vi.waitFor(() => expect(publishing).toBe(true), SLOW_DISK)
    await expect(startRebuild(getSettings())).resolves.toMatchObject({ queued: 0, error: expect.any(String) })
    expect(purge).toHaveBeenCalledTimes(1)
    const run = await requestBackfillRun({ force: true })
    publication.release()
    await expect(run.completion).resolves.toMatchObject({ ok: true })
  })

  it('gives only one concurrent rebuild ownership of asynchronous preflight and purge', async () => {
    meeting('overlap-preflight.md')
    const extraction = trackedGate()
    vi.mocked(createStream).mockImplementation((opts) => {
      void extraction.promise.then(() => success(opts))
      return { abort: () => {} }
    })
    const purge = vi.spyOn(brainStore, 'purgeBrain')
    const results = await Promise.all([startRebuild(getSettings()), startRebuild(getSettings())])
    expect(results.filter((result) => result.error)).toHaveLength(1)
    expect(purge).toHaveBeenCalledTimes(1)
    const run = await requestBackfillRun({ force: true })
    extraction.release()
    await expect(run.completion).resolves.toEqual({ ok: true, total: 1, failed: 0 })
  })

  it('keeps an absent own-root scan failed after the index write recreates it, then recovers', async () => {
    clearApiKey('anthropic')
    rmSync(folder, { recursive: true, force: true })
    expect(existsSync(folder)).toBe(false)

    const interrupted = await requestBackfillRun({ force: true })
    await expect(interrupted.completion).resolves.toEqual({ ok: false, error: 'scan-failed', total: 0, failed: 0 })
    await settleBrainWritesForTests()

    expect(existsSync(folder)).toBe(true)
    expect(brainStore.readIndex(getSettings()).backfillRequested).toBe(true)
    expect(createStream).not.toHaveBeenCalled()
    expect(brainBackfillProgress()).toMatchObject({ running: false })
    expect(brainBackfillProgress().preparing).not.toBe(true)

    setApiKey('anthropic', 'synthetic-test-key')
    meeting('restored-own-root.md')
    const recovered = await requestBackfillRun({ force: true })
    await expect(recovered.completion).resolves.toEqual({ ok: true, total: 1, failed: 0 })
    expect(brainStore.readIndex(getSettings()).backfillRequested).toBe(false)
    expect(createStream).toHaveBeenCalledTimes(1)
  })

  it('reconciles an own checkpoint during team-root loss and retries the same sources after recovery', async () => {
    const teamFolder = join(profile, 'shared')
    mkdirSync(teamFolder)
    const teamKey = 'team/shared/team-recovery.md'
    const teamBytes = Buffer.from('---\ndate: 2026-01-01\n---\nSynthetic team transcript.\n', 'utf8')
    const teamFile = join(teamFolder, 'team-recovery.md')
    writeFileSync(teamFile, teamBytes)
    const teamStats = statSync(teamFile)
    const teamVersion = `${Math.round(teamStats.mtimeMs)}:${teamStats.size}`
    const teamSourceDigest = createHash('sha256').update(teamBytes).digest('hex')
    const teamSourceRootId = createHash('sha256').update(realpathSync.native(teamFolder), 'utf8').digest('hex')
    const teamRecord = {
      at: Date.now(),
      ok: true,
      sourceVersion: teamVersion,
      sourceDigest: teamSourceDigest,
      sourceRootId: teamSourceRootId
    }
    setSettings({ teamTranscriptFolders: [teamFolder] })
    await brainStore.writeMeetingExtraction(
      getSettings(),
      extractionSlug(teamKey),
      MeetingExtractionSchema.parse({
        title24: 'Synthetic team recovery',
        sourceDigest: teamSourceDigest,
        sourceRootId: teamSourceRootId
      })
    )
    const seededIndex = brainStore.readIndex(getSettings())
    seededIndex.ingested[teamKey] = teamRecord
    seededIndex.backfillRequested = true
    seededIndex.sourceRefreshRequested = false
    seededIndex.replayPending = false
    await brainStore.writeIndex(getSettings(), seededIndex)

    const ownFile = meeting('own-recovery.md')
    const ownBytes = readFileSync(ownFile)
    const ownSourceDigest = createHash('sha256').update(ownBytes).digest('hex')
    const ownSourceRootId = createHash('sha256').update(realpathSync.native(folder), 'utf8').digest('hex')
    await brainStore.writeMeetingExtraction(
      getSettings(),
      brainStore.slugify('own-recovery.md'),
      MeetingExtractionSchema.parse({
        title24: 'Synthetic own recovery',
        sourceDigest: ownSourceDigest,
        sourceRootId: ownSourceRootId
      })
    )
    clearApiKey('anthropic')
    rmSync(teamFolder, { recursive: true, force: true })
    vi.mocked(createStream).mockClear()
    vi.mocked(publish.publishAll).mockClear()
    const purge = vi.spyOn(brainStore, 'purgeBrain')
    expect(existsSync(teamFolder)).toBe(false)

    const interrupted = await requestBackfillRun({ force: true })
    await expect(interrupted.completion).resolves.toMatchObject({ ok: false, error: 'scan-failed', failed: 0 })
    await settleBrainWritesForTests()

    const partial = brainStore.readIndex(getSettings())
    expect(partial.ingested['own-recovery.md']?.ok).toBe(true)
    expect(partial.ingested[teamKey]).toEqual(teamRecord)
    expect(partial).toMatchObject({ backfillRequested: true, sourceRefreshRequested: false, replayPending: false })
    expect(brainStore.readMeetingExtraction(getSettings(), extractionSlug(teamKey))).toMatchObject({
      sourceDigest: teamSourceDigest,
      sourceRootId: teamSourceRootId
    })
    expect(brainStore.readMeetingExtraction(getSettings(), brainStore.slugify('own-recovery.md'))).toMatchObject({
      sourceDigest: ownSourceDigest,
      sourceRootId: ownSourceRootId
    })
    expect(createStream).not.toHaveBeenCalled()
    expect(publish.publishAll).not.toHaveBeenCalled()
    expect(purge).not.toHaveBeenCalled()
    expect(brainBackfillProgress()).toMatchObject({ running: false })
    expect(brainBackfillProgress().preparing).not.toBe(true)

    mkdirSync(teamFolder, { recursive: true })
    writeFileSync(teamFile, teamBytes)
    const restoredMtime = new Date(Math.round(teamStats.mtimeMs))
    utimesSync(teamFile, restoredMtime, restoredMtime)
    const restoredStats = statSync(teamFile)
    expect(`${Math.round(restoredStats.mtimeMs)}:${restoredStats.size}`).toBe(teamVersion)

    const recovered = await requestBackfillRun({ force: true })
    await expect(recovered.completion).resolves.toMatchObject({ ok: true, failed: 0 })
    const finalIndex = brainStore.readIndex(getSettings())
    expect(finalIndex).toMatchObject({ backfillRequested: false, sourceRefreshRequested: false, replayPending: false })
    expect(finalIndex.ingested[teamKey]).toEqual(teamRecord)
    expect(finalIndex.ingested['own-recovery.md']?.ok).toBe(true)
    expect(brainStore.readMeetingExtraction(getSettings(), extractionSlug(teamKey))).toMatchObject({
      sourceDigest: teamSourceDigest,
      sourceRootId: teamSourceRootId
    })
    expect(createStream).not.toHaveBeenCalled()
    expect(publish.publishAll).not.toHaveBeenCalled()
    expect(purge).not.toHaveBeenCalled()
  })

  it('re-extracts a previously indexed meeting whose sourceVersion drifted on disk during a forced update', async () => {
    const file = meeting('drifted.md')
    await expect((await requestBackfillRun({ force: true, trigger: 'user' })).completion).resolves.toEqual({
      ok: true,
      total: 1,
      failed: 0
    })
    await vi.waitFor(() => expect(brainBackfillProgress().running).toBe(false))
    await settleBrainWritesForTests()
    const beforeVersion = brainStore.readIndex(getSettings()).ingested['drifted.md']?.sourceVersion
    expect(beforeVersion).toBeTruthy()

    writeFileSync(file, '---\ndate: 2026-01-01\n---\nSynthetic meeting transcript updated with a saved recap.\n')
    const afterStats = statSync(file)
    const afterVersion = `${Math.round(afterStats.mtimeMs)}:${afterStats.size}`
    expect(afterVersion).not.toBe(beforeVersion)

    vi.mocked(createStream).mockClear()
    await expect((await requestBackfillRun({ force: true, trigger: 'user' })).completion).resolves.toEqual({
      ok: true,
      total: 1,
      failed: 0
    })
    expect(createStream).toHaveBeenCalledTimes(1)
    const updatedIndex = brainStore.readIndex(getSettings())
    expect(updatedIndex.ingested['drifted.md']?.ok).toBe(true)
    expect(updatedIndex.ingested['drifted.md']?.sourceVersion).toBe(afterVersion)
    expect(updatedIndex.backfillRequested).toBe(false)
  })
})

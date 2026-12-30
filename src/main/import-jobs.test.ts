import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { IMPORT_CHUNK_SECONDS, type TranscriptLine } from '@shared/ipc'
import { VAD_V2_MIN_FREE_MEMORY_BYTES } from '@shared/asr-hardware-preference'
import { vadWindowsFromPcm } from '@shared/vad'
import { readModuleSource } from '../test-helpers/module-source'
import {
  armDecoderReadyWait,
  assembleVadPcmAndRelease,
  catchFailDecoder,
  decoderSlotIsStale,
  decodeSkipThrough,
  ImportJobManager,
  scheduleImportRecovery,
  type DecoderReadyWait,
  type ImportJob,
  type ImportJobStore,
  type ImportSpeakerAttempt
} from './import-jobs'
import { prepareImportCheckpoint } from './import-job-pipelines'

class MemoryStore implements ImportJobStore {
  readonly jobs = new Map<string, ImportJob>()
  readonly held = new Set<string>()
  readonly policyHeld = new Set<string>()

  async save(job: ImportJob): Promise<void> {
    this.jobs.set(job.jobId, structuredClone(job))
  }

  async list(): Promise<ImportJob[]> {
    return [...this.jobs.values()].filter((job) => !this.held.has(job.jobId)).map((job) => structuredClone(job))
  }

  async remove(jobId: string): Promise<void> {
    this.jobs.delete(jobId)
    this.held.delete(jobId)
    this.policyHeld.delete(jobId)
  }

  async markExistingJobsHeld(reason: 'policy' | 'restart' = 'restart') {
    for (const id of this.jobs.keys()) {
      this.held.add(id)
      if (reason === 'policy') this.policyHeld.add(id)
    }
    return {
      jobIds: [...this.held],
      policyHeldJobIds: [...this.policyHeld],
      inventoryOverflow: false,
      policyHoldOverflow: false
    }
  }

  async listHeldJobIds() {
    return {
      jobIds: [...this.held],
      policyHeldJobIds: [...this.policyHeld],
      inventoryOverflow: false,
      policyHoldOverflow: false
    }
  }

  async loadHeld(jobId: string): Promise<ImportJob | undefined> {
    const job = this.held.has(jobId) ? this.jobs.get(jobId) : undefined
    return job ? structuredClone(job) : undefined
  }

  async markHeld(jobId: string): Promise<boolean> {
    if (!this.jobs.has(jobId)) return false
    this.held.add(jobId)
    this.policyHeld.add(jobId)
    return true
  }

  async clearHold(jobId: string): Promise<void> {
    this.held.delete(jobId)
    this.policyHeld.delete(jobId)
  }
}

function createManager(overrides: Partial<ConstructorParameters<typeof ImportJobManager>[0]> = {}) {
  const store = new MemoryStore()
  const decode = vi.fn()
  const transcribe = vi.fn(async (_pcm?: unknown, _opts?: unknown) => 'recognized speech')
  const saveMeeting = vi.fn(async () => 'saved-import.md')
  const enqueueIngest = vi.fn()
  const generateRecap = vi.fn(async () => undefined)
  const updateRecap = vi.fn(async () => {})
  const manager = new ImportJobManager({
    store,
    decode,
    transcribe,
    saveMeeting,
    enqueueIngest,
    generateRecap,
    updateRecap,
    freeMemoryBytes: () => 2 * VAD_V2_MIN_FREE_MEMORY_BYTES,
    now: () => 1_700_000_000_000,
    newId: () => 'job-1',
    ...overrides
  })
  return { manager, store, decode, transcribe, saveMeeting, enqueueIngest, generateRecap, updateRecap }
}

const source = {
  path: '/safe/interview.mp3',
  name: 'interview.mp3',
  sizeBytes: 42,
  mtimeMs: 1_700_000_000_000
}

it('MQA-309 the decoder replays PCM for VAD window checkpoints', () => {
  expect(decodeSkipThrough({ pipeline: 'vad-v2', cursor: 3 })).toBe(0)
  expect(decodeSkipThrough({ pipeline: 'vad-v1', cursor: 3 })).toBe(0)
  expect(decodeSkipThrough({ cursor: 3 })).toBe(3)
  const index = readFileSync(join(__dirname, 'index.ts'), 'utf8')
  expect(index).toContain('const skipThrough = decodeSkipThrough(job)')
  expect(index).toContain("'import-decoder:source-start', { jobId: job.jobId, skipThrough }")
})

// --- MQA-235 vad-v2 PCM fixtures ------------------------------------------------------------------------
// vadWindowsFromPcm (src/shared/vad.ts) needs REAL speech-shaped signal to emit a window at all — plain
// silence, and even a single loud sample, either never endpoint or get dropped by the steady-bed gate.
// Reusing the exact technique src/shared/vad.test.ts proves works: a sine burst (real signal, not silence)
// followed by enough trailing silence (> the 0.6s endpoint) to close the window, built with vad.test.ts's
// own sineBurst/silence/concat helpers. Window counts/offsets below are pinned by direct measurement
// against vadWindowsFromPcm itself (see the assertions that use it directly, e.g. the timestamp test) —
// nothing here is a guess.
const SR = 16_000

function sineBurst(sec: number, amp = 0.3, hz = 220): Float32Array {
  const n = Math.round(sec * SR)
  const buf = new Float32Array(n)
  for (let i = 0; i < n; i++) buf[i] = amp * Math.sin((2 * Math.PI * hz * i) / SR)
  return buf
}

function silencePcm(sec: number): Float32Array {
  return new Float32Array(Math.round(sec * SR))
}

function concatPcm(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((sum, p) => sum + p.length, 0))
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.length
  }
  return out
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** One VAD window: a single burst closed out by trailing silence. */
function oneWindowPcm(): Float32Array {
  return concatPcm(sineBurst(0.6), silencePcm(1.0))
}

/** Two non-overlapping VAD windows, back to back. */
function twoWindowPcm(): Float32Array {
  return concatPcm(sineBurst(0.6), silencePcm(1.0), sineBurst(0.6), silencePcm(1.0))
}

/** Two VAD windows preceded by 2s of leading silence, so the first window's real offset into the
 *  recording is unambiguously > 0 (proves import-jobs.ts threads the window's OWN start sample, not the
 *  slab/chunk index, into each line's timestamp). */
function leadingSilenceTwoWindowPcm(): Float32Array {
  return concatPcm(silencePcm(2.0), sineBurst(0.6), silencePcm(2.0), sineBurst(0.6), silencePcm(2.0))
}

describe('ImportJobManager', () => {
  it('pins the persona active at start() into the job so a mid-queue persona switch cannot reshape the recap', async () => {
    let liveMode = 'sales'
    const { manager, store } = createManager({ personaMode: () => liveMode })

    const job = await manager.start(source)
    expect(job.mode).toBe('sales')

    liveMode = 'general' // user switches persona while the import sits in the queue
    expect(manager.get('job-1')?.mode).toBe('sales')
    expect(store.jobs.get('job-1')?.mode).toBe('sales') // survives a restart via the checkpoint
  })

  it('leaves the persona pin absent when no personaMode dep is wired (older-build checkpoints fall back to live mode)', async () => {
    const { manager } = createManager()
    const job = await manager.start(source)
    expect(job.mode).toBeUndefined()
  })

  it('stamps the current decode chunk size and the vad-v2 pipeline marker into a freshly started job (MQA-235)', async () => {
    const { manager } = createManager()
    const job = await manager.start(source)
    expect(job.chunkSec).toBe(IMPORT_CHUNK_SECONDS)
    expect(job.pipeline).toBe('vad-v2')
  })

  it('uses the bounded legacy slab pipeline when free memory cannot safely admit whole-recording VAD', async () => {
    const { manager, transcribe } = createManager({
      freeMemoryBytes: () => VAD_V2_MIN_FREE_MEMORY_BYTES - 1
    })

    const job = await manager.start(source)
    expect(job.pipeline).toBeUndefined()

    await manager.acceptDecodedChunk('job-1', 0, 1, oneWindowPcm())
    // Legacy transcribes each bounded decoder slab immediately rather than retaining all slabs for VAD.
    expect(transcribe).toHaveBeenCalledTimes(1)
    await manager.finishDecoding('job-1', 1)
    expect(manager.get('job-1')?.state).toBe('done')
  })

  it('reports memory-heavy work only while a VAD-v2 job owns decoded-audio admission', async () => {
    const gate = deferred<string>()
    const { manager } = createManager({ transcribe: vi.fn(() => gate.promise) })
    await manager.start(source)
    expect(manager.hasMemoryHeavyWork()).toBe(true)

    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
    const finishing = manager.finishDecoding('job-1')
    await vi.waitFor(() => expect(manager.hasMemoryHeavyWork()).toBe(true))
    gate.resolve('recognized speech')
    await finishing
    expect(manager.hasMemoryHeavyWork()).toBe(false)

    const bounded = createManager({ freeMemoryBytes: () => VAD_V2_MIN_FREE_MEMORY_BYTES - 1 })
    await bounded.manager.start(source)
    expect(bounded.manager.hasMemoryHeavyWork()).toBe(false)
  })

  it('keeps memory pressure asserted while a VAD overflow checkpoint is being persisted', async () => {
    const checkpointStarted = deferred<void>()
    const releaseCheckpoint = deferred<void>()
    let holdOverflowCheckpoint = false
    const durable = new Map<string, ImportJob>()
    const store: ImportJobStore = {
      async save(job) {
        durable.set(job.jobId, structuredClone(job))
        if (holdOverflowCheckpoint && job.pipeline === undefined && job.state === 'decoding') {
          checkpointStarted.resolve()
          await releaseCheckpoint.promise
        }
      },
      async list() {
        return [...durable.values()].map((job) => structuredClone(job))
      },
      async remove(jobId) {
        durable.delete(jobId)
      }
    }
    const { manager } = createManager({ store })
    await manager.start(source)

    // Reaching the real overflow transition needs a 90-minute (~345 MB) PCM fixture. Seed only the
    // bounded counter, not 345 MB of samples, then exercise the actual overflow checkpoint ordering.
    const internals = manager as unknown as {
      jobs: Map<string, ImportJob>
      pcmByJob: Map<string, { slabs: Float32Array[]; samples: number }>
    }
    internals.pcmByJob.set('job-1', { slabs: [], samples: 16_000 * 60 * 90 })
    holdOverflowCheckpoint = true
    const accepting = manager.acceptDecodedChunk('job-1', 0, 1, oneWindowPcm())
    await checkpointStarted.promise

    expect(manager.get('job-1')?.pipeline).toBeUndefined()
    expect(manager.hasMemoryHeavyWork()).toBe(true)

    releaseCheckpoint.resolve()
    await accepting
    expect(manager.hasMemoryHeavyWork()).toBe(false)
  })

  it('rechecks free memory at actual decoder admission, downgrading a queued VAD job to bounded slabs and reporting that snapshot', async () => {
    const GIB = 1024 ** 3
    let freeMemoryBytes = 2 * VAD_V2_MIN_FREE_MEMORY_BYTES
    let nextId = 0
    const onDecodeAdmission = vi.fn()
    const { manager, decode } = createManager({
      freeMemoryBytes: () => freeMemoryBytes,
      totalMemoryBytes: () => 16 * GIB,
      onDecodeAdmission,
      newId: () => `job-${++nextId}`
    })
    const secondSource = { ...source, path: '/safe/second.mp3', name: 'second.mp3' }

    await manager.startMany([source, secondSource])
    expect(manager.get('job-2')?.state).toBe('queued')

    freeMemoryBytes = VAD_V2_MIN_FREE_MEMORY_BYTES - 1
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
    await manager.finishDecoding('job-1')

    expect(decode).toHaveBeenLastCalledWith(expect.objectContaining({ jobId: 'job-2', pipeline: undefined }))
    expect(onDecodeAdmission).toHaveBeenLastCalledWith(
      expect.objectContaining({ jobId: 'job-2', pipeline: undefined }),
      { totalMemoryBytes: 16 * GIB, freeMemoryBytes }
    )
  })

  it('restarts a durable VAD checkpoint on bounded slabs when low memory is observed at resume admission', async () => {
    const { manager, store, decode } = createManager({
      freeMemoryBytes: () => VAD_V2_MIN_FREE_MEMORY_BYTES - 1
    })
    await store.save({
      jobId: 'job-1',
      sourcePath: source.path,
      sourceName: source.name,
      sourceSizeBytes: source.sizeBytes,
      sourceMtimeMs: source.mtimeMs,
      title: 'Interrupted VAD import',
      state: 'failed',
      cursor: 1,
      totalChunks: 2,
      pipeline: 'vad-v2',
      chunkSec: IMPORT_CHUNK_SECONDS,
      lines: [{ t: source.mtimeMs, speaker: 'unknown', text: 'durable VAD window' }],
      progressPct: 60,
      durationMs: 24_000,
      createdAt: 1,
      updatedAt: 1
    })

    await manager.recover()
    await manager.resume('job-1')

    expect(decode).toHaveBeenLastCalledWith(
      expect.objectContaining({
        jobId: 'job-1',
        pipeline: undefined,
        cursor: 0,
        lines: []
      })
    )
    expect(manager.get('job-1')).toMatchObject({ pipeline: undefined, cursor: 0, totalChunks: 0 })
    expect(manager.get('job-1')?.progressPct).toBeUndefined()
  })

  it('fails and releases the decode slot when admission preparation rejects', async () => {
    let nextId = 0
    const decode = vi.fn()
    const onDecodeAdmission = vi.fn(async (job: ImportJob) => {
      if (job.jobId === 'job-1') throw new Error('optional model release failed')
    })
    const { manager } = createManager({
      decode,
      onDecodeAdmission,
      newId: () => `job-${++nextId}`
    })

    await manager.startMany([
      { ...source, name: 'first.m4a' },
      { ...source, name: 'second.wav' }
    ])

    expect(manager.get('job-1')).toMatchObject({
      state: 'failed',
      error: 'optional model release failed'
    })
    expect(manager.get('job-2')?.state).toBe('decoding')
    expect(decode).toHaveBeenCalledTimes(1)
    expect(decode).toHaveBeenLastCalledWith(expect.objectContaining({ jobId: 'job-2' }))
  })

  it('drops decoder slab references as soon as the contiguous VAD input has been assembled', () => {
    const slabs = [new Float32Array([1, 2]), new Float32Array([3, 4])]

    const pcm = assembleVadPcmAndRelease(slabs)

    expect([...pcm]).toEqual([1, 2, 3, 4])
    expect(slabs).toHaveLength(0)
  })

  it.each([
    'transcribing',
    'failed'
  ] as const)('MQA-309 restarts %s vad-v1 checkpoints at the new pause-aware boundaries', async (state) => {
    const { manager, store, decode, transcribe } = createManager()
    await store.save({
      jobId: 'job-1',
      sourcePath: source.path,
      sourceName: source.name,
      sourceSizeBytes: source.sizeBytes,
      sourceMtimeMs: source.mtimeMs,
      title: 'Old interrupted import',
      state,
      cursor: 1,
      totalChunks: 2,
      pipeline: 'vad-v1',
      chunkSec: IMPORT_CHUNK_SECONDS,
      lines: [{ t: source.mtimeMs, speaker: 'unknown', text: 'old hard-cut fragment' }],
      progressPct: 65,
      createdAt: 1,
      updatedAt: 1
    })
    await manager.recover()
    await manager.resume('job-1')
    expect(decode).toHaveBeenCalledWith(expect.objectContaining({ pipeline: 'vad-v2', cursor: 0, lines: [] }))
    expect(manager.get('job-1')?.progressPct).toBeUndefined()
    const pcm = twoWindowPcm()
    await manager.acceptDecodedChunk('job-1', 0, 0, pcm)
    await manager.finishDecoding('job-1')
    expect(transcribe).toHaveBeenCalledTimes(vadWindowsFromPcm(pcm, SR).length)
    expect(manager.get('job-1')?.lines.some((line) => line.text === 'old hard-cut fragment')).toBe(false)
  })

  it('times each bounded-path line by the audio before it, because chunks end at pauses and differ in length', async () => {
    const { manager } = createManager({ freeMemoryBytes: () => 0 })
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, sineBurst(10))
    await manager.acceptDecodedChunk('job-1', 1, 0, sineBurst(5))
    await manager.acceptDecodedChunk('job-1', 2, 0, sineBurst(2))
    expect(manager.get('job-1')?.lines.map((line) => line.t - source.mtimeMs)).toEqual([0, 10_000, 15_000])
    expect(manager.get('job-1')?.durationMs).toBe(17_000)
  })

  it('restarts a bounded-path checkpoint that was cut on the fixed 12 s clock', () => {
    const old = { cursor: 2, totalChunks: 4, lines: [], durationMs: 24_000, chunkSec: IMPORT_CHUNK_SECONDS }
    const job = { ...old } as unknown as ImportJob
    prepareImportCheckpoint(job)
    expect(job.cursor).toBe(0)
    const current = { ...old, slabCut: 'pause' } as unknown as ImportJob
    prepareImportCheckpoint(current)
    expect(current.cursor).toBe(2)
  })

  it('MQA-310 saves full decoded duration including the final utterance and trailing silence', async () => {
    const { manager, saveMeeting } = createManager()
    const pcm = concatPcm(sineBurst(1), silencePcm(2))
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, pcm)
    await manager.finishDecoding('job-1')
    expect(saveMeeting).toHaveBeenCalledWith(expect.objectContaining({ durationMs: 3000 }), expect.any(Function))
  })

  // MQA-235: phase 1 (acceptDecodedChunk) only BUFFERS decoded slabs now — no ASR, no per-chunk state
  // change. Segmentation (vadWindowsFromPcm) and window-by-window transcription both happen inside
  // finishDecoding, once the whole recording is known.
  it('buffers decoded slabs without transcribing during phase 1, then transcribes one checkpointed line per VAD window at finishDecoding', async () => {
    const { manager, decode, transcribe } = createManager()

    const job = await manager.start(source)
    expect(job.state).toBe('decoding')
    expect(decode).toHaveBeenCalledWith(expect.objectContaining({ jobId: 'job-1', sourcePath: source.path }))

    await manager.acceptDecodedChunk('job-1', 0, 0, twoWindowPcm())
    expect(transcribe).not.toHaveBeenCalled() // phase 1: buffered, not yet transcribed
    expect(manager.get('job-1')?.state).toBe('decoding')

    await manager.finishDecoding('job-1')

    expect(transcribe).toHaveBeenCalledTimes(2) // one call per VAD window
    // No probeLanguageName wired -> the language vote abstains -> every window decodes with `language: null`.
    for (const call of transcribe.mock.calls) expect(call[1]).toEqual({ language: null })

    // The checkpoint is gone from the store by now — finalize() removes it once the job reaches 'done'
    // (a terminal job is represented by its meeting file instead) — so assert against the in-memory job.
    const done = manager.get('job-1')!
    expect(done.cursor).toBe(2)
    expect(done.lines).toHaveLength(2)
    expect(done.lines.every((line) => line.speaker === 'unknown' && line.text === 'recognized speech')).toBe(true)
    expect(done.state).toBe('done') // consumeVadPcm hands off to the shared finalize() to complete
  })

  it("stamps each line's t from its window's real offset into the recording — monotonic, first offset > 0 given leading silence (MQA-235)", async () => {
    const { manager } = createManager()
    const pcm = leadingSilenceTwoWindowPcm()
    // Ground truth computed with the SAME shared segmenter import-jobs.ts calls — this is exact, not a
    // guess at magic sample offsets that would rot the moment vad.ts's padding/trim constants change.
    const expectedWindows = vadWindowsFromPcm(pcm, SR)
    expect(expectedWindows).toHaveLength(2)

    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, pcm)
    await manager.finishDecoding('job-1')

    const lines = manager.get('job-1')!.lines
    expect(lines).toHaveLength(2)
    expect(lines[0].t).toBe(source.mtimeMs + Math.round((expectedWindows[0].start / SR) * 1000))
    expect(lines[1].t).toBe(source.mtimeMs + Math.round((expectedWindows[1].start / SR) * 1000))
    expect(lines[0].t).toBeGreaterThan(source.mtimeMs) // leading silence -> real content starts after t=0
    expect(lines[1].t).toBeGreaterThan(lines[0].t) // monotonic
  })

  it('scales decoder progress into the vad-v2 decode-phase band (0-15%) while state is decoding, and never regresses', async () => {
    const { manager, store } = createManager()
    await manager.start(source)

    await manager.reportProgress('job-1', 100) // decoder over-reports; pre-scale clamps to 99 first
    expect(manager.get('job-1')?.progressPct).toBe(15) // round(99 * 0.15)
    expect(store.jobs.get('job-1')?.progressPct).toBe(15)

    await manager.reportProgress('job-1', 10) // a later, lower decoder tick must never regress the bar
    expect(manager.get('job-1')?.progressPct).toBe(15)
  })

  it('retries one failed transcription before checkpointing the window (vad-v2)', async () => {
    const transcribe = vi
      .fn()
      .mockRejectedValueOnce(new Error('temporary ASR error'))
      .mockResolvedValueOnce('recovered')
    const { manager } = createManager({ transcribe })
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())

    await manager.finishDecoding('job-1')

    expect(transcribe).toHaveBeenCalledTimes(2)
    expect(manager.get('job-1')?.cursor).toBe(1)
    expect(manager.get('job-1')?.lines.map((line) => line.text)).toEqual(['recovered'])
  })

  // MQA-235: a freshly-started job is always vad-v2, so "the decoder learns totalChunks only at EOF" is no
  // longer reachable through start() — that's now legacy-only machinery, which survives ONLY for a
  // recovered pre-MQA-235 checkpoint (see import-jobs.ts's `pipeline` field doc-comment) or past the
  // >90min overflow degrade (covered separately below, structurally). This drives that surviving path.
  it('a recovered legacy (pre-vad-v2) checkpoint still supports a streaming decoder that learns total chunk count only at EOF', async () => {
    const first = createManager()
    await first.store.save({
      jobId: 'job-1',
      sourcePath: source.path,
      sourceName: source.name,
      sourceSizeBytes: source.sizeBytes,
      sourceMtimeMs: source.mtimeMs,
      title: 'Interview',
      state: 'decoding',
      cursor: 0,
      totalChunks: 0,
      chunkSec: IMPORT_CHUNK_SECONDS,
      lines: [],
      createdAt: 1,
      updatedAt: 1
      // no `pipeline` field: an older-build (pre-MQA-235) in-flight checkpoint.
    })
    const second = createManager()
    ;(second.store as MemoryStore).jobs.clear()
    ;(second.store as MemoryStore).jobs.set('job-1', (first.store as MemoryStore).jobs.get('job-1')!)
    const listCheckpointPayloads = vi.spyOn(second.store, 'list')

    await second.manager.recover()
    expect(listCheckpointPayloads).not.toHaveBeenCalled()
    expect(second.decode).not.toHaveBeenCalled()
    expect(second.manager.list()).toEqual([])
    await expect(second.manager.snapshot()).resolves.toMatchObject({
      jobs: [],
      heldJobIds: ['job-1'],
      policyBlocked: false,
      inventoryOverflow: false
    })
    expect(second.decode).not.toHaveBeenCalled() // boot inventories only; Resume is explicit
    await second.manager.resume('job-1')
    expect(second.manager.get('job-1')?.pipeline).toBeUndefined() // manual Resume preserves legacy pipeline semantics

    await second.manager.acceptDecodedChunk('job-1', 0, 0, new Float32Array([1]))
    await second.manager.acceptDecodedChunk('job-1', 1, 0, new Float32Array([2]))
    await second.manager.finishDecoding('job-1', 2)

    expect(second.saveMeeting).toHaveBeenCalledTimes(1)
    expect(second.manager.get('job-1')).toMatchObject({ state: 'done', cursor: 2, totalChunks: 2 })
  })

  it('keeps a failed job resumable without discarding already checkpointed transcript lines (vad-v2)', async () => {
    const transcribe = vi.fn().mockResolvedValueOnce('first').mockRejectedValue(new Error('ASR unavailable'))
    const { manager } = createManager({ transcribe })
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, twoWindowPcm())

    // Unlike the legacy acceptDecodedChunk path, finishDecoding never throws on an internal failure — it
    // routes through fail() and returns normally so the decoder's own promise chain stays clean.
    await manager.finishDecoding('job-1')

    const failed = manager.get('job-1')!
    expect(failed.state).toBe('failed')
    expect(failed.cursor).toBe(1) // window 0 checkpointed; window 1 never advanced the cursor
    expect(failed.lines.map((line) => line.text)).toEqual(['first'])
  })

  it('resumes mid-transcription: a decoder re-feed replays every slab, but only the un-transcribed windows call transcribe again (vad-v2)', async () => {
    const transcribe = vi.fn().mockResolvedValueOnce('first').mockRejectedValue(new Error('ASR unavailable'))
    const { manager, decode } = createManager({ transcribe })
    const pcm = twoWindowPcm()
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, pcm)
    await manager.finishDecoding('job-1')

    expect(manager.get('job-1')).toMatchObject({ state: 'failed', cursor: 1 })
    expect(transcribe).toHaveBeenCalledTimes(3) // window 0 (1 call) + window 1 (2 retried attempts)

    transcribe.mockReset().mockResolvedValue('second')
    await manager.resume('job-1')
    expect(decode).toHaveBeenCalledTimes(2) // resume always triggers a full fresh decode, never a partial one

    // The decoder re-feeds every slab from scratch — buffered PCM was cleared on the earlier failure (see
    // import-jobs.ts's fail()/pump() takePcm() calls) — deterministic re-segmentation then reproduces the
    // SAME window boundaries, and the durable cursor (1) skips window 0.
    await manager.acceptDecodedChunk('job-1', 0, 0, pcm)
    await manager.finishDecoding('job-1')

    expect(transcribe).toHaveBeenCalledTimes(1) // only the un-transcribed remainder (window 1) hit ASR again
    const done = manager.get('job-1')!
    expect(done.state).toBe('done')
    expect(done.lines.map((line) => line.text)).toEqual(['first', 'second'])
  })

  // MQA-235: the whole-recording language vote. LANGUAGE_VOTE_PROBES=5 spreads its picks across the
  // recording, deduplicated to unique window indices — with 2 windows that's exactly windows {0, 1}, so
  // twoWindowPcm() drives both a clean majority and a tie with just two probe calls.
  describe('whole-recording language vote (MQA-235)', () => {
    it('a >=2-probe agreement hard-pins every transcribe call to the voted language', async () => {
      const probeLanguageName = vi.fn().mockResolvedValue('French')
      const { manager, transcribe } = createManager({ probeLanguageName })
      await manager.start(source)
      await manager.acceptDecodedChunk('job-1', 0, 0, twoWindowPcm())

      await manager.finishDecoding('job-1')

      expect(probeLanguageName).toHaveBeenCalled()
      for (const call of transcribe.mock.calls) expect(call[1]).toEqual({ language: 'French' })
    })

    it('abstains (language stays null) when probes disagree — no majority, engines keep guessing per window', async () => {
      const probeLanguageName = vi.fn().mockResolvedValueOnce('French').mockResolvedValueOnce('German')
      const { manager, transcribe } = createManager({ probeLanguageName })
      await manager.start(source)
      await manager.acceptDecodedChunk('job-1', 0, 0, twoWindowPcm())

      await manager.finishDecoding('job-1')

      for (const call of transcribe.mock.calls) expect(call[1]).toEqual({ language: null })
    })

    it('abstains when every probe returns null (a failed/unavailable prober)', async () => {
      const probeLanguageName = vi.fn().mockResolvedValue(null)
      const { manager, transcribe } = createManager({ probeLanguageName })
      await manager.start(source)
      await manager.acceptDecodedChunk('job-1', 0, 0, twoWindowPcm())

      await manager.finishDecoding('job-1')

      for (const call of transcribe.mock.calls) expect(call[1]).toEqual({ language: null })
    })
  })

  describe('per-window diarization (deps.speakerFor, MQA-235)', () => {
    it("lands a diarization result on line.name while speaker stays 'unknown'", async () => {
      const speakerFor = vi.fn().mockResolvedValue('Alex')
      const { manager } = createManager({ beginSpeakers: () => true, speakerFor })
      await manager.start(source)
      await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())

      await manager.finishDecoding('job-1')

      const lines = manager.get('job-1')?.lines ?? []
      expect(lines).toHaveLength(1)
      expect(lines[0]).toMatchObject({ speaker: 'unknown', name: 'Alex' })
    })

    it('a throwing speakerFor is best-effort and never fails the import', async () => {
      const speakerFor = vi.fn().mockRejectedValue(new Error('extractor unavailable'))
      const { manager } = createManager({ beginSpeakers: () => true, speakerFor })
      await manager.start(source)
      await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())

      await manager.finishDecoding('job-1')

      const job = manager.get('job-1')!
      expect(job.state).toBe('done')
      expect(job.lines).toHaveLength(1)
      expect(job.lines[0].speaker).toBe('unknown')
      expect(job.lines[0].name).toBeUndefined()
    })

    it('does not use a legacy global speaker callback when an attempt was not explicitly admitted', async () => {
      const speakerFor = vi.fn().mockResolvedValue('Wrong person')
      const finalizeSpeakers = vi.fn(() => new Map([['Wrong person', 'Still wrong']]))
      const disposeSpeakers = vi.fn()
      const { manager } = createManager({ speakerFor, finalizeSpeakers, disposeSpeakers })
      await manager.start(source)
      await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())

      await manager.finishDecoding('job-1')

      expect(manager.get('job-1')?.lines).toMatchObject([{ speaker: 'unknown', text: 'recognized speech' }])
      expect(manager.get('job-1')?.lines[0].name).toBeUndefined()
      expect(speakerFor).not.toHaveBeenCalled()
      expect(finalizeSpeakers).not.toHaveBeenCalled()
      expect(disposeSpeakers).not.toHaveBeenCalled()
    })

    it.each([
      ['refuses', () => false],
      [
        'throws',
        () => {
          throw new Error('speaker admission unavailable')
        }
      ]
    ])('keeps ASR anonymous when beginSpeakers %s', async (_label, beginSpeakers) => {
      const speakerFor = vi.fn().mockResolvedValue('Wrong person')
      const finalizeSpeakers = vi.fn(() => new Map([['Wrong person', 'Still wrong']]))
      const disposeSpeakers = vi.fn()
      const { manager } = createManager({ beginSpeakers, speakerFor, finalizeSpeakers, disposeSpeakers })
      await manager.start(source)
      await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())

      await manager.finishDecoding('job-1')

      expect(manager.get('job-1')).toMatchObject({
        state: 'done',
        lines: [{ speaker: 'unknown', text: 'recognized speech' }]
      })
      expect(manager.get('job-1')?.lines[0].name).toBeUndefined()
      expect(speakerFor).not.toHaveBeenCalled()
      expect(finalizeSpeakers).not.toHaveBeenCalled()
      expect(disposeSpeakers).not.toHaveBeenCalled()
    })

    it('passes one frozen attempt identity through begin, every window, finalize, and dispose before the next decode', async () => {
      let n = 0
      const events: string[] = []
      const identities: ImportSpeakerAttempt[] = []
      const decode = vi.fn((job: ImportJob) => {
        events.push(`decode:${job.jobId}`)
      })
      const beginSpeakers = vi.fn((attempt: ImportSpeakerAttempt) => {
        identities.push(attempt)
        events.push(`begin:${attempt.jobId}:${attempt.attemptId}`)
        return true
      })
      const speakerFor = vi.fn(async (_samples: Float32Array, attempt: ImportSpeakerAttempt) => {
        identities.push(attempt)
        events.push(`speaker:${attempt.jobId}:${attempt.attemptId}`)
        return 'Speaker2'
      })
      const finalizeSpeakers = vi.fn((attempt: ImportSpeakerAttempt) => {
        identities.push(attempt)
        events.push(`finalize:${attempt.jobId}:${attempt.attemptId}`)
        return new Map([['Speaker2', 'Speaker1']])
      })
      const disposeSpeakers = vi.fn((attempt: ImportSpeakerAttempt) => {
        identities.push(attempt)
        events.push(`dispose:${attempt.jobId}:${attempt.attemptId}`)
      })
      const { manager } = createManager({
        newId: () => `job-${++n}`,
        decode,
        beginSpeakers,
        speakerFor,
        finalizeSpeakers,
        disposeSpeakers,
        generateRecap: vi.fn(async (job: ImportJob) => {
          events.push(`recap:${job.jobId}`)
          return undefined
        })
      })
      await manager.startMany([
        { ...source, name: 'first.m4a' },
        { ...source, name: 'second.wav' }
      ])
      await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())

      await manager.finishDecoding('job-1')

      const first = identities[0]
      expect(first).toEqual({ jobId: 'job-1', attemptId: 1 })
      expect(Object.isFrozen(first)).toBe(true)
      expect(identities.slice(0, 4).every((attempt) => attempt === first)).toBe(true)
      expect(manager.get('job-1')?.lines[0]).toMatchObject({ speaker: 'unknown', name: 'Speaker1' })
      expect(events).toEqual([
        'begin:job-1:1',
        'decode:job-1',
        'speaker:job-1:1',
        'finalize:job-1:1',
        'dispose:job-1:1',
        'begin:job-2:2',
        'decode:job-2',
        'recap:job-1'
      ])
    })

    it('waits for a cancelled speaker continuation before disposing once and admitting the next job', async () => {
      let n = 0
      const pendingSpeaker = deferred<string | null>()
      const events: string[] = []
      const decode = vi.fn((job: ImportJob) => {
        events.push(`decode:${job.jobId}`)
      })
      const beginSpeakers = vi.fn((attempt: ImportSpeakerAttempt) => {
        events.push(`begin:${attempt.jobId}:${attempt.attemptId}`)
        return true
      })
      const speakerFor = vi.fn((_samples: Float32Array, attempt: ImportSpeakerAttempt) => {
        events.push(`speaker:${attempt?.jobId ?? 'missing'}:${attempt?.attemptId ?? 'missing'}`)
        return pendingSpeaker.promise
      })
      const disposeSpeakers = vi.fn((attempt: ImportSpeakerAttempt) => {
        events.push(`dispose:${attempt.jobId}:${attempt.attemptId}`)
      })
      const { manager } = createManager({
        newId: () => `job-${++n}`,
        decode,
        beginSpeakers,
        speakerFor,
        disposeSpeakers
      })
      await manager.startMany([
        { ...source, name: 'first.m4a' },
        { ...source, name: 'second.wav' }
      ])
      await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
      const finishing = manager.finishDecoding('job-1')
      await vi.waitFor(() => expect(speakerFor).toHaveBeenCalledTimes(1))

      await manager.cancel('job-1')
      expect(disposeSpeakers).not.toHaveBeenCalled()
      expect(decode).toHaveBeenCalledTimes(1)

      pendingSpeaker.resolve('Late person')
      await finishing

      expect(manager.get('job-1')).toMatchObject({ state: 'cancelled', lines: [] })
      expect(disposeSpeakers).toHaveBeenCalledTimes(1)
      expect(events.indexOf('dispose:job-1:1')).toBeLessThan(events.indexOf('begin:job-2:2'))
      expect(events.indexOf('begin:job-2:2')).toBeLessThan(events.indexOf('decode:job-2'))
    })

    it('queues a same-job resume behind its failed pending speaker attempt and ignores the stale result', async () => {
      const pendingSpeaker = deferred<string | null>()
      const events: string[] = []
      const decode = vi.fn((job: ImportJob) => {
        events.push(`decode:${job.jobId}`)
      })
      const beginSpeakers = vi.fn((attempt: ImportSpeakerAttempt) => {
        events.push(`begin:${attempt.attemptId}`)
        return true
      })
      const speakerFor = vi.fn((_samples: Float32Array, attempt: ImportSpeakerAttempt) => {
        events.push(`speaker:${attempt?.attemptId ?? 'missing'}`)
        return pendingSpeaker.promise
      })
      const finalizeSpeakers = vi.fn((attempt: ImportSpeakerAttempt) => {
        events.push(`finalize:${attempt.attemptId}`)
        return null
      })
      const disposeSpeakers = vi.fn((attempt: ImportSpeakerAttempt) => {
        events.push(`dispose:${attempt.attemptId}`)
      })
      const { manager } = createManager({ decode, beginSpeakers, speakerFor, finalizeSpeakers, disposeSpeakers })
      await manager.start(source)
      await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
      const finishing = manager.finishDecoding('job-1')
      await vi.waitFor(() => expect(speakerFor).toHaveBeenCalledTimes(1))

      await manager.failDecoder('job-1', 'decoder timed out')
      await manager.resume('job-1')
      expect(decode).toHaveBeenCalledTimes(1)

      pendingSpeaker.resolve('Stale Speaker1')
      await finishing

      expect(manager.get('job-1')).toMatchObject({ state: 'decoding', cursor: 0, lines: [] })
      expect(decode).toHaveBeenCalledTimes(2)
      expect(finalizeSpeakers).not.toHaveBeenCalled()
      expect(events.indexOf('dispose:1')).toBeLessThan(events.indexOf('begin:2'))
      expect(events.indexOf('begin:2')).toBeLessThan(events.lastIndexOf('decode:job-1'))
      expect(disposeSpeakers).toHaveBeenCalledTimes(1)
    })

    it('rejects jobId-only decoder continuations while a failed retained attempt is waiting to unwind', async () => {
      const pendingSpeaker = deferred<string | null>()
      const speakerFor = vi.fn(() => pendingSpeaker.promise)
      const { manager, decode } = createManager({ beginSpeakers: () => true, speakerFor })
      await manager.start(source)
      await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
      const finishing = manager.finishDecoding('job-1')
      await vi.waitFor(() => expect(speakerFor).toHaveBeenCalledTimes(1))

      await manager.failDecoder('job-1', 'decoder timed out')
      await manager.resume('job-1')

      await expect(manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())).rejects.toThrow(
        'Import is not accepting audio for this attempt.'
      )
      await manager.finishDecoding('job-1')
      expect(manager.get('job-1')).toMatchObject({ state: 'queued', cursor: 0, lines: [] })
      expect(decode).toHaveBeenCalledTimes(1)

      pendingSpeaker.resolve('stale')
      await finishing
      expect(manager.get('job-1')).toMatchObject({ state: 'decoding', cursor: 0, lines: [] })
      expect(decode).toHaveBeenCalledTimes(2)
    })

    it('ignores stale progress and failure callbacks while a failed retained attempt is queued for resume', async () => {
      const pendingSpeaker = deferred<string | null>()
      const speakerFor = vi.fn(() => pendingSpeaker.promise)
      const { manager, decode } = createManager({ beginSpeakers: () => true, speakerFor })
      await manager.start(source)
      await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
      const finishing = manager.finishDecoding('job-1')
      await vi.waitFor(() => expect(speakerFor).toHaveBeenCalledTimes(1))

      await manager.failDecoder('job-1', 'decoder timed out')
      await manager.resume('job-1')
      const before = manager.get('job-1')
      await manager.reportProgress('job-1', 88)
      await manager.failDecoder('job-1', 'stale decoder failure')

      expect(manager.get('job-1')).toMatchObject({
        state: 'queued',
        cursor: 0,
        lines: []
      })
      expect(manager.get('job-1')?.progressPct).toBe(before?.progressPct)
      expect(manager.get('job-1')?.error).toBeUndefined()
      expect(decode).toHaveBeenCalledTimes(1)

      pendingSpeaker.resolve('stale')
      await finishing
      expect(manager.get('job-1')?.state).toBe('decoding')
      expect(decode).toHaveBeenCalledTimes(2)
    })

    it('does not start the VAD save tail when failure and resume win while the next admission is pending', async () => {
      let n = 0
      const secondDecode = deferred<void>()
      const decode = vi.fn((job: ImportJob) => (job.jobId === 'job-2' ? secondDecode.promise : undefined))
      const { manager, saveMeeting } = createManager({ newId: () => `job-${++n}`, decode })
      await manager.startMany([
        { ...source, name: 'first.m4a' },
        { ...source, name: 'second.wav' }
      ])
      await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
      const finishing = manager.finishDecoding('job-1')
      await vi.waitFor(() => expect(decode).toHaveBeenCalledTimes(2))

      await manager.failDecoder('job-1', 'late decoder failure')
      await manager.resume('job-1')
      expect(manager.get('job-1')?.state).toBe('queued')

      secondDecode.resolve()
      await finishing

      expect(saveMeeting).not.toHaveBeenCalled()
      expect(manager.get('job-1')).toMatchObject({ state: 'queued', cursor: 1 })
    })

    it('does not start the legacy save tail when failure and resume win while the next admission is pending', async () => {
      const secondDecode = deferred<void>()
      const decode = vi.fn((job: ImportJob) => (job.jobId === 'job-2' ? secondDecode.promise : undefined))
      const { manager, store, saveMeeting } = createManager({ decode })
      await store.save({
        jobId: 'job-1',
        sourcePath: source.path,
        sourceName: 'legacy.wav',
        sourceSizeBytes: source.sizeBytes,
        sourceMtimeMs: source.mtimeMs,
        title: 'Legacy',
        state: 'queued',
        cursor: 0,
        totalChunks: 1,
        chunkSec: IMPORT_CHUNK_SECONDS,
        lines: [],
        createdAt: 1,
        updatedAt: 1
      })
      await store.save({
        jobId: 'job-2',
        sourcePath: source.path,
        sourceName: 'next.wav',
        sourceSizeBytes: source.sizeBytes,
        sourceMtimeMs: source.mtimeMs,
        title: 'Next',
        state: 'queued',
        cursor: 0,
        totalChunks: 0,
        chunkSec: IMPORT_CHUNK_SECONDS,
        pipeline: 'vad-v2',
        lines: [],
        createdAt: 2,
        updatedAt: 2
      })
      await manager.recover()
      await manager.resume('job-1')
      await manager.resume('job-2')
      await manager.acceptDecodedChunk('job-1', 0, 1, new Float32Array([0.1]))
      const finishing = manager.finishDecoding('job-1', 1)
      await vi.waitFor(() => expect(decode).toHaveBeenCalledTimes(2))

      await manager.failDecoder('job-1', 'late decoder failure')
      await manager.resume('job-1')
      secondDecode.resolve()
      await finishing

      expect(saveMeeting).not.toHaveBeenCalled()
      expect(manager.get('job-1')).toMatchObject({ state: 'queued', cursor: 1 })
    })

    it('ignores ASR that resolves after failure and queues the same job retry behind the old consumer', async () => {
      const pendingAsr = deferred<string>()
      const transcribe = vi.fn(() => pendingAsr.promise)
      const { manager, decode } = createManager({ transcribe })
      await manager.start(source)
      await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
      const finishing = manager.finishDecoding('job-1')
      await vi.waitFor(() => expect(transcribe).toHaveBeenCalledTimes(1))

      await manager.failDecoder('job-1', 'decoder timed out')
      await manager.resume('job-1')
      expect(decode).toHaveBeenCalledTimes(1)

      pendingAsr.resolve('stale speech')
      await finishing

      expect(manager.get('job-1')).toMatchObject({ state: 'decoding', cursor: 0, lines: [] })
      expect(transcribe).toHaveBeenCalledTimes(1)
      expect(decode).toHaveBeenCalledTimes(2)
    })

    it('ignores a language probe that resolves after failure instead of transcribing into the resumed job', async () => {
      const pendingProbe = deferred<string | null>()
      const probeLanguageName = vi.fn(() => pendingProbe.promise)
      const { manager, decode, transcribe } = createManager({ probeLanguageName })
      await manager.start(source)
      await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
      const finishing = manager.finishDecoding('job-1')
      await vi.waitFor(() => expect(probeLanguageName).toHaveBeenCalledTimes(1))

      await manager.failDecoder('job-1', 'decoder timed out')
      await manager.resume('job-1')
      pendingProbe.resolve('English')
      await finishing

      expect(manager.get('job-1')).toMatchObject({ state: 'decoding', cursor: 0, lines: [] })
      expect(transcribe).not.toHaveBeenCalled()
      expect(decode).toHaveBeenCalledTimes(2)
    })

    it('does not start another language probe after the old attempt is stopped during a rejected probe', async () => {
      const pendingProbe = deferred<string | null>()
      const probeLanguageName = vi
        .fn()
        .mockImplementationOnce(() => pendingProbe.promise)
        .mockResolvedValue('French')
      const { manager, decode, transcribe } = createManager({ probeLanguageName })
      await manager.start(source)
      await manager.acceptDecodedChunk('job-1', 0, 0, twoWindowPcm())
      const finishing = manager.finishDecoding('job-1')
      await vi.waitFor(() => expect(probeLanguageName).toHaveBeenCalledTimes(1))

      await manager.failDecoder('job-1', 'decoder timed out')
      await manager.resume('job-1')
      pendingProbe.reject(new Error('old probe failed'))
      await finishing

      expect(probeLanguageName).toHaveBeenCalledTimes(1)
      expect(transcribe).not.toHaveBeenCalled()
      expect(manager.get('job-1')).toMatchObject({ state: 'decoding', cursor: 0, lines: [] })
      expect(decode).toHaveBeenCalledTimes(2)
    })

    it('ignores a legacy slab completion after failure and starts the queued same-job retry only after unwind', async () => {
      const pendingAsr = deferred<string>()
      const transcribe = vi.fn(() => pendingAsr.promise)
      const { manager, store, decode } = createManager({ transcribe })
      await store.save({
        jobId: 'job-1',
        sourcePath: source.path,
        sourceName: source.name,
        sourceSizeBytes: source.sizeBytes,
        sourceMtimeMs: source.mtimeMs,
        title: 'Legacy',
        state: 'queued',
        cursor: 0,
        totalChunks: 1,
        chunkSec: IMPORT_CHUNK_SECONDS,
        lines: [],
        createdAt: 1,
        updatedAt: 1
      })
      await manager.recover()
      await manager.resume('job-1')
      const accepting = manager.acceptDecodedChunk('job-1', 0, 1, new Float32Array([0.1]))
      await vi.waitFor(() => expect(transcribe).toHaveBeenCalledTimes(1))

      await manager.failDecoder('job-1', 'decoder timed out')
      await manager.resume('job-1')
      expect(decode).toHaveBeenCalledTimes(1)

      pendingAsr.resolve('stale legacy speech')
      await accepting

      expect(manager.get('job-1')).toMatchObject({ state: 'decoding', cursor: 0, lines: [] })
      expect(decode).toHaveBeenCalledTimes(2)
    })

    it('disposes a no-speech attempt before admitting the next decode', async () => {
      let n = 0
      const events: string[] = []
      const { manager } = createManager({
        newId: () => `job-${++n}`,
        decode: vi.fn((job: ImportJob) => {
          events.push(`decode:${job.jobId}`)
        }),
        beginSpeakers: vi.fn((attempt: ImportSpeakerAttempt) => {
          events.push(`begin:${attempt.jobId}`)
          return true
        }),
        disposeSpeakers: vi.fn((attempt: ImportSpeakerAttempt) => events.push(`dispose:${attempt.jobId}`))
      })
      await manager.startMany([
        { ...source, name: 'first.m4a' },
        { ...source, name: 'second.wav' }
      ])

      await manager.finishDecoding('job-1')

      expect(manager.get('job-1')).toMatchObject({ state: 'failed', error: expect.stringMatching(/no speech/i) })
      expect(events).toEqual(['begin:job-1', 'decode:job-1', 'dispose:job-1', 'begin:job-2', 'decode:job-2'])
    })

    it('disposes a decoder-failed attempt before admitting the next decode', async () => {
      let n = 0
      const events: string[] = []
      const { manager } = createManager({
        newId: () => `job-${++n}`,
        beginSpeakers: vi.fn((attempt: ImportSpeakerAttempt) => {
          events.push(`begin:${attempt.jobId}`)
          return true
        }),
        disposeSpeakers: vi.fn((attempt: ImportSpeakerAttempt) => events.push(`dispose:${attempt.jobId}`)),
        decode: vi.fn(async (job: ImportJob) => {
          events.push(`decode:${job.jobId}`)
          if (job.jobId === 'job-1') throw new Error('decoder died')
        })
      })

      await manager.startMany([
        { ...source, name: 'first.m4a' },
        { ...source, name: 'second.wav' }
      ])

      expect(manager.get('job-1')).toMatchObject({ state: 'failed', error: 'decoder died' })
      expect(events).toEqual(['begin:job-1', 'decode:job-1', 'dispose:job-1', 'begin:job-2', 'decode:job-2'])
    })

    it('does not admit speakers or start decode after cancellation wins during admission persistence', async () => {
      const enteredDecodePersist = deferred<void>()
      const releaseDecodePersist = deferred<void>()
      class AdmissionStore extends MemoryStore {
        private saveHookHeld = false

        override async save(job: ImportJob): Promise<void> {
          if (job.state === 'decoding' && !this.saveHookHeld) {
            this.saveHookHeld = true
            enteredDecodePersist.resolve()
            await releaseDecodePersist.promise
          }
          await super.save(job)
        }
      }
      const store = new AdmissionStore()
      const beginSpeakers = vi.fn(() => true)
      const { manager, decode } = createManager({ store, beginSpeakers })
      const starting = manager.start(source)
      let cancelling: Promise<void> | undefined
      try {
        await enteredDecodePersist.promise
        // Cancellation changes ownership before its checkpoint write queues behind the held save.
        // Do not await that write until the test has released the admission persistence hold.
        cancelling = manager.cancel('job-1')
        expect(manager.get('job-1')?.state).toBe('cancelled')
        expect(beginSpeakers).not.toHaveBeenCalled()
        expect(decode).not.toHaveBeenCalled()
      } finally {
        releaseDecodePersist.resolve()
        await Promise.all([starting, cancelling])
      }

      expect(manager.get('job-1')?.state).toBe('cancelled')
      expect(beginSpeakers).not.toHaveBeenCalled()
      expect(decode).not.toHaveBeenCalled()
    })

    it('keeps resumed cursor suffixes anonymous instead of recycling fresh cluster labels', async () => {
      const transcribe = vi.fn().mockResolvedValueOnce('prefix').mockRejectedValue(new Error('ASR unavailable'))
      const beginSpeakers = vi.fn(() => true)
      const speakerFor = vi.fn().mockResolvedValue('Speaker1')
      const finalizeSpeakers = vi.fn(() => new Map<string, string>())
      const disposeSpeakers = vi.fn()
      const { manager } = createManager({
        transcribe,
        beginSpeakers,
        speakerFor,
        finalizeSpeakers,
        disposeSpeakers
      })
      const pcm = twoWindowPcm()
      await manager.start(source)
      await manager.acceptDecodedChunk('job-1', 0, 0, pcm)
      await manager.finishDecoding('job-1')
      expect(manager.get('job-1')).toMatchObject({
        state: 'failed',
        cursor: 1,
        lines: [{ name: 'Speaker1', text: 'prefix' }]
      })

      transcribe.mockReset().mockResolvedValue('suffix')
      await manager.resume('job-1')
      await manager.acceptDecodedChunk('job-1', 0, 0, pcm)
      await manager.finishDecoding('job-1')

      expect(manager.get('job-1')).toMatchObject({
        state: 'done',
        cursor: 2,
        lines: [
          { name: 'Speaker1', text: 'prefix' },
          { speaker: 'unknown', text: 'suffix' }
        ]
      })
      expect(manager.get('job-1')?.lines[1].name).toBeUndefined()
      expect(beginSpeakers).toHaveBeenCalledTimes(1)
      expect(speakerFor).toHaveBeenCalledTimes(1)
      expect(finalizeSpeakers).not.toHaveBeenCalled()
      expect(disposeSpeakers).toHaveBeenCalledTimes(1)
    })

    it('disposes once before a failing recap and never lets recap retain speaker ownership', async () => {
      let n = 0
      const events: string[] = []
      const disposeSpeakers = vi.fn((attempt: ImportSpeakerAttempt) => events.push(`dispose:${attempt.jobId}`))
      const { manager } = createManager({
        newId: () => `job-${++n}`,
        decode: vi.fn((job: ImportJob) => {
          events.push(`decode:${job.jobId}`)
        }),
        beginSpeakers: () => true,
        disposeSpeakers,
        generateRecap: vi.fn(async (job: ImportJob) => {
          events.push(`recap:${job.jobId}`)
          throw new Error('provider unavailable')
        })
      })
      await manager.startMany([
        { ...source, name: 'first.m4a' },
        { ...source, name: 'second.wav' }
      ])
      await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())

      await manager.finishDecoding('job-1')

      expect(manager.get('job-1')).toMatchObject({ state: 'done', recapError: 'provider unavailable' })
      expect(disposeSpeakers).toHaveBeenCalledTimes(1)
      expect(events.indexOf('dispose:job-1')).toBeLessThan(events.indexOf('decode:job-2'))
      expect(events.indexOf('decode:job-2')).toBeLessThan(events.indexOf('recap:job-1'))
    })
  })

  describe('fail-open polish pass (deps.polish, MQA-235)', () => {
    it('applies a polish pass that replaces text of the same length', async () => {
      const polish = vi.fn(async (lines: TranscriptLine[]) =>
        lines.map((line) => ({ ...line, text: line.text.toUpperCase() }))
      )
      const { manager } = createManager({ polish })
      await manager.start(source)
      await manager.acceptDecodedChunk('job-1', 0, 0, twoWindowPcm())

      await manager.finishDecoding('job-1')

      expect(manager.get('job-1')?.lines.map((line) => line.text)).toEqual(['RECOGNIZED SPEECH', 'RECOGNIZED SPEECH'])
    })

    it('keeps the raw lines when polish throws', async () => {
      const polish = vi.fn(async () => {
        throw new Error('polish crashed')
      })
      const { manager } = createManager({ polish })
      await manager.start(source)
      await manager.acceptDecodedChunk('job-1', 0, 0, twoWindowPcm())

      await manager.finishDecoding('job-1')

      expect(manager.get('job-1')?.lines.map((line) => line.text)).toEqual(['recognized speech', 'recognized speech'])
    })

    it('keeps the raw lines when polish returns the wrong number of lines', async () => {
      const polish = vi.fn(async () => [{ speaker: 'unknown' as const, text: 'only one line back', t: 0 }])
      const { manager } = createManager({ polish })
      await manager.start(source)
      await manager.acceptDecodedChunk('job-1', 0, 0, twoWindowPcm())

      await manager.finishDecoding('job-1')

      expect(manager.get('job-1')?.lines.map((line) => line.text)).toEqual(['recognized speech', 'recognized speech'])
    })
  })

  it('fires onIdle once the FIFO queue drains', async () => {
    const onIdle = vi.fn()
    const { manager } = createManager({ onIdle })
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
    expect(onIdle).not.toHaveBeenCalled()

    await manager.finishDecoding('job-1')

    expect(onIdle).toHaveBeenCalledTimes(1)
    expect(manager.get('job-1')?.state).toBe('done')
  })

  // MQA-235: VAD_MAX_SAMPLES (90 minutes @ 16kHz) is a compile-time const, far too large to synthesize
  // real PCM for in a unit test. Pinned structurally instead: the exact degrade shape (pipeline dropped,
  // buffered backlog drained through the legacy per-slab transcriber) must remain present in the source.
  it('the >90min overflow degrade flips pipeline to legacy and drains the buffered backlog through legacyTranscribeSlab (structural pin)', () => {
    const src = readFileSync(join(__dirname, 'import-jobs.ts'), 'utf8')
    expect(src).toMatch(/job\.pipeline\s*=\s*undefined/)
    expect(src).toMatch(/const backlog = this\.takePcm\(job\.jobId\)/)
    expect(src).toMatch(/legacyTranscribeSlab\(job, backlogSeq\+\+, slab, attempt\)/)
  })

  it('persists decoder progress and reserves 100% for the completed summary handoff', async () => {
    const { manager } = createManager()
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
    await manager.finishDecoding('job-1') // reaches 'done'; progressPct is set to 100 only after this,
    // and the durable checkpoint is removed at that point (a terminal job is represented by its meeting
    // file instead) — so the in-memory job is the only place left to read it from.

    expect(manager.get('job-1')?.progressPct).toBe(100)
  })

  it('saves, ingests, recaps, and completes only after the decoder has delivered every chunk', async () => {
    const updateRecap = vi.fn(async () => undefined)
    const generateRecap = vi.fn(async () => '## Overview\n\nImported summary')
    const { manager, saveMeeting, enqueueIngest } = createManager({ generateRecap, updateRecap })
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())

    await manager.finishDecoding('job-1')

    expect(saveMeeting).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Interview',
        recap: '',
        lines: [expect.objectContaining({ speaker: 'unknown' })]
      }),
      expect.any(Function)
    )
    // Ingest only after the recap has been saved, so Mantu Intelligence sees the completed note rather
    // than racing an empty-recap version of the same import.
    expect(enqueueIngest).toHaveBeenCalledTimes(1)
    expect(enqueueIngest).toHaveBeenCalledWith('saved-import.md', undefined, expect.any(Function))
    expect(generateRecap).toHaveBeenCalledWith(expect.objectContaining({ file: 'saved-import.md' }))
    expect(updateRecap).toHaveBeenCalledWith(
      'saved-import.md',
      '## Overview\n\nImported summary',
      'complete',
      expect.any(Function)
    )
    expect(manager.get('job-1')?.state).toBe('done')
  })

  it('holds at 99% while the automatic summary is running and reaches 100% only after it is saved', async () => {
    let resolveRecap!: (text: string) => void
    const generateRecap = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveRecap = resolve
        })
    )
    const { manager } = createManager({ generateRecap })
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())

    const finishing = manager.finishDecoding('job-1')
    for (let i = 0; i < 10 && !resolveRecap; i++) await new Promise((resolve) => setTimeout(resolve, 0))
    expect(manager.get('job-1')).toMatchObject({ state: 'recapping', progressPct: 99 })

    resolveRecap('## Overview\n\nImported summary')
    await finishing
    expect(manager.get('job-1')).toMatchObject({ state: 'done', progressPct: 100 })
  })

  it('marks a recap failure visibly while preserving the saved transcript as done', async () => {
    const { manager } = createManager({
      generateRecap: vi.fn(async () => {
        throw new Error('provider unavailable')
      })
    })
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
    await manager.finishDecoding('job-1')

    expect(manager.get('job-1')).toMatchObject({
      state: 'done',
      file: 'saved-import.md',
      recapError: 'provider unavailable'
    })
  })

  it('keeps a completed import visible when no summary provider is configured', async () => {
    const { manager } = createManager({ generateRecap: vi.fn(async () => undefined) })
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
    await manager.finishDecoding('job-1')

    expect(manager.get('job-1')).toMatchObject({
      state: 'done',
      file: 'saved-import.md',
      recapError: expect.stringMatching(/no ai provider/i)
    })
  })

  it('does not resurrect a cancelled job when transcription finishes late (vad-v2)', async () => {
    let resolveTranscribe!: (text: string) => void
    const transcribe = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveTranscribe = resolve
        })
    )
    const onIdle = vi.fn()
    const { manager } = createManager({ transcribe, onIdle })
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())

    const finishing = manager.finishDecoding('job-1')
    // Let consumeVadPcm segment the recording and reach the in-flight transcribe call for window 0.
    for (let i = 0; i < 10 && !resolveTranscribe; i++) await new Promise((resolve) => setTimeout(resolve, 0))
    await manager.cancel('job-1')
    expect(onIdle).not.toHaveBeenCalled()
    resolveTranscribe('late speech')
    await finishing

    expect(manager.get('job-1')).toMatchObject({ state: 'cancelled', cursor: 0, lines: [] })
    expect(onIdle).toHaveBeenCalledTimes(1)
  })

  it('does not mark a cancelled job done when recap finishes late', async () => {
    let resolveRecap!: (text: string) => void
    const generateRecap = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          resolveRecap = resolve
        })
    )
    const { manager, enqueueIngest } = createManager({ generateRecap })
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
    const finishing = manager.finishDecoding('job-1')
    for (let i = 0; i < 5 && !resolveRecap; i++) await new Promise((resolve) => setTimeout(resolve, 0))
    await manager.cancel('job-1')
    resolveRecap('late recap')
    await finishing

    expect(manager.get('job-1')?.state).toBe('cancelled')
    expect(enqueueIngest).not.toHaveBeenCalled()
  })

  // MQA-024 (docs/qa/BUG-LEDGER.md): cancel() deletes the checkpoint and the renderer hides cancelled
  // cards, so every bail-out after saveMeeting() has landed must also delete the meeting file — otherwise
  // the recording the user explicitly discarded stays in History (and syncs) with nothing left to
  // reconcile it. The recap phase is a multi-minute, cancel-inviting window, not a narrow race.
  describe('a cancelled import never leaves an orphaned meeting behind (MQA-024)', () => {
    it('deletes the saved meeting when cancelled while the summary is being generated', async () => {
      let resolveRecap!: (text: string) => void
      const generateRecap = vi.fn(
        () =>
          new Promise<string>((resolve) => {
            resolveRecap = resolve
          })
      )
      const deleteMeeting = vi.fn(async () => {})
      const { manager, enqueueIngest } = createManager({ generateRecap, deleteMeeting })
      await manager.start(source)
      await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
      const finishing = manager.finishDecoding('job-1')
      for (let i = 0; i < 5 && !resolveRecap; i++) await new Promise((resolve) => setTimeout(resolve, 0))

      await manager.cancel('job-1')
      resolveRecap('late recap')
      await finishing

      expect(deleteMeeting).toHaveBeenCalledWith('saved-import.md')
      expect(manager.get('job-1')?.state).toBe('cancelled')
      expect(manager.get('job-1')?.file).toBeUndefined()
      expect(enqueueIngest).not.toHaveBeenCalled()
    })

    it('deletes the saved meeting when cancelled while the summary is being written back', async () => {
      let resolveUpdate!: () => void
      const generateRecap = vi.fn(async () => '## Overview\n\nImported summary')
      const updateRecap = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolveUpdate = resolve
          })
      )
      const deleteMeeting = vi.fn(async () => {})
      const { manager, enqueueIngest } = createManager({ generateRecap, updateRecap, deleteMeeting })
      await manager.start(source)
      await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
      const finishing = manager.finishDecoding('job-1')
      for (let i = 0; i < 5 && !resolveUpdate; i++) await new Promise((resolve) => setTimeout(resolve, 0))

      await manager.cancel('job-1')
      resolveUpdate()
      await finishing

      expect(deleteMeeting).toHaveBeenCalledWith('saved-import.md')
      expect(enqueueIngest).not.toHaveBeenCalled()
    })

    it('deletes the saved meeting when cancelled while a failing summary is in flight', async () => {
      let rejectRecap!: (error: Error) => void
      const generateRecap = vi.fn(
        () =>
          new Promise<string>((_resolve, reject) => {
            rejectRecap = reject
          })
      )
      const deleteMeeting = vi.fn(async () => {})
      const { manager, enqueueIngest } = createManager({ generateRecap, deleteMeeting })
      await manager.start(source)
      await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
      const finishing = manager.finishDecoding('job-1')
      for (let i = 0; i < 5 && !rejectRecap; i++) await new Promise((resolve) => setTimeout(resolve, 0))

      await manager.cancel('job-1')
      // A recap failure routes past the generateRecap checkpoint into the pre-ingest one, which was the
      // last bail-out still returning without cleaning up.
      rejectRecap(new Error('provider unavailable'))
      await finishing

      expect(deleteMeeting).toHaveBeenCalledWith('saved-import.md')
      expect(enqueueIngest).not.toHaveBeenCalled()
    })
  })

  it('does not decode or duplicate a meeting after a crash during recap', async () => {
    const first = createManager()
    await first.store.save({
      jobId: 'job-1',
      sourcePath: source.path,
      sourceName: source.name,
      sourceSizeBytes: source.sizeBytes,
      sourceMtimeMs: source.mtimeMs,
      title: 'Interview',
      state: 'recapping',
      cursor: 1,
      totalChunks: 1,
      pipeline: 'vad-v2',
      lines: [{ speaker: 'unknown', text: 'saved transcript', t: source.mtimeMs }],
      file: 'already-saved.md',
      createdAt: 1,
      updatedAt: 1
    })
    const second = createManager()
    // Share the persisted checkpoint with the recovering manager.
    ;(second.store as MemoryStore).jobs.clear()
    ;(second.store as MemoryStore).jobs.set('job-1', (first.store as MemoryStore).jobs.get('job-1')!)

    await second.manager.recover()
    await second.manager.resume('job-1')

    expect(second.decode).not.toHaveBeenCalled()
    expect(second.manager.get('job-1')).toMatchObject({ state: 'done', file: 'already-saved.md' })
  })

  // MQA-025 (docs/qa/BUG-LEDGER.md): the same invariant recover() enforces has to hold for the Resume
  // button. saveMeeting() never overwrites — it picks a fresh non-colliding name — so replaying the
  // decoder for a failure that already wrote its file yields a second meeting file, a second index.md row
  // and a second brain ingest of one conversation.
  it('resumes a failure that already saved its meeting without decoding or saving it twice (MQA-025)', async () => {
    const first = createManager()
    // A tail failure inside finishDecoding — the checkpoint write losing to an AV/OneDrive file lock —
    // after the meeting file had already landed. This is exactly the card that offers Resume.
    await first.store.save({
      jobId: 'job-1',
      sourcePath: source.path,
      sourceName: source.name,
      sourceSizeBytes: source.sizeBytes,
      sourceMtimeMs: source.mtimeMs,
      title: 'Interview',
      state: 'failed',
      cursor: 1,
      totalChunks: 1,
      chunkSec: IMPORT_CHUNK_SECONDS,
      pipeline: 'vad-v2',
      error: 'EPERM: operation not permitted',
      lines: [{ speaker: 'unknown', text: 'saved transcript', t: source.mtimeMs }],
      file: 'already-saved.md',
      createdAt: 1,
      updatedAt: 1
    })
    const second = createManager()
    ;(second.store as MemoryStore).jobs.clear()
    ;(second.store as MemoryStore).jobs.set('job-1', (first.store as MemoryStore).jobs.get('job-1')!)
    await second.manager.recover()

    const resumed = await second.manager.resume('job-1')

    expect(second.decode).not.toHaveBeenCalled()
    expect(second.saveMeeting).not.toHaveBeenCalled()
    expect(second.enqueueIngest).not.toHaveBeenCalled()
    expect(resumed).toMatchObject({
      state: 'done',
      file: 'already-saved.md',
      recapError: expect.stringMatching(/interrupted/i)
    })
    expect(resumed.error).toBeUndefined()
    expect((second.store as MemoryStore).jobs.has('job-1')).toBe(false)
  })

  // MQA-104 (docs/qa/BUG-LEDGER.md): enqueueIngest does real index.json I/O, a genuine yield point, so a
  // cancel racing it must not fall through to the 'done' finalization — that would resurrect the
  // cancelled job and strand its meeting file. There must be a cancel gate AFTER enqueueIngest, not only
  // before it.
  it('a cancel racing the ingest-queue write deletes the meeting and never marks the job done (MQA-104)', async () => {
    let resolveEnqueue!: () => void
    const enqueueIngest = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveEnqueue = resolve
        })
    )
    const generateRecap = vi.fn(async () => '## Overview\n\nImported summary')
    const deleteMeeting = vi.fn(async () => {})
    const recordMeetingSummarized = vi.fn()
    const { manager } = createManager({ enqueueIngest, generateRecap, deleteMeeting, recordMeetingSummarized })
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
    const finishing = manager.finishDecoding('job-1')
    for (let i = 0; i < 10 && !resolveEnqueue; i++) await new Promise((resolve) => setTimeout(resolve, 0))

    await manager.cancel('job-1') // cancel WHILE the enqueue write is in flight
    resolveEnqueue()
    await finishing

    expect(deleteMeeting).toHaveBeenCalledWith('saved-import.md')
    expect(manager.get('job-1')?.state).not.toBe('done')
    expect(recordMeetingSummarized).not.toHaveBeenCalled() // a cancelled import never credits time saved
  })

  // MQA-105 (docs/qa/BUG-LEDGER.md): the save ordering now persists state 'saving' only together with a
  // durable file, so a crash in that window recovers as a completed transcript instead of replaying the
  // decoder into a duplicate meeting.
  it('recover treats a crash in the saving window (state saving, file present) as a completed transcript (MQA-105)', async () => {
    const first = createManager()
    await first.store.save({
      jobId: 'job-1',
      sourcePath: source.path,
      sourceName: source.name,
      sourceSizeBytes: source.sizeBytes,
      sourceMtimeMs: source.mtimeMs,
      title: 'Interview',
      state: 'saving',
      cursor: 1,
      totalChunks: 1,
      chunkSec: IMPORT_CHUNK_SECONDS,
      pipeline: 'vad-v2',
      lines: [{ speaker: 'unknown', text: 'saved transcript', t: source.mtimeMs }],
      file: 'already-saved.md',
      createdAt: 1,
      updatedAt: 1
    })
    const second = createManager()
    ;(second.store as MemoryStore).jobs.clear()
    ;(second.store as MemoryStore).jobs.set('job-1', (first.store as MemoryStore).jobs.get('job-1')!)

    await second.manager.recover()
    await second.manager.resume('job-1')

    expect(second.decode).not.toHaveBeenCalled()
    expect(second.saveMeeting).not.toHaveBeenCalled()
    expect(second.manager.get('job-1')).toMatchObject({ state: 'done', file: 'already-saved.md' })
  })

  it('credits the durable time-saved counter exactly once when an import completes cleanly', async () => {
    const recordMeetingSummarized = vi.fn()
    const generateRecap = vi.fn(async () => '## Overview\n\nImported summary')
    const { manager } = createManager({ recordMeetingSummarized, generateRecap })
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
    await manager.finishDecoding('job-1')

    expect(recordMeetingSummarized).toHaveBeenCalledTimes(1)
    expect(manager.get('job-1')?.state).toBe('done')
  })

  it('is not stored as done before that counter is saved, and a cancel meanwhile keeps the counted meeting', async () => {
    let counterSaved = (): void => undefined
    const recordMeetingSummarized = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          counterSaved = resolve
        })
    )
    const deleteMeeting = vi.fn(async () => {})
    const generateRecap = vi.fn(async () => '## Overview\n\nImported summary')
    const { manager, store } = createManager({ recordMeetingSummarized, generateRecap, deleteMeeting })
    const stored = (store as MemoryStore).jobs
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
    const finishing = manager.finishDecoding('job-1')
    await vi.waitFor(() => expect(recordMeetingSummarized).toHaveBeenCalledOnce())
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(stored.get('job-1')?.state).toBeDefined()
    expect(stored.get('job-1')?.state).not.toBe('done')

    await manager.cancel('job-1')
    counterSaved()
    await finishing
    expect(deleteMeeting).not.toHaveBeenCalled()
    expect(manager.get('job-1')?.state).toBe('done')
    expect(stored.has('job-1')).toBe(false)
  })

  it('does not credit a meeting as summarized when recap generation fails', async () => {
    const recordMeetingSummarized = vi.fn()
    const { manager } = createManager({
      recordMeetingSummarized,
      generateRecap: vi.fn(async () => {
        throw new Error('provider unavailable')
      })
    })
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
    await manager.finishDecoding('job-1')

    expect(manager.get('job-1')).toMatchObject({ state: 'done', recapError: 'provider unavailable' })
    expect(recordMeetingSummarized).not.toHaveBeenCalled()
  })

  it('does not credit a meeting as summarized when no recap provider is configured', async () => {
    const recordMeetingSummarized = vi.fn()
    const { manager } = createManager({
      recordMeetingSummarized,
      generateRecap: vi.fn(async () => undefined)
    })
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
    await manager.finishDecoding('job-1')

    expect(manager.get('job-1')).toMatchObject({ state: 'done', recapError: expect.stringMatching(/no ai provider/i) })
    expect(recordMeetingSummarized).not.toHaveBeenCalled()
  })

  it('still replays the decoder when a failed import never got as far as saving its meeting (MQA-025, vad-v2)', async () => {
    const transcribe = vi.fn().mockRejectedValue(new Error('ASR unavailable'))
    const { manager, decode } = createManager({ transcribe })
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
    await manager.finishDecoding('job-1')
    expect(manager.get('job-1')?.state).toBe('failed')

    await manager.resume('job-1')

    expect(decode).toHaveBeenCalledTimes(2)
    expect(manager.get('job-1')?.state).toBe('decoding')
  })

  // Legacy branch: a checkpoint from before this field existed, or from a build predating MQA-235 — the
  // chunkSec mismatch/absence check only applies without a `pipeline` marker (see recover()).
  it('restarts a queued job from scratch on recover() when its checkpoint predates the current chunk size', async () => {
    const first = createManager()
    await first.store.save({
      jobId: 'job-1',
      sourcePath: source.path,
      sourceName: source.name,
      sourceSizeBytes: source.sizeBytes,
      sourceMtimeMs: source.mtimeMs,
      title: 'Interview',
      state: 'decoding',
      cursor: 3,
      totalChunks: 7,
      progressPct: 42,
      chunkSec: IMPORT_CHUNK_SECONDS + 1,
      lines: [{ speaker: 'unknown', text: 'stale window', t: source.mtimeMs }],
      createdAt: 1,
      updatedAt: 1
    })
    const second = createManager()
    ;(second.store as MemoryStore).jobs.clear()
    ;(second.store as MemoryStore).jobs.set('job-1', (first.store as MemoryStore).jobs.get('job-1')!)

    await second.manager.recover()
    await second.manager.resume('job-1')

    // A mismatched chunkSec means `cursor` no longer lines up with the current decoder's chunk
    // boundaries — resuming from it would splice differently-sized windows into one transcript, so
    // recover() restarts the job from scratch (re-transcribing is correct; resuming is not) rather than
    // replaying stale progress.
    expect(second.decode).toHaveBeenCalledTimes(1)
    expect(second.manager.get('job-1')).toMatchObject({
      state: 'decoding',
      cursor: 0,
      totalChunks: 0,
      lines: [],
      chunkSec: IMPORT_CHUNK_SECONDS
    })
    expect(second.manager.get('job-1')?.progressPct).toBeUndefined()
  })

  it('restarts a queued job on recover() when its checkpoint predates the chunkSec field entirely', async () => {
    const first = createManager()
    await first.store.save({
      jobId: 'job-1',
      sourcePath: source.path,
      sourceName: source.name,
      sourceSizeBytes: source.sizeBytes,
      sourceMtimeMs: source.mtimeMs,
      title: 'Interview',
      state: 'decoding',
      cursor: 3,
      totalChunks: 7,
      lines: [{ speaker: 'unknown', text: 'stale window', t: source.mtimeMs }],
      createdAt: 1,
      updatedAt: 1
      // chunkSec omitted entirely — an older build's checkpoint, from before this field existed.
    })
    const second = createManager()
    ;(second.store as MemoryStore).jobs.clear()
    ;(second.store as MemoryStore).jobs.set('job-1', (first.store as MemoryStore).jobs.get('job-1')!)

    await second.manager.recover()
    await second.manager.resume('job-1')

    expect(second.manager.get('job-1')).toMatchObject({
      cursor: 0,
      totalChunks: 0,
      lines: [],
      chunkSec: IMPORT_CHUNK_SECONDS
    })
  })

  it('resumes a queued legacy job on recover() when its checkpoint already matches the current chunk size', async () => {
    const first = createManager()
    await first.store.save({
      jobId: 'job-1',
      sourcePath: source.path,
      sourceName: source.name,
      sourceSizeBytes: source.sizeBytes,
      sourceMtimeMs: source.mtimeMs,
      title: 'Interview',
      state: 'decoding',
      cursor: 3,
      totalChunks: 7,
      progressPct: 42,
      chunkSec: IMPORT_CHUNK_SECONDS,
      lines: [{ speaker: 'unknown', text: 'kept window', t: source.mtimeMs }],
      createdAt: 1,
      updatedAt: 1,
      // no `pipeline` field — the bounded path; its chunks end at pauses, so the cursor still lines up.
      slabCut: 'pause'
    })
    const second = createManager()
    ;(second.store as MemoryStore).jobs.clear()
    ;(second.store as MemoryStore).jobs.set('job-1', (first.store as MemoryStore).jobs.get('job-1')!)

    await second.manager.recover()
    await second.manager.resume('job-1')

    expect(second.decode).toHaveBeenCalledTimes(1)
    expect(second.manager.get('job-1')).toMatchObject({
      state: 'decoding',
      cursor: 3,
      totalChunks: 7,
      progressPct: 42,
      chunkSec: IMPORT_CHUNK_SECONDS,
      lines: [{ speaker: 'unknown', text: 'kept window', t: source.mtimeMs }]
    })
  })

  // MQA-235: window boundaries are recomputed deterministically on every resume, so a vad-v2 checkpoint's
  // cursor/lines stay valid no matter what chunkSec says — unlike the legacy branch above, recover() must
  // never reset a vad-v2 job on chunkSec grounds.
  it("recover() never resets a vad-v2 checkpoint on chunkSec grounds — resume re-segments from scratch, it doesn't index by chunkSec", async () => {
    const first = createManager()
    await first.store.save({
      jobId: 'job-1',
      sourcePath: source.path,
      sourceName: source.name,
      sourceSizeBytes: source.sizeBytes,
      sourceMtimeMs: source.mtimeMs,
      title: 'Interview',
      state: 'transcribing',
      cursor: 1,
      totalChunks: 2,
      chunkSec: IMPORT_CHUNK_SECONDS + 1, // deliberately mismatched — must not matter for vad-v2
      pipeline: 'vad-v2',
      lines: [{ speaker: 'unknown', text: 'kept window', t: source.mtimeMs }],
      createdAt: 1,
      updatedAt: 1
    })
    const second = createManager()
    ;(second.store as MemoryStore).jobs.clear()
    ;(second.store as MemoryStore).jobs.set('job-1', (first.store as MemoryStore).jobs.get('job-1')!)

    await second.manager.recover()
    await second.manager.resume('job-1')

    expect(second.decode).toHaveBeenCalledTimes(1)
    // cursor/lines/chunkSec all survive untouched — only `totalChunks` is reset. It was carrying phase
    // 2's WINDOW count (2) from before the crash; a resumed phase 1 re-decode always reports totalChunks
    // 0 per slab (see pump()'s comment), so a stale non-zero value here would trip acceptDecodedChunk's
    // "decoder changed the recording chunk count" guard on the very first re-fed slab.
    expect(second.manager.get('job-1')).toMatchObject({
      state: 'decoding',
      cursor: 1,
      totalChunks: 0,
      chunkSec: IMPORT_CHUNK_SECONDS + 1,
      pipeline: 'vad-v2',
      lines: [{ speaker: 'unknown', text: 'kept window', t: source.mtimeMs }]
    })
  })

  it('dismisses a failed job from both the manager and the persistent store', async () => {
    const transcribe = vi.fn().mockRejectedValue(new Error('ASR unavailable'))
    const { manager, store } = createManager({ transcribe })
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
    await manager.finishDecoding('job-1')
    expect(manager.get('job-1')?.state).toBe('failed')

    await manager.remove('job-1')

    expect(manager.get('job-1')).toBeUndefined()
    expect(store.jobs.has('job-1')).toBe(false)
  })

  it('refuses to remove a job that is still decoding or queued', async () => {
    const { manager } = createManager()
    await manager.start(source)
    expect(manager.get('job-1')?.state).toBe('decoding')

    await expect(manager.remove('job-1')).rejects.toThrow(
      'Only a finished, failed, or cancelled import can be dismissed.'
    )
    expect(manager.get('job-1')).toBeDefined()
  })

  it('omits a removed job from list()', async () => {
    const transcribe = vi.fn().mockRejectedValue(new Error('ASR unavailable'))
    const { manager } = createManager({ transcribe })
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
    await manager.finishDecoding('job-1')

    await manager.remove('job-1')

    expect(manager.list()).toEqual([])
  })

  it('N sources produce N durable jobs and only one occupies decoded-audio admission', async () => {
    let n = 0
    const { manager, decode } = createManager({
      newId: () => `job-${++n}`,
      concurrency: 2
    })
    const jobs = await manager.startMany([
      { ...source, name: 'standup.m4a' },
      { ...source, name: 'review.wav' },
      { ...source, name: 'wrap.mp3' }
    ])
    expect(jobs.map((j) => j.title)).toEqual(['Standup', 'Review', 'Wrap'])
    expect(decode).toHaveBeenCalledTimes(1)
    expect(manager.get('job-1')?.state).toBe('decoding')
    expect(manager.get('job-2')?.state).toBe('queued')
    expect(manager.get('job-3')?.state).toBe('queued')
  })

  it('keeps the next decode queued while ASR retains A PCM, then admits it before A recap finishes', async () => {
    let n = 0
    let releaseTranscribe!: (value: string) => void
    let releaseRecap!: (value: string) => void
    const transcribe = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          releaseTranscribe = resolve
        })
    )
    const generateRecap = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          releaseRecap = resolve
        })
    )
    const { manager, decode } = createManager({
      newId: () => `job-${++n}`,
      transcribe,
      generateRecap
    })
    await manager.startMany([
      { ...source, name: 'first.m4a' },
      { ...source, name: 'second.wav' }
    ])
    expect(decode).toHaveBeenCalledTimes(1)
    expect(manager.get('job-1')?.state).toBe('decoding')
    expect(manager.get('job-2')?.state).toBe('queued')

    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
    // Mirrors index.ts: the decoder process closes first and reports its slot released. Admission must
    // still stay closed because the manager owns the decoded recording until ASR finishes consuming it.
    await manager.releaseDecodeSlot('job-1')
    expect(manager.get('job-2')?.state).toBe('queued')
    const finishing = manager.finishDecoding('job-1')
    await vi.waitFor(() => expect(transcribe).toHaveBeenCalled())
    expect(manager.get('job-2')?.state).toBe('queued')
    expect(decode).toHaveBeenCalledTimes(1)

    releaseTranscribe('recognized speech')
    await vi.waitFor(() => expect(generateRecap).toHaveBeenCalled())
    expect(decode).toHaveBeenCalledTimes(2)
    expect(manager.get('job-2')?.state).toBe('decoding')
    expect(manager.get('job-1')?.state).toBe('recapping')

    releaseRecap('## Title: Standup\n## Decisions: None.')
    await finishing
    expect(manager.get('job-1')?.state).toBe('done')
    expect(manager.get('job-2')?.state).toBe('decoding')
  })

  it('keeps the next decode queued through an ASR retry and admits it after the retained PCM consumer fails', async () => {
    let n = 0
    const rejectAttempts: Array<(error: Error) => void> = []
    const transcribe = vi.fn(
      () =>
        new Promise<string>((_resolve, reject) => {
          rejectAttempts.push(reject)
        })
    )
    const { manager, decode } = createManager({
      newId: () => `job-${++n}`,
      transcribe
    })
    await manager.startMany([
      { ...source, name: 'first.m4a' },
      { ...source, name: 'second.wav' }
    ])
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())

    const finishing = manager.finishDecoding('job-1')
    await vi.waitFor(() => expect(rejectAttempts).toHaveLength(1))
    expect(manager.get('job-2')?.state).toBe('queued')

    rejectAttempts[0](new Error('ASR first attempt failed'))
    await vi.waitFor(() => expect(rejectAttempts).toHaveLength(2))
    expect(manager.get('job-2')?.state).toBe('queued')

    rejectAttempts[1](new Error('ASR unavailable'))
    await finishing
    expect(manager.get('job-1')).toMatchObject({ state: 'failed', error: 'ASR unavailable' })
    expect(manager.get('job-2')?.state).toBe('decoding')
    expect(decode).toHaveBeenCalledTimes(2)
  })

  it('does not admit the next decode until a cancelled job stops consuming its retained PCM', async () => {
    let n = 0
    let releaseTranscribe!: (value: string) => void
    const onIdle = vi.fn()
    const transcribe = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          releaseTranscribe = resolve
        })
    )
    const { manager, decode } = createManager({
      newId: () => `job-${++n}`,
      transcribe,
      onIdle
    })
    await manager.startMany([
      { ...source, name: 'first.m4a' },
      { ...source, name: 'second.wav' }
    ])
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())

    const finishing = manager.finishDecoding('job-1')
    await vi.waitFor(() => expect(transcribe).toHaveBeenCalled())
    await manager.cancel('job-1')
    expect(manager.get('job-1')?.state).toBe('cancelled')
    expect(manager.get('job-2')?.state).toBe('queued')
    expect(decode).toHaveBeenCalledTimes(1)
    expect(onIdle).not.toHaveBeenCalled()

    releaseTranscribe('late speech')
    await finishing
    expect(manager.get('job-2')?.state).toBe('decoding')
    expect(decode).toHaveBeenCalledTimes(2)
  })

  it('keeps admission closed when a decoder timeout fails a job whose PCM consumer is still returning', async () => {
    let n = 0
    let releaseTranscribe!: (value: string) => void
    const transcribe = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          releaseTranscribe = resolve
        })
    )
    const { manager } = createManager({
      newId: () => `job-${++n}`,
      transcribe
    })
    await manager.startMany([
      { ...source, name: 'first.m4a' },
      { ...source, name: 'second.wav' }
    ])
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())

    const finishing = manager.finishDecoding('job-1')
    await vi.waitFor(() => expect(transcribe).toHaveBeenCalled())
    await manager.failDecoder('job-1', 'Decoder completion timed out')
    expect(manager.get('job-1')).toMatchObject({ state: 'failed', cursor: 0, lines: [] })
    expect(manager.get('job-2')?.state).toBe('queued')

    releaseTranscribe('late speech')
    await finishing
    expect(manager.get('job-1')).toMatchObject({ state: 'failed', cursor: 0, lines: [] })
    expect(manager.get('job-2')?.state).toBe('decoding')
  })

  it('keeps the next decode queued while the legacy consumer used by overflow recovery retains PCM', async () => {
    let releaseTranscribe!: (value: string) => void
    const transcribe = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          releaseTranscribe = resolve
        })
    )
    const { manager, store } = createManager({ transcribe })
    await store.save({
      jobId: 'job-1',
      sourcePath: source.path,
      sourceName: 'legacy.wav',
      sourceSizeBytes: source.sizeBytes,
      sourceMtimeMs: source.mtimeMs,
      title: 'Legacy',
      state: 'queued',
      cursor: 0,
      totalChunks: 1,
      chunkSec: IMPORT_CHUNK_SECONDS,
      lines: [],
      createdAt: 1,
      updatedAt: 1
    })
    await store.save({
      jobId: 'job-2',
      sourcePath: source.path,
      sourceName: 'next.wav',
      sourceSizeBytes: source.sizeBytes,
      sourceMtimeMs: source.mtimeMs,
      title: 'Next',
      state: 'queued',
      cursor: 0,
      totalChunks: 0,
      chunkSec: IMPORT_CHUNK_SECONDS,
      pipeline: 'vad-v2',
      lines: [],
      createdAt: 2,
      updatedAt: 2
    })
    await manager.recover()
    await manager.resume('job-1')
    await manager.resume('job-2')

    const accepting = manager.acceptDecodedChunk('job-1', 0, 1, new Float32Array([1]))
    await vi.waitFor(() => expect(transcribe).toHaveBeenCalled())
    await manager.cancel('job-1')
    expect(manager.get('job-1')?.state).toBe('cancelled')
    expect(manager.get('job-2')?.state).toBe('queued')

    releaseTranscribe('late speech')
    await accepting
    expect(manager.get('job-1')?.state).toBe('cancelled')
    expect(manager.get('job-2')?.state).toBe('decoding')
  })

  it('resume still re-queues a failed job after a multi-file start', async () => {
    let n = 0
    let failedOnce = false
    const decode = vi.fn(async (job: ImportJob) => {
      if (job.jobId === 'job-1' && !failedOnce) {
        failedOnce = true
        throw new Error('decoder died')
      }
    })
    const { manager } = createManager({
      decode,
      newId: () => `job-${++n}`
    })
    await manager.startMany([
      { ...source, name: 'first.m4a' },
      { ...source, name: 'second.wav' }
    ])
    expect(manager.get('job-1')?.state).toBe('failed')
    expect(manager.get('job-2')?.state).toBe('decoding')
    expect(decode).toHaveBeenCalledTimes(2)

    const resumed = await manager.resume('job-1')
    expect(resumed.state).toBe('queued')
    expect(manager.get('job-2')?.state).toBe('decoding')
    expect(decode).toHaveBeenCalledTimes(2)
    await manager.releaseDecodeSlot('job-2')
    expect(manager.get('job-1')?.state).toBe('decoding')
    expect(decode).toHaveBeenCalledTimes(3)
  })

  it('decoderSlotIsStale is true for every non-decode state so recap cannot hold the next file', () => {
    expect(decoderSlotIsStale('decoding')).toBe(false)
    expect(decoderSlotIsStale('transcribing')).toBe(true)
    expect(decoderSlotIsStale('saving')).toBe(true)
    expect(decoderSlotIsStale('recapping')).toBe(true)
    expect(decoderSlotIsStale('done')).toBe(true)
    expect(decoderSlotIsStale('failed')).toBe(true)
    expect(decoderSlotIsStale('cancelled')).toBe(true)
    expect(decoderSlotIsStale('queued')).toBe(true)
    expect(decoderSlotIsStale(undefined)).toBe(true)
  })

  it('starts job 2 the instant job 1 decode fails', async () => {
    let n = 0
    const decode = vi.fn(async (job: ImportJob) => {
      if (job.jobId === 'job-1') throw new Error('decoder died')
    })
    const { manager } = createManager({
      decode,
      newId: () => `job-${++n}`
    })
    await manager.startMany([
      { ...source, name: 'first.m4a' },
      { ...source, name: 'second.wav' }
    ])
    expect(manager.get('job-1')?.state).toBe('failed')
    expect(manager.get('job-2')?.state).toBe('decoding')
    expect(decode).toHaveBeenCalledTimes(2)
  })

  it('starts job 2 after job 1 is cancelled mid-decode', async () => {
    let n = 0
    const { manager, decode } = createManager({
      newId: () => `job-${++n}`
    })
    await manager.startMany([
      { ...source, name: 'first.m4a' },
      { ...source, name: 'second.wav' }
    ])
    expect(decode).toHaveBeenCalledTimes(1)
    await manager.cancel('job-1')
    expect(manager.get('job-1')?.state).toBe('cancelled')
    expect(manager.get('job-2')?.state).toBe('decoding')
    expect(decode).toHaveBeenCalledTimes(2)
  })
})

describe('import decoder wait and signed-out recovery (MF-24, MF-65, MF-66)', () => {
  function trackUnhandled(): { seen: unknown[]; stop: () => void } {
    const seen: unknown[] = []
    const onUnhandled = (error: unknown): void => {
      seen.push(error)
    }
    process.on('unhandledRejection', onUnhandled)
    return {
      seen,
      stop: () => {
        process.off('unhandledRejection', onUnhandled)
      }
    }
  }

  it('an older decoder timer does not null a newer waiter, and one waiter rejects at 15s', async () => {
    vi.useFakeTimers()
    try {
      const slot: { current: DecoderReadyWait | null } = { current: null }
      const first = armDecoderReadyWait(slot)
      const firstEntry = slot.current
      await vi.advanceTimersByTimeAsync(10_000)
      const second = armDecoderReadyWait(slot)
      const secondEntry = slot.current
      expect(secondEntry).not.toBe(firstEntry)
      const firstRejected = expect(first).rejects.toThrow('Import decoder did not start.')
      await vi.advanceTimersByTimeAsync(5_000)
      await firstRejected
      expect(slot.current).toBe(secondEntry)
      const secondRejected = expect(second).rejects.toThrow('Import decoder did not start.')
      await vi.advanceTimersByTimeAsync(10_000)
      await secondRejected
      expect(slot.current).toBeNull()

      const only: { current: DecoderReadyWait | null } = { current: null }
      const single = armDecoderReadyWait(only)
      let settled = false
      void single.then(
        () => {
          settled = true
        },
        () => {
          settled = true
        }
      )
      await vi.advanceTimersByTimeAsync(14_999)
      expect(settled).toBe(false)
      expect(only.current).not.toBeNull()
      const singleRejected = expect(single).rejects.toThrow('Import decoder did not start.')
      await vi.advanceTimersByTimeAsync(1)
      await singleRejected
      expect(only.current).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a ready newer waiter stays put when an older timer fires', async () => {
    vi.useFakeTimers()
    try {
      const slot: { current: DecoderReadyWait | null } = { current: null }
      const first = armDecoderReadyWait(slot)
      await vi.advanceTimersByTimeAsync(1_000)
      const second = armDecoderReadyWait(slot)
      const newer = slot.current
      expect(newer).not.toBeNull()
      clearTimeout(newer!.timer)
      slot.current = newer
      newer!.resolve()
      const firstRejected = expect(first).rejects.toThrow('Import decoder did not start.')
      await vi.advanceTimersByTimeAsync(14_000)
      await firstRejected
      expect(slot.current).toBe(newer)
      await expect(second).resolves.toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a rejecting failDecoder is logged and produces no unhandled rejection', async () => {
    const warn = vi.fn()
    const unhandled = trackUnhandled()
    try {
      catchFailDecoder(Promise.reject(new Error('decoder store failed')), warn)
      catchFailDecoder(Promise.resolve(), warn)
      catchFailDecoder(undefined, warn)
      await new Promise((resolve) => setImmediate(resolve))
      await new Promise((resolve) => setImmediate(resolve))
      expect(unhandled.seen).toEqual([])
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn).toHaveBeenCalledWith('[import] failDecoder failed:', expect.any(Error))
      const logged = JSON.stringify(warn.mock.calls[0])
      expect(logged).not.toContain('/')
      expect(logged).not.toContain('interview')
    } finally {
      unhandled.stop()
    }
  })

  it('keeps one signed-out retry, then a later sign-in recovers once', async () => {
    vi.useFakeTimers()
    const unhandled = trackUnhandled()
    try {
      const timers: Array<ReturnType<typeof setTimeout>> = []
      const pending: { current: ReturnType<typeof setTimeout> | null } = { current: null }
      const recovered: string[] = []
      const warn = vi.fn()
      let signedIn = false
      const run = (): Promise<unknown> | undefined =>
        scheduleImportRecovery({
          signedIn: () => signedIn,
          recover: () => {
            recovered.push('recover')
            return Promise.resolve(['job'])
          },
          timers,
          pending,
          warn,
          delayMs: 1_000
        })
      run()
      run()
      expect(timers).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(recovered).toEqual([])
      expect(timers).toHaveLength(1)
      signedIn = true
      await vi.advanceTimersByTimeAsync(1_000)
      expect(recovered).toEqual(['recover'])
      expect(timers).toHaveLength(0)
      expect(warn).not.toHaveBeenCalled()
      recovered.length = 0
      await expect(run()).resolves.toEqual(['job'])
      expect(recovered).toEqual(['recover'])
      const rejected = scheduleImportRecovery({
        signedIn: () => true,
        recover: () => Promise.reject(new Error('storage unavailable')),
        timers,
        pending,
        warn,
        delayMs: 1_000
      })
      await expect(rejected).resolves.toBeUndefined()
      expect(warn).toHaveBeenCalledWith('[import-jobs] recovery failed:', expect.any(Error))
      expect(unhandled.seen).toEqual([])
      expect(timers).toHaveLength(0)
    } finally {
      unhandled.stop()
      vi.useRealTimers()
    }
  })

  it('tells the open window once the saved imports are found, so an open History lists them', () => {
    const index = readModuleSource(__dirname, './index').text
    expect(index).toMatch(/importJobs\?\.recover\(\) \?\? Promise\.resolve\(\)\)\.then\(notifySettingsChanged\)/)
  })

  it('index wires the tracked retry, the identity-checked waiter, and a caught failDecoder', () => {
    const index = readModuleSource(__dirname, './index').text
    expect(index).toContain('scheduleImportRecovery(')
    expect(index).toContain('armDecoderReadyWait(decoderReadySlot)')
    const closedAt = index.indexOf("active.on('closed'")
    const goneAt = index.indexOf("active.webContents.on('render-process-gone'")
    expect(closedAt).toBeGreaterThan(-1)
    expect(goneAt).toBeGreaterThan(closedAt)
    expect(index.slice(closedAt, goneAt)).toContain('catchFailDecoder(')
    expect(index.slice(goneAt, goneAt + 800)).toContain('catchFailDecoder(')
    const jobs = readModuleSource(__dirname, './import-job-scheduling').text
    expect(jobs).toContain("warn('[import] failDecoder failed:', error)")
    expect(jobs).toContain('if (slot.current === entry) slot.current = null')
  })
})

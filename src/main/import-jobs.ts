import { freemem, totalmem } from 'node:os'
import { hasVadV2MemoryHeadroom } from '@shared/asr-hardware-preference'
import { vadWindowsFromPcm } from '@shared/vad'
import { IMPORT_CHUNK_SECONDS, type SaveMeeting, type TranscriptLine } from '@shared/ipc'
import { estimateNoteTakingMinutes, wordsFromTexts } from '@shared/time-saved-events'
import { meetingDurationMinutes } from '@shared/meeting-duration'

/**
 * Main-process import queue. It deliberately persists text checkpoints, not decoded PCM: raw audio is
 * never left on disk and a restart simply asks the isolated decoder to replay the source from `cursor`.
 */
export type ImportJobState =
  | 'queued'
  | 'decoding'
  | 'transcribing'
  | 'saving'
  | 'recapping'
  | 'done'
  | 'failed'
  | 'cancelled'

export interface ImportJobSource {
  path: string
  name: string
  sizeBytes: number
  mtimeMs: number
}

export interface ImportJob {
  jobId: string
  sourcePath: string
  sourceName: string
  sourceSizeBytes: number
  sourceMtimeMs: number
  title: string
  state: ImportJobState
  /** Number of fully transcribed chunks. The decoder skips these after a restart. */
  cursor: number
  /** 0 while a streaming decoder is still discovering the recording length. */
  totalChunks: number
  /** Decoder-reported transcription progress. Kept separate from totalChunks because FFmpeg may learn the
   * exact duration only after it has started streaming PCM. This value is monotonic and capped at 99 until
   * the import reaches its terminal done state. */
  progressPct?: number
  lines: TranscriptLine[]
  file?: string
  error?: string
  recapError?: string
  /** Persona (settings.mode) captured at import start. The recap step runs later, queue-ordered — without
   * this pin a persona switch mid-queue would shape an unrelated import's summary. Absent on jobs
   * checkpointed by older builds; consumers fall back to the live mode. */
  mode?: string
  /** Decode chunk-window size (seconds, IMPORT_CHUNK_SECONDS) this job's cursor/lines/totalChunks were
   *  checkpointed against. Stamped once at start() and never changed while a job is in flight. recover()
   *  compares it against the CURRENT constant: a mismatch (older build, or the constant changed since)
   *  means `cursor` no longer lines up with the decoder's actual chunk boundaries — resuming would splice
   *  windows recorded at two different sizes into one transcript. Absent on jobs checkpointed before this
   *  field existed, which recover() also treats as a mismatch. */
  chunkSec?: number
  /** MQA-235: which transcription pipeline this job's cursor/lines were checkpointed against.
   *  'vad-v2' = the utterance pipeline (cursor counts VAD windows; resume re-decodes+re-segments —
   *  deterministic — and skips windows < cursor). Absent = the legacy fixed-slab pipeline. */
  pipeline?: 'vad-v1' | 'vad-v2'
  /** Recording length measured from decoded PCM, not the start time of its last utterance. */
  durationMs?: number
  createdAt: number
  updatedAt: number
}

export interface ImportJobStore {
  save(job: ImportJob): Promise<void>
  list(): Promise<ImportJob[]>
  remove(jobId: string): Promise<void>
}

/** A source-only fallback is useful to read, but it is never a completed AI summary. */
export type ImportRecapResult = string | { text: string; status: 'incomplete'; notice: string }

/** In-memory identity for one admitted decode attempt. A retry of the same durable job gets a new ID. */
export interface ImportSpeakerAttempt {
  readonly jobId: string
  readonly attemptId: number
}

/** OS memory snapshot taken exactly when a queued job claims the sole decoder admission slot. */
export interface ImportDecodeMemoryAdmission {
  totalMemoryBytes: unknown
  freeMemoryBytes: unknown
}

export interface ImportJobManagerDeps {
  store: ImportJobStore
  /** Starts an isolated decoder for the selected source. It must return immediately; completion arrives through finishDecoding. */
  decode: (job: ImportJob) => void | Promise<void>
  /** `language`, when set, is the whole-recording majority vote (see finishDecoding) — the engine may
   *  hard-pin it instead of guessing per window. Null/absent = engine decides (legacy behavior). */
  transcribe: (samples: Float32Array, opts?: { language?: string | null }) => Promise<string>
  /** MQA-235: language-ID one utterance window (Parakeet text + lang-id in the live wiring). Used for
   *  the whole-recording majority vote; absent = no vote, engines guess as before. */
  probeLanguageName?: (samples: Float32Array) => Promise<string | null>
  /** Synchronously admit exact transient speaker ownership for one fresh import attempt. */
  beginSpeakers?: (attempt: ImportSpeakerAttempt) => boolean
  /** MQA-235: diarize one utterance window — an enrolled profile name or a session cluster label
   *  ("Speaker N"), null when the extractor is unavailable/degenerate. Requires beginSpeakers=true. */
  speakerFor?: (samples: Float32Array, attempt: ImportSpeakerAttempt) => Promise<string | null>
  /** MQA-238: whole-recording speaker-cluster merge, called once after the window loop. Returns the
   *  old->final label mapping applied to every line's `name`; null/absent = no relabel. */
  finalizeSpeakers?: (attempt: ImportSpeakerAttempt) => Map<string, string> | null
  /** Release the exact transient session. Must be synchronous; native/model release is owned elsewhere. */
  disposeSpeakers?: (attempt: ImportSpeakerAttempt) => void
  /** Plaud-style cleanup pass over the finished lines (stutters/punctuation, never a paraphrase).
   *  Fail-open: a throw keeps the raw lines. */
  polish?: (lines: TranscriptLine[]) => Promise<TranscriptLine[]>
  /** Fired when the FIFO goes idle (no active job) — the wiring uses it to stop the whisper helper
   *  process and release its model memory between imports. */
  onIdle?: () => void
  saveMeeting: (meeting: SaveMeeting) => Promise<string>
  /** Best-effort cleanup for a meeting file that finished saving after its job was already cancelled. */
  deleteMeeting?: (file: string) => Promise<unknown>
  /** Persists the background-intelligence intent before extraction starts; may resolve after local I/O. */
  enqueueIngest: (file: string) => void | Promise<void>
  /** Returns a completed AI recap, retryable source excerpts, or no recap. */
  generateRecap: (job: ImportJob) => Promise<ImportRecapResult | undefined>
  updateRecap: (file: string, recap: string, recapStatus: 'complete' | 'incomplete') => Promise<void>
  /** Credit the durable time-saved counters for one summarized meeting (main/store.ts). Optional so the
   *  import-jobs unit tests need not wire it; the live app always provides it. */
  recordMeetingSummarized?: (durationMin: number) => void
  /** Honest note-taking estimate for an imported transcript (words / 180 wpm). */
  recordTimeSavedNote?: (words: number, file: string) => void
  onChange?: (job: ImportJob) => void
  /** Resolve only after the owned decoder has stopped, preventing overlapping FIFO jobs. */
  onCancel?: (jobId: string) => void | Promise<void>
  /** Current persona (settings.mode), snapshotted into the job at start() — see ImportJob.mode. */
  personaMode?: () => string
  /** Current OS free memory in bytes. Injected by tests; production reads node:os freemem(). */
  freeMemoryBytes?: () => unknown
  /** Physical OS memory in bytes. Injected by tests; production reads node:os totalmem(). */
  totalMemoryBytes?: () => unknown
  /** Called at actual decoder admission, after any low-free-memory VAD downgrade. */
  onDecodeAdmission?: (job: ImportJob, memory: ImportDecodeMemoryAdmission) => void | Promise<void>
  now?: () => number
  newId?: () => string
  /** How many recordings may occupy the decoded-audio admission slot at once. ASR stays mutexed. The
   *  slot remains occupied through PCM consumption; recap never counts. */
  concurrency?: number
}

/** One decoded recording at a time, from decoder admission through retained-PCM consumption. */
export const MAX_CONCURRENT_DECODES = 1
/** @deprecated Use MAX_CONCURRENT_DECODES. Kept so existing imports keep compiling. */
export const MAX_CONCURRENT_IMPORTS = MAX_CONCURRENT_DECODES

const CHUNK_MS = IMPORT_CHUNK_SECONDS * 1_000
const SAMPLE_RATE = 16_000
/** Whole-recording PCM is buffered in memory for VAD segmentation. 90 minutes at 16kHz f32 is ~345MB —
 *  acceptable for a desktop import; past it the job degrades to the legacy fixed-slab pipeline rather
 *  than risking an OOM (`vad-v2` is dropped and the buffered slabs are transcribed as-is). */
const VAD_MAX_SAMPLES = SAMPLE_RATE * 60 * 90
/** Majority-vote sample points across the recording's windows. Five spread probes beat the old single
 *  window-0 probe because window 0 is disproportionately a greeting in the OTHER language ("Hello" on a
 *  French call) — the documented 2026-08-05 failure that translated a whole meeting. */
const LANGUAGE_VOTE_PROBES = 5
const ATTEMPT_STOPPED = Symbol('import-attempt-stopped')

interface SpeakerAttemptState {
  identity: ImportSpeakerAttempt
  accepting: boolean
  tailAllowed: boolean
  speakerOwned: boolean
  finalized: boolean
  disposed: boolean
}

const terminal = (state: ImportJobState): boolean => state === 'done' || state === 'failed' || state === 'cancelled'

/** The singleton decoder may be reaped once the job is no longer in the decode phase.
 *  Transcribing / saving / recapping must not keep the next file waiting. */
export function decoderSlotIsStale(state: ImportJobState | undefined): boolean {
  return state !== 'decoding'
}

/** VAD cursors count utterance windows, not decoder slabs. Both decoders must replay all PCM. */
export function decodeSkipThrough(job: Pick<ImportJob, 'pipeline' | 'cursor'>): number {
  return job.pipeline === 'vad-v1' || job.pipeline === 'vad-v2' ? 0 : job.cursor
}

function titleFromSource(name: string): string {
  const base = name.replace(/\.[^./\\]+$/, '')
  const words = base.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!words) return 'Imported audio'
  return words
    .split(' ')
    .map((word) => (word ? word[0].toUpperCase() + word.slice(1) : word))
    .join(' ')
}

function copy<T>(value: T): T {
  return structuredClone(value)
}

/**
 * Assemble the one contiguous VAD input, then explicitly drop the slab references before VAD/ASR runs.
 * The copy itself necessarily overlaps both representations; retaining the slab array through the
 * long language, speaker, and transcription phases does not.
 */
export function assembleVadPcmAndRelease(slabs: Float32Array[]): Float32Array {
  try {
    const total = slabs.reduce((n, slab) => n + slab.length, 0)
    const pcm = new Float32Array(total)
    let offset = 0
    for (const slab of slabs) {
      pcm.set(slab, offset)
      offset += slab.length
    }
    return pcm
  } finally {
    slabs.length = 0
  }
}

/**
 * Decoded-audio admission is 1. Each success checkpoint is durable before the decoder may submit the
 * next chunk, so closing the overlay can never discard already-recognized speech. ASR calls are mutexed
 * so Parakeet / the Whisper host stay single-threaded. Recap runs after PCM admission is released.
 */
export class ImportJobManager {
  private readonly jobs = new Map<string, ImportJob>()
  private readonly queue: string[] = []
  /** In-memory only: decoded PCM slabs per in-flight vad-v2 job (never persisted; resume re-decodes). */
  private readonly pcmByJob = new Map<string, { slabs: Float32Array[]; samples: number }>()
  /** Jobs that occupy the decoded-audio admission slot. Recap never belongs here. */
  private readonly decodeSlotIds = new Set<string>()
  /** Jobs whose whole-recording PCM has moved from pcmByJob into the VAD/ASR consumer's local scope. */
  private readonly retainedPcmConsumerIds = new Set<string>()
  /** Jobs still doing decode, ASR, save, or recap. Used for cancel/onIdle, not admission ownership. */
  private readonly activeJobIds = new Set<string>()
  /** Exact transient ownership for the currently admitted attempt of each durable job. */
  private readonly speakerAttempts = new Map<string, SpeakerAttemptState>()
  private nextAttemptId = 0
  private transcribeLock: Promise<void> = Promise.resolve()
  private loaded = false
  private readonly maxConcurrent: number

  constructor(private readonly deps: ImportJobManagerDeps) {
    const n = deps.concurrency ?? MAX_CONCURRENT_DECODES
    this.maxConcurrent = Number.isFinite(n) && n > 0 ? Math.min(1, Math.floor(n)) : 1
  }

  async start(source: ImportJobSource): Promise<ImportJob> {
    const [job] = await this.startMany([source])
    return job
  }

  /** Create N durable jobs, then pump so as many as `maxConcurrent` begin decoding. */
  async startMany(sources: ImportJobSource[]): Promise<ImportJob[]> {
    const started: string[] = []
    for (const source of sources) {
      const now = this.now()
      const pipeline = this.selectFreshPipeline()
      const job: ImportJob = {
        jobId: this.newId(),
        sourcePath: source.path,
        sourceName: source.name,
        sourceSizeBytes: source.sizeBytes,
        sourceMtimeMs: source.mtimeMs,
        title: titleFromSource(source.name),
        state: 'queued',
        cursor: 0,
        totalChunks: 0,
        lines: [],
        chunkSec: IMPORT_CHUNK_SECONDS,
        ...(pipeline ? { pipeline } : {}),
        ...(this.deps.personaMode ? { mode: this.deps.personaMode() } : {}),
        createdAt: now,
        updatedAt: now
      }
      this.jobs.set(job.jobId, job)
      await this.persist(job)
      this.enqueue(job.jobId)
      started.push(job.jobId)
    }
    await this.pump()
    return started.map((id) => copy(this.requireJob(id)))
  }

  /** Discard incompatible window checkpoints before admitting a fresh decode attempt. */
  private prepareCheckpoint(job: ImportJob): void {
    const oldVad = job.pipeline === 'vad-v1'
    const oldSlabs = !job.pipeline && job.chunkSec !== IMPORT_CHUNK_SECONDS
    if (!oldVad && !oldSlabs) return
    // MQA-309: pause-aware segmentation changes window indices. Never apply a vad-v1 cursor to v2.
    // Already-saved meetings are handled before this boundary and must not be imported twice.
    if (oldVad) job.pipeline = 'vad-v2'
    job.cursor = 0
    job.lines = []
    job.totalChunks = 0
    job.progressPct = undefined
    job.durationMs = undefined
    job.chunkSec = IMPORT_CHUNK_SECONDS
  }

  /** Reloads unfinished jobs after an app restart. The caller verifies source identity before decoding. */
  async recover(): Promise<ImportJob[]> {
    if (this.loaded) return this.list()
    this.loaded = true
    for (const saved of await this.deps.store.list()) {
      if (!saved?.jobId || !saved.sourcePath || !saved.sourceName) continue
      const job = copy(saved)
      this.jobs.set(job.jobId, job)
      if (!terminal(job.state)) {
        // The meeting file is already durable once `file` is present. A crash during recap must not
        // replay the decoder and create a duplicate meeting; surface it as a completed transcript so
        // the user can open the note and retry its summary manually.
        // MQA-105: 'saving' joins 'recapping' here. Both states now only ever persist WITH a durable
        // file (see the pump save ordering), so a crash in either window must surface the saved
        // transcript rather than replay the decoder into a duplicate meeting.
        if (job.file && (job.state === 'recapping' || job.state === 'saving')) {
          job.state = 'done'
          job.recapError = 'Automatic summary was interrupted. Open the meeting to retry it.'
          await this.persist(job)
          await this.removeCheckpoint(job.jobId)
          continue
        }
        // A checkpoint written under a different decode chunk size (older build, or IMPORT_CHUNK_SECONDS
        // changed since) has a cursor/totalChunks that no longer line up with the current decoder's chunk
        // boundaries. Resuming would splice windows recorded at two different sizes into one transcript —
        // wrong line timestamps at best, a rejected "decoder changed the recording chunk count" failure at
        // worst (the browser-fallback decoder recomputes totalChunks from the new chunk size on its very
        // first submitted chunk). Re-transcribing the whole file from scratch is slower but correct.
        this.prepareCheckpoint(job)
        job.state = 'queued'
        job.error = undefined
        await this.persist(job)
        this.enqueue(job.jobId)
      }
    }
    await this.pump()
    return this.list()
  }

  list(): ImportJob[] {
    return [...this.jobs.values()].sort((a, b) => b.updatedAt - a.updatedAt).map(copy)
  }

  get(jobId: string): ImportJob | undefined {
    const job = this.jobs.get(jobId)
    return job ? copy(job) : undefined
  }

  /**
   * True while the decoder slot owns whole-recording VAD PCM or drains its overflow backlog. A bounded
   * slab being consumed also reports pressure conservatively, so optional local work never competes for
   * decoded audio that has not yet been released.
   */
  hasMemoryHeavyWork(): boolean {
    for (const jobId of this.decodeSlotIds) {
      if (this.jobs.get(jobId)?.pipeline === 'vad-v2' || this.retainedPcmConsumerIds.has(jobId)) return true
    }
    return false
  }

  /** Persist a decoder progress signal without pretending that 100% means the summary is ready. */
  async reportProgress(jobId: string, pct: number): Promise<void> {
    const job = this.requireJob(jobId)
    if (!this.attemptAccepts(this.speakerAttempts.get(jobId))) return
    if (terminal(job.state)) return
    let normalized = Number.isFinite(pct) ? Math.max(0, Math.min(99, Math.round(pct))) : 0
    // vad-v2: the decoder's 0-99 covers only phase 1 (decode+segment, seconds); phase 2 (ASR, minutes)
    // owns 15..99 via the window loop. Unscaled, the bar would jump to 99 and sit there for the whole
    // transcription.
    if (job.pipeline === 'vad-v2' && job.state === 'decoding') normalized = Math.round(normalized * 0.15)
    const next = Math.max(job.progressPct ?? 0, normalized)
    if (job.progressPct !== undefined && next === job.progressPct) return
    job.progressPct = next
    await this.persist(job)
  }

  async resume(jobId: string): Promise<ImportJob> {
    const job = this.requireJob(jobId)
    if (job.state !== 'failed') throw new Error('Only a failed import can be resumed.')
    // Same invariant recover() enforces at the crash path: once `file` is present the meeting is already
    // durable. Replaying the decoder would run saveMeeting() a second time, and saveMeeting never
    // overwrites — it picks a fresh non-colliding name, so the user would get a duplicate meeting file, a
    // duplicate index.md row and a duplicate brain ingest of one conversation. Only the summary is missing.
    if (job.file) {
      job.state = 'done'
      job.error = undefined
      // Keep whatever the recap stage already reported; explain the interruption only when it never got
      // that far, so the card says the transcript is safe and only its summary needs a manual retry.
      job.recapError = job.recapError ?? 'Automatic summary was interrupted. Open the meeting to retry it.'
      await this.persist(job)
      await this.removeCheckpoint(job.jobId)
      return copy(this.requireJob(jobId))
    }
    this.prepareCheckpoint(job)
    job.state = 'queued'
    job.error = undefined
    job.recapError = undefined
    await this.persist(job)
    // A decoder timeout can fail while the retained consumer is still awaiting ASR/speaker work. Queue the
    // retry behind that exact attempt even though enqueue() correctly refuses to overlap its admission slot.
    if (this.decodeSlotIds.has(jobId) || this.activeJobIds.has(jobId)) {
      if (!this.queue.includes(jobId)) this.queue.push(jobId)
    } else {
      this.enqueue(jobId)
    }
    await this.pump()
    return copy(this.requireJob(jobId))
  }

  async cancel(jobId: string, opts: { pump?: boolean } = {}): Promise<void> {
    const job = this.requireJob(jobId)
    if (terminal(job.state)) return
    const attempt = this.speakerAttempts.get(jobId)
    this.stopSpeakerAttempt(jobId)
    job.state = 'cancelled'
    job.error = undefined
    await this.persist(job)
    await this.removeCheckpoint(job.jobId)
    await this.deps.onCancel?.(jobId)
    this.takePcm(jobId)
    await this.releaseDecodeSlot(jobId)
    if (!this.decodeSlotIds.has(jobId) && !this.retainedPcmConsumerIds.has(jobId)) {
      this.retireAttempt(jobId, attempt)
    }
    if (this.activeJobIds.has(jobId)) {
      this.activeJobIds.delete(jobId)
      this.maybeIdle()
    }
    // cancelAll() passes pump:false so draining one job can't promote the next queued job into
    // 'decoding' before the loop has cancelled it too; it pumps once itself after everything is terminal.
    if (opts.pump !== false) await this.pump()
  }

  /** Permanently dismisses a terminal (failed/cancelled/done) job: drops it from memory and from the
   *  persistent checkpoint store. Non-terminal jobs refuse — dismissing an in-flight import would orphan
   *  its decoder/transcription work with nothing left to report back to. Unlike removeCheckpoint() (used
   *  by cancel/finishDecoding, where a swallowed error just leaves a harmless stale checkpoint behind
   *  since the job's outcome is already durable elsewhere), a failed store deletion here must propagate:
   *  the in-memory job stays put so the card remains and the user can retry dismissing it, rather than
   *  silently reappearing after the next restart. */
  async remove(jobId: string): Promise<void> {
    const job = this.requireJob(jobId)
    if (!terminal(job.state)) throw new Error('Only a finished, failed, or cancelled import can be dismissed.')
    await this.deps.store.remove(jobId)
    this.jobs.delete(jobId)
  }

  /** Sign-out boundary: stop any decoder/transcription work before the auth session is cleared. Cancels
   *  every job with pumping suppressed, then pumps once at the end — by then every job is terminal, so
   *  that final pump is a no-op rather than a chance for a queued job to start decoding mid-drain. */
  async cancelAll(): Promise<void> {
    for (const job of this.jobs.values()) {
      if (!terminal(job.state)) await this.cancel(job.jobId, { pump: false })
    }
    await this.pump()
  }

  /** Called only by the authenticated hidden decoder, one chunk at a time. */
  async acceptDecodedChunk(jobId: string, seq: number, totalChunks: number, samples: Float32Array): Promise<void> {
    const job = this.requireJob(jobId)
    const attempt = this.speakerAttempts.get(jobId)
    if (job.state === 'cancelled') throw new Error('Import was cancelled.')
    if (terminal(job.state)) throw new Error('Import is no longer accepting audio.')
    if (!this.attemptAccepts(attempt)) throw new Error('Import is not accepting audio for this attempt.')
    if (!Number.isInteger(seq) || seq < 0 || !Number.isInteger(totalChunks) || totalChunks < 0) {
      throw new Error('Invalid decoded audio chunk.')
    }
    // A window should never exceed one decode chunk plus a few seconds of slack for FFmpeg/decoder jitter.
    if (samples.length > 16_000 * (IMPORT_CHUNK_SECONDS + 5)) throw new Error('Decoded audio chunk is too large.')
    // vad-v2: cursor counts WINDOWS (phase 2), not slabs — order is enforced against the count of
    // slabs already buffered instead. Legacy keeps the original cursor-based replay/order contract.
    const expectedSeq = job.pipeline === 'vad-v2' ? this.pcmOf(job.jobId).slabs.length : job.cursor
    if (seq < expectedSeq) return // replay during resume: this checkpoint already exists
    if (seq !== expectedSeq) {
      await this.fail(job, `Decoded audio arrived out of order (expected chunk ${expectedSeq + 1}).`)
      throw new Error(job.error)
    }
    if (job.totalChunks && job.totalChunks !== totalChunks) {
      await this.fail(job, 'The decoder changed the recording chunk count while importing.')
      throw new Error(job.error)
    }

    if (totalChunks > 0) job.totalChunks = totalChunks

    // MQA-235 (vad-v2): phase 1 only BUFFERS — segmentation and ASR happen in finishDecoding, where the
    // whole recording is known. Past the memory cap the job degrades to the legacy slab pipeline: the
    // backlog is transcribed slab-by-slab right here, then this and every later slab take the legacy
    // branch below.
    let drainBufferedPcm = false
    let ownsRetainedPcm = false
    try {
      if (job.pipeline === 'vad-v2') {
        const buf = this.pcmOf(job.jobId)
        if (buf.samples + samples.length <= VAD_MAX_SAMPLES) {
          // Own copy: the decoder reuses its buffer across chunks.
          buf.slabs.push(samples.slice())
          buf.samples += samples.length
          return
        }
        // Claim the retention marker before changing the durable pipeline or awaiting persistence. The
        // backlog is still reachable through pcmByJob during that await, and optional local work must
        // remain deferred until drainLegacyBacklog() releases it.
        this.retainedPcmConsumerIds.add(job.jobId)
        ownsRetainedPcm = true
        job.pipeline = undefined
        job.chunkSec = IMPORT_CHUNK_SECONDS
        await this.persist(job)
        if (!this.attemptAccepts(attempt)) return
        drainBufferedPcm = true
      }

      // The legacy overflow path temporarily owns the entire buffered recording while draining it. Keep
      // admission closed until that helper's stack has unwound; recovered legacy jobs share the same guard
      // so cancellation cannot overlap even their bounded current slab with the next decoder.
      if (!ownsRetainedPcm) {
        this.retainedPcmConsumerIds.add(job.jobId)
        ownsRetainedPcm = true
      }
      if (drainBufferedPcm && !(await this.drainLegacyBacklog(job, attempt))) return
      if (terminal(job.state) || !this.attemptAccepts(attempt)) return
      job.state = 'transcribing'
      await this.persist(job)
      if (!this.attemptAccepts(attempt)) return
      if (!(await this.legacyTranscribeSlab(job, seq, samples, attempt))) return
      if (terminal(job.state) || !this.attemptAccepts(attempt)) return
      job.state = 'decoding'
      await this.persist(job)
    } catch (error) {
      if (terminal(job.state)) return
      await this.fail(job, message(error))
      throw error
    } finally {
      if (ownsRetainedPcm) this.retainedPcmConsumerIds.delete(job.jobId)
      if (terminal(job.state) || !this.attemptAccepts(attempt)) await this.releaseAdmissionSlot(job.jobId, attempt)
    }
  }

  /** Drain the whole-recording backlog in its own stack so it is unreachable before admission releases. */
  private async drainLegacyBacklog(job: ImportJob, attempt: SpeakerAttemptState | undefined): Promise<boolean> {
    const backlog = this.takePcm(job.jobId)
    let backlogSeq = 0
    for (const slab of backlog) {
      if (!(await this.legacyTranscribeSlab(job, backlogSeq++, slab, attempt))) return false
      if (terminal(job.state) || !this.attemptAccepts(attempt)) return false
    }
    return true
  }

  /** One legacy fixed-slab transcription step: ASR the slab, append the line, advance the slab cursor. */
  private async legacyTranscribeSlab(
    job: ImportJob,
    seq: number,
    samples: Float32Array,
    attempt: SpeakerAttemptState | undefined
  ): Promise<boolean> {
    if (seq < job.cursor) return true
    let text: string
    try {
      text = await this.transcribeWithRetry(samples, undefined, () => this.attemptAccepts(attempt))
    } catch (error) {
      if (error === ATTEMPT_STOPPED) return false
      throw error
    }
    if (terminal(job.state) || !this.attemptAccepts(attempt)) return false
    if (text.trim()) {
      job.lines.push({ speaker: 'unknown', text: text.trim(), t: job.sourceMtimeMs + seq * CHUNK_MS })
    }
    job.cursor = seq + 1
    // Slabs before seq are fixed-length; the last slab may be partial. Assignment (not accumulation)
    // makes retries idempotent and also covers the bounded-memory legacy overflow path.
    job.durationMs = seq * CHUNK_MS + Math.round(samples.length * 1000 / SAMPLE_RATE)
    await this.persist(job)
    return this.attemptAccepts(attempt)
  }

  private pcmOf(jobId: string): { slabs: Float32Array[]; samples: number } {
    let buf = this.pcmByJob.get(jobId)
    if (!buf) {
      buf = { slabs: [], samples: 0 }
      this.pcmByJob.set(jobId, buf)
    }
    return buf
  }

  /** Hand back and clear the buffered PCM for one vad-v2 job. */
  private takePcm(jobId: string): Float32Array[] {
    const buf = this.pcmByJob.get(jobId)
    this.pcmByJob.delete(jobId)
    if (!buf) return []
    const slabs = buf.slabs
    // A caller may still hold the small buffer metadata object. Detach the large slab array from it so
    // only the dedicated consumer stack owns the recording from this point onward.
    buf.slabs = []
    buf.samples = 0
    return slabs
  }

  /** The decoder process/window is gone. Admission stays held while this job still owns decoded PCM. */
  async releaseDecodeSlot(jobId: string): Promise<void> {
    if (this.pcmByJob.has(jobId) || this.retainedPcmConsumerIds.has(jobId)) return
    await this.releaseAdmissionSlot(jobId, this.speakerAttempts.get(jobId), true)
  }

  /** Release only after no buffered or locally-consumed whole-recording PCM remains reachable. */
  private async releaseAdmissionSlot(
    jobId: string,
    attempt = this.speakerAttempts.get(jobId),
    retainForTail = false
  ): Promise<boolean> {
    if (!this.decodeSlotIds.has(jobId)) return this.attemptCanFinish(attempt)
    if (attempt && this.speakerAttempts.get(jobId) !== attempt) return false
    const retain = retainForTail && !!attempt?.tailAllowed
    this.disposeSpeakerAttempt(jobId, attempt, retain)
    this.decodeSlotIds.delete(jobId)
    await this.pump()
    this.maybeIdle()
    return retain && this.attemptCanFinish(attempt)
  }

  /** Called by the hidden decoder only after it has submitted every non-skipped chunk. */
  async finishDecoding(jobId: string, discoveredTotalChunks?: number): Promise<void> {
    const job = this.requireJob(jobId)
    const attempt = this.speakerAttempts.get(jobId)
    if (!this.attemptCanFinish(attempt)) return
    if (job.state === 'cancelled' || terminal(job.state)) {
      await this.releaseDecodeSlot(jobId)
      return
    }
    if (job.pipeline === 'vad-v2') {
      this.retainedPcmConsumerIds.add(job.jobId)
      let readyToFinalize = false
      try {
        readyToFinalize = await this.consumeVadPcm(job, attempt)
      } finally {
        // consumeVadPcm's stack (and its whole-recording PCM) has unwound before another decoder may
        // allocate. Cancellation/failure requests that arrived mid-ASR intentionally waited here.
        this.retainedPcmConsumerIds.delete(job.jobId)
        const retainForTail = readyToFinalize && this.attemptCanFinish(attempt)
        const mayFinalize = await this.releaseAdmissionSlot(job.jobId, attempt, retainForTail)
        readyToFinalize = readyToFinalize && mayFinalize
      }
      const mayFinalize = readyToFinalize && job.state === 'transcribing' && this.attemptCanFinish(attempt)
      this.retireAttempt(job.jobId, attempt)
      if (mayFinalize) await this.finalize(job)
      return
    }
    // Decoder already exited (FFmpeg onComplete / hidden-window close). Legacy jobs can admit the next
    // decoder now; recap never retains the decoded-audio slot.
    const mayFinish = await this.releaseAdmissionSlot(jobId, attempt, true)
    if (!mayFinish || job.state !== 'decoding') {
      this.retireAttempt(jobId, attempt)
      return
    }
    this.retireAttempt(jobId, attempt)
    if (discoveredTotalChunks !== undefined) {
      if (!Number.isInteger(discoveredTotalChunks) || discoveredTotalChunks < 0) {
        await this.fail(job, 'Invalid final audio chunk count.')
        return
      }
      if (job.totalChunks && job.totalChunks !== discoveredTotalChunks) {
        await this.fail(job, 'The decoder changed the recording chunk count while importing.')
        return
      }
      job.totalChunks = discoveredTotalChunks
    }
    // A streaming decoder does not know the duration until EOF. Once it reaches EOF, the number of
    // durable checkpoints is the authoritative total and is persisted before the meeting is saved.
    if (!job.totalChunks) job.totalChunks = job.cursor
    if (!job.totalChunks || job.cursor !== job.totalChunks) {
      await this.fail(job, 'Audio decoding ended before all chunks were transcribed.')
      return
    }
    if (job.lines.length === 0) {
      await this.fail(job, 'No speech was recognized in this recording.')
      return
    }

    await this.finalize(job)
  }

  /**
   * MQA-235: phase 2 of the vad-v2 pipeline. The whole recording is buffered; segment it with the SAME
   * VAD the live path runs (utterance windows instead of arbitrary 12s slabs), majority-vote the
   * recording's language across spread probe windows (window 0 is disproportionately a greeting in the
   * other language — the documented 2026-08-05 mis-pin translated a whole meeting), then transcribe
   * window-by-window with a durable cursor, diarizing each window off its own samples. Lines carry the
   * window's real offset into the recording. A final polish pass (fail-open) cleans stutters before save.
   */
  private async consumeVadPcm(job: ImportJob, attempt: SpeakerAttemptState | undefined): Promise<boolean> {
    const pcm = assembleVadPcmAndRelease(this.takePcm(job.jobId))
    const total = pcm.length
    job.durationMs = Math.round(total * 1000 / SAMPLE_RATE)
    const windows = vadWindowsFromPcm(pcm, SAMPLE_RATE)
    if (windows.length === 0) {
      await this.fail(job, 'No speech was recognized in this recording.')
      return false
    }
    job.totalChunks = windows.length
    job.state = 'transcribing'
    await this.persist(job)
    if (!this.attemptAccepts(attempt)) return false

    // Whole-recording language vote (only meaningful when a prober is wired).
    let votedLanguage: string | null = null
    if (this.deps.probeLanguageName && windows.length > 0) {
      const picks = new Set<number>()
      // Short recordings (proven on a 60s clip that mis-voted): 5 spread picks over few windows collapse
      // into 2-3 distinct probes and the vote abstains or lands wrong — probe EVERY window instead; the
      // >=2 agreement floor below still guards a single garbled probe.
      if (windows.length <= 2 * LANGUAGE_VOTE_PROBES) {
        for (let i = 0; i < windows.length; i++) picks.add(i)
      } else {
        for (let i = 0; i < LANGUAGE_VOTE_PROBES; i++) {
          picks.add(Math.min(windows.length - 1, Math.floor(((i + 0.5) / LANGUAGE_VOTE_PROBES) * windows.length)))
        }
      }
      const tally = new Map<string, number>()
      for (const idx of picks) {
        if (terminal(job.state) || !this.attemptAccepts(attempt)) return false
        try {
          const w = windows[idx]
          const lang = await this.deps.probeLanguageName(pcm.subarray(w.start, w.end))
          if (!this.attemptAccepts(attempt)) return false
          if (lang) tally.set(lang, (tally.get(lang) ?? 0) + 1)
        } catch {
          if (!this.attemptAccepts(attempt)) return false
          /* a failed probe is an abstention */
        }
      }
      let best: string | null = null
      let bestCount = 0
      for (const [lang, count] of tally) {
        if (count > bestCount) {
          best = lang
          bestCount = count
        }
      }
      // A majority, not a plurality of one: with fewer than 2 agreeing probes the vote abstains and the
      // engine keeps its own per-window judgement.
      if (best && bestCount >= 2) votedLanguage = best
    }

    for (let i = job.cursor; i < windows.length; i++) {
      if (terminal(job.state)) return false
      const w = windows[i]
      const samples = pcm.subarray(w.start, w.end)
      let text = ''
      try {
        text = await this.transcribeWithRetry(
          samples,
          { language: votedLanguage },
          () => this.attemptAccepts(attempt)
        )
      } catch (error) {
        if (error === ATTEMPT_STOPPED) return false
        if (terminal(job.state)) return false
        await this.fail(job, message(error))
        return false
      }
      if (terminal(job.state) || !this.attemptAccepts(attempt)) return false
      if (text.trim()) {
        // Diarization rides the additive `name` field (same slot the Teams-name backfill uses); the
        // SIDE stays 'unknown' — an imported recording has no mic/loopback split to infer you/them from.
        let name: string | undefined
        if (attempt?.speakerOwned && this.deps.speakerFor) {
          try {
            name = (await this.deps.speakerFor(samples, attempt.identity)) || undefined
          } catch {
            /* diarization is best-effort — an extractor fault must never fail the import */
          }
        }
        if (terminal(job.state) || !this.attemptAccepts(attempt)) return false
        job.lines.push({
          speaker: 'unknown',
          ...(name ? { name } : {}),
          text: text.trim(),
          t: job.sourceMtimeMs + Math.round((w.start / SAMPLE_RATE) * 1000)
        })
      }
      job.cursor = i + 1
      job.progressPct = Math.max(job.progressPct ?? 0, 15 + Math.round((84 * (i + 1)) / windows.length))
      await this.persist(job)
      if (!this.attemptAccepts(attempt)) return false
    }

    if (job.lines.length === 0) {
      await this.fail(job, 'No speech was recognized in this recording.')
      return false
    }

    // MQA-238: the online clusterer only looks backward, so one drifting voice fragments into several
    // labels. Now that every window has been seen, merge the session's clusters and relabel the lines.
    if (attempt?.speakerOwned && !attempt.finalized && this.deps.finalizeSpeakers) {
      try {
        attempt.finalized = true
        const mapping = this.deps.finalizeSpeakers(attempt.identity)
        if (mapping) {
          for (const line of job.lines) {
            if (line.name && mapping.has(line.name)) line.name = mapping.get(line.name)
          }
        }
      } catch {
        /* best-effort — fragmented labels beat a failed import */
      }
    }

    // Polish is not on the import critical path. Sequential LLM batches of 8 with a 120s idle made
    // one meeting take forever before the summary even started. Recap writes first; polish, if kept,
    // is fail-open after the recap (see finalize) and never blocks the next decode.

    return true
  }

  /** The shared save→recap→ingest→done tail, used by both pipelines. */
  private async finalize(job: ImportJob): Promise<void> {
    try {
      // A completed transcript is intentionally 99% until the automatic summary has been attempted and
      // persisted. The renderer can therefore transition cleanly from transcription to "Creating summary"
      // instead of flashing 100% before the meeting is actually ready.
      // MQA-105: do NOT persist state 'saving' BEFORE the file exists. The old order left a checkpoint
      // reading 'saving' with no `file` for the whole span of saveMeeting AND the persist after it, so a
      // crash once the file had landed replayed the decoder and produced a DUPLICATE meeting. Now 'saving'
      // is only ever written together with the file, so a recovered 'saving' checkpoint always carries a
      // durable file and recover() treats it as a completed transcript instead of re-decoding.
      job.progressPct = Math.max(job.progressPct ?? 0, 99)
      const file = await this.deps.saveMeeting({
        title: job.title,
        mode: 'meeting',
        startedAt: job.sourceMtimeMs,
        durationMs: job.durationMs,
        lines: [...job.lines].sort((a, b) => a.t - b.t),
        recap: ''
      })
      job.file = file
      job.state = 'saving'
      await this.persist(job) // the file is now durable AND recorded in the checkpoint, atomically enough
      // cancel() flipped the job to 'cancelled' while saveMeeting() was in flight. The meeting file
      // already landed on disk — delete it and drop the checkpoint we just wrote so a cancelled import
      // never leaves an orphaned meeting OR a resurrectable checkpoint behind.
      if (await this.abandonIfCancelled(job, file)) return
      job.state = 'recapping'
      await this.persist(job)
      let recapPersisted = false
      try {
        const result = await this.deps.generateRecap(copy(job))
        if (await this.abandonIfCancelled(job, file)) return
        const recap = typeof result === 'string' ? result : result?.text
        const recapStatus = typeof result === 'string' ? 'complete' : result?.status
        if (recap?.trim()) {
          await this.deps.updateRecap(file, recap, recapStatus ?? 'incomplete')
          if (await this.abandonIfCancelled(job, file)) return
          recapPersisted = recapStatus === 'complete'
          if (typeof result !== 'string') job.recapError = result?.notice
        } else {
          job.recapError = 'No AI provider is configured to create the automatic summary.'
        }
      } catch (error) {
        // A transcript is already safe. Keep the result visible and retryable rather than pretending it has a recap.
        job.recapError = message(error)
      }

      // Fail-open polish AFTER recap so the summary is never waiting on sequential cleanup batches.
      // Cheap local-only polish can still tidy the saved lines; a throw leaves the raw transcript.
      if (this.deps.polish) {
        try {
          const polished = await this.deps.polish(copy(job.lines))
          if (Array.isArray(polished) && polished.length === job.lines.length) job.lines = polished
        } catch {
          /* keep raw */
        }
      }

      // Queue after the recap stage so Mantu Intelligence sees the durable transcript and summary together.
      if (await this.abandonIfCancelled(job, file)) return
      await this.deps.enqueueIngest(file)
      // MQA-104: enqueueIngest does real file I/O (index.json tmp-write+rename), a genuine yield point, so
      // a cancel racing it would otherwise fall straight through to the 'done' finalization below —
      // resurrecting the cancelled job as done and never deleting its meeting file. Re-check here.
      if (await this.abandonIfCancelled(job, file)) return

      // The user summarized a meeting via import — credit the durable time-saved counters ONCE, now that
      // the file is committed and past every cancel gate (the live-meeting path credits itself in the
      // saveTranscript IPC handler). MQA-310: the decoded duration includes the last utterance and
      // silence; sparse line-start timestamps are only a fallback for old checkpoints.
      const durMin = meetingDurationMinutes(job)
      if (recapPersisted) this.deps.recordMeetingSummarized?.(durMin)
      {
        const words = wordsFromTexts(...job.lines.map((l) => l.text))
        if (estimateNoteTakingMinutes(words) > 0) this.deps.recordTimeSavedNote?.(words, file)
      }

      job.progressPct = 100
      job.state = 'done'
      await this.persist(job)
      await this.removeCheckpoint(job.jobId)
    } catch (error) {
      if (!this.isCancelled(job)) await this.fail(job, message(error))
    } finally {
      await this.releaseDecodeSlot(job.jobId)
      if (this.activeJobIds.has(job.jobId)) {
        this.activeJobIds.delete(job.jobId)
        await this.pump()
        this.maybeIdle()
      }
    }
  }

  async failDecoder(jobId: string, error: unknown): Promise<void> {
    const job = this.requireJob(jobId)
    if (!this.attemptCanFinish(this.speakerAttempts.get(jobId))) return
    if (terminal(job.state)) return
    await this.fail(job, message(error))
  }

  private async transcribeWithRetry(
    samples: Float32Array,
    opts?: { language?: string | null },
    stillCurrent: () => boolean = () => true
  ): Promise<string> {
    let release!: () => void
    const prev = this.transcribeLock
    this.transcribeLock = new Promise<void>((resolve) => {
      release = resolve
    })
    await prev
    if (!stillCurrent()) {
      release()
      throw ATTEMPT_STOPPED
    }
    try {
      let last: unknown
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const text = await this.deps.transcribe(samples, opts)
          if (!stillCurrent()) throw ATTEMPT_STOPPED
          return text
        } catch (error) {
          if (error === ATTEMPT_STOPPED || !stillCurrent()) throw ATTEMPT_STOPPED
          last = error
        }
      }
      throw last instanceof Error ? last : new Error(message(last))
    } finally {
      release()
    }
  }

  private enqueue(jobId: string): void {
    if (!this.queue.includes(jobId) && !this.decodeSlotIds.has(jobId) && !this.activeJobIds.has(jobId)) {
      this.queue.push(jobId)
    }
  }

  private async pump(): Promise<void> {
    while (this.decodeSlotIds.size < this.maxConcurrent && this.queue.length) {
      const jobId = this.queue.shift()!
      const job = this.jobs.get(jobId)
      if (!job || terminal(job.state)) continue
      const memory = this.decodeMemoryAdmission()
      // A queued job may wait behind a long recording. Do not let a high-memory snapshot from enqueue
      // authorize whole-recording VAD after the OS has fallen below the bounded-path floor. A VAD
      // checkpoint with progress cannot safely be reinterpreted as legacy slabs because its cursor
      // counts VAD windows, so restart that unfinished import from its source on the bounded path.
      if (job.pipeline === 'vad-v2' && !hasVadV2MemoryHeadroom(memory.freeMemoryBytes)) {
        if (this.isFreshVadV2Admission(job)) this.downgradeToBoundedPipeline(job)
        else this.restartVadOnBoundedPipeline(job)
      }
      this.takePcm(jobId) // leftover buffers from a prior attempt at THIS job must not mix with a resume
      // A vad-v2 job that failed mid-transcription already had `totalChunks` overwritten to the WINDOW
      // count by consumeVadPcm (phase 2). A resume always re-decodes from scratch (phase 1), whose
      // real decoder (index.ts's ffmpeg onChunk) always reports totalChunks 0 per slab — left un-reset,
      // that stale window count would trip acceptDecodedChunk's "decoder changed the recording chunk
      // count" guard on the very first re-fed slab, permanently breaking resume for any job that failed
      // past segmentation. Legacy (non-vad-v2) jobs are untouched: their totalChunks IS the real slab
      // count and resuming from a non-zero cursor legitimately depends on it staying put.
      if (job.pipeline === 'vad-v2') job.totalChunks = 0
      this.decodeSlotIds.add(jobId)
      this.activeJobIds.add(jobId)
      const attempt = this.createAttempt(job)
      job.state = 'decoding'
      await this.persist(job)
      if (!this.attemptAccepts(attempt)) continue
      try {
        // A high-tier policy can release optional model memory before the decoder begins. Treat a
        // rejected policy step like any other pre-decode failure so the durable job gets an error and
        // its decoder slot is reclaimed instead of remaining indefinitely in "decoding".
        await this.deps.onDecodeAdmission?.(copy(job), memory)
      } catch (error) {
        if (!this.isCancelled(job)) await this.fail(job, message(error))
        continue
      }
      if (!this.attemptAccepts(attempt)) continue
      this.admitSpeakers(job, attempt)
      try {
        await this.deps.decode(copy(job))
      } catch (error) {
        if (!this.isCancelled(job)) await this.fail(job, message(error))
      }
      // A decoder runs asynchronously and calls finishDecoding/failDecoder later. Admission stays
      // occupied through retained-PCM consumption; recap does not keep the next file waiting.
    }
  }

  private async fail(job: ImportJob, error: string): Promise<void> {
    const attempt = this.speakerAttempts.get(job.jobId)
    this.stopSpeakerAttempt(job.jobId)
    job.state = 'failed'
    job.error = error || 'Import failed.'
    await this.persist(job)
    this.takePcm(job.jobId)
    await this.releaseDecodeSlot(job.jobId)
    if (!this.decodeSlotIds.has(job.jobId) && !this.retainedPcmConsumerIds.has(job.jobId)) {
      this.retireAttempt(job.jobId, attempt)
    }
    if (this.activeJobIds.has(job.jobId)) {
      this.activeJobIds.delete(job.jobId)
      await this.pump()
      this.maybeIdle()
    }
  }

  /** Whisper / Intelligence idle: no admitted recording and no leftover ASR/recap work. */
  private maybeIdle(): void {
    if (!this.decodeSlotIds.size && !this.activeJobIds.size) this.deps.onIdle?.()
  }

  private createAttempt(job: ImportJob): SpeakerAttemptState {
    const identity = Object.freeze({ jobId: job.jobId, attemptId: ++this.nextAttemptId })
    const attempt: SpeakerAttemptState = {
      identity,
      accepting: true,
      tailAllowed: true,
      speakerOwned: false,
      finalized: false,
      disposed: false
    }
    this.speakerAttempts.set(job.jobId, attempt)
    return attempt
  }

  private admitSpeakers(job: ImportJob, attempt: SpeakerAttemptState): void {
    if (job.pipeline === 'vad-v2' && job.cursor === 0 && this.deps.beginSpeakers) {
      try {
        attempt.speakerOwned = this.deps.beginSpeakers(attempt.identity) === true
      } catch {
        /* Speaker enrichment is additive; admission failure must not fail ASR. */
      }
    }
  }

  private attemptAccepts(attempt: SpeakerAttemptState | undefined): boolean {
    return !!attempt && attempt.accepting && this.speakerAttempts.get(attempt.identity.jobId) === attempt
  }

  private attemptCanFinish(attempt: SpeakerAttemptState | undefined): boolean {
    return !!attempt && attempt.tailAllowed && this.speakerAttempts.get(attempt.identity.jobId) === attempt
  }

  private stopSpeakerAttempt(jobId: string): void {
    const attempt = this.speakerAttempts.get(jobId)
    if (attempt) {
      attempt.accepting = false
      attempt.tailAllowed = false
    }
  }

  private disposeSpeakerAttempt(jobId: string, attempt: SpeakerAttemptState | undefined, retainForTail = false): void {
    if (!attempt || this.speakerAttempts.get(jobId) !== attempt) return
    if (!attempt.disposed) {
      attempt.accepting = false
      attempt.disposed = true
      if (attempt.speakerOwned) {
        try {
          this.deps.disposeSpeakers?.(attempt.identity)
        } catch {
          /* Cleanup is best-effort and must never wedge import admission. */
        }
      }
    }
    if (!retainForTail) this.retireAttempt(jobId, attempt)
  }

  private retireAttempt(jobId: string, attempt: SpeakerAttemptState | undefined): void {
    if (attempt && this.speakerAttempts.get(jobId) === attempt) this.speakerAttempts.delete(jobId)
  }

  private async persist(job: ImportJob): Promise<void> {
    job.updatedAt = this.now()
    await this.deps.store.save(copy(job))
    this.deps.onChange?.(copy(job))
  }

  private async removeCheckpoint(jobId: string): Promise<void> {
    try {
      await this.deps.store.remove(jobId)
    } catch {
      // A terminal job is already safely represented by the meeting file; a stale encrypted manifest
      // is preferable to turning a successful import into a failure.
    }
  }

  /** Every bail-out after saveMeeting() has landed must go through here. cancel() has already erased the
   *  checkpoint and the renderer hides cancelled cards, so a bare `return` would strand the meeting file
   *  and its index.md row on disk — a transcript of exactly the recording the user asked to discard, with
   *  nothing left to reconcile it. Reports whether the caller should stop. */
  private async abandonIfCancelled(job: ImportJob, file: string): Promise<boolean> {
    if (!this.isCancelled(job)) return false
    await this.deleteOrphanedFile(file)
    // MQA-105: the pump now persists a checkpoint (state 'saving', with the file) BEFORE this check, so
    // cancel()'s own checkpoint removal is no longer sufficient on its own — drop it again here so a
    // just-written checkpoint can never resurrect a job the user cancelled. Idempotent (best-effort).
    await this.removeCheckpoint(job.jobId)
    // The in-memory job just stops pointing at a file that is now gone.
    job.file = undefined
    return true
  }

  private async deleteOrphanedFile(file: string): Promise<void> {
    try {
      await this.deps.deleteMeeting?.(file)
    } catch {
      // Best-effort: a lingering meeting file for a cancelled import is preferable to crashing the pump.
    }
  }

  private requireJob(jobId: string): ImportJob {
    const job = this.jobs.get(jobId)
    if (!job) throw new Error('Import job not found.')
    return job
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private isCancelled(job: ImportJob): boolean {
    return job.state === 'cancelled'
  }

  private newId(): string {
    return this.deps.newId?.() ?? crypto.randomUUID()
  }

  /** Select once for a fresh job. Low/unknown memory uses the existing fixed-slab, bounded pipeline. */
  private selectFreshPipeline(): 'vad-v2' | undefined {
    try {
      const available = this.deps.freeMemoryBytes ? this.deps.freeMemoryBytes() : freemem()
      return hasVadV2MemoryHeadroom(available) ? 'vad-v2' : undefined
    } catch {
      return undefined
    }
  }

  /** Read the values once so VAD and Whisper-tier admission make one consistent decision for this attempt. */
  private decodeMemoryAdmission(): ImportDecodeMemoryAdmission {
    let freeMemoryBytes: unknown
    let totalMemoryBytes: unknown
    try {
      freeMemoryBytes = this.deps.freeMemoryBytes ? this.deps.freeMemoryBytes() : freemem()
    } catch {
      freeMemoryBytes = undefined
    }
    try {
      totalMemoryBytes = this.deps.totalMemoryBytes ? this.deps.totalMemoryBytes() : totalmem()
    } catch {
      totalMemoryBytes = undefined
    }
    return { totalMemoryBytes, freeMemoryBytes }
  }

  /** Only this empty pre-decode shape has no VAD-window checkpoint semantics to preserve. */
  private isFreshVadV2Admission(job: ImportJob): boolean {
    return (
      job.pipeline === 'vad-v2' &&
      job.cursor === 0 &&
      job.totalChunks === 0 &&
      job.lines.length === 0 &&
      job.progressPct === undefined &&
      job.durationMs === undefined &&
      job.file === undefined
    )
  }

  /** This runs only for a fresh job, before the decoder can retain its first PCM slab. */
  private downgradeToBoundedPipeline(job: ImportJob): void {
    job.pipeline = undefined
  }

  /** A VAD-window cursor cannot be applied to fixed decoder slabs. Restart safely on low memory. */
  private restartVadOnBoundedPipeline(job: ImportJob): void {
    job.pipeline = undefined
    job.cursor = 0
    job.totalChunks = 0
    job.lines = []
    job.progressPct = undefined
    job.durationMs = undefined
    job.chunkSec = IMPORT_CHUNK_SECONDS
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error || 'Import failed.')
}

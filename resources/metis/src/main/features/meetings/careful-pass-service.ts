import type { MeetingAudioSpeaker, MeetingAudioStatus } from '@shared/meeting-audio'
import { mergeCarefulWindows, type CarefulWindow } from '@shared/careful-pass'
import type { TranscriptLine } from '@shared/transcript-line'
import { carefulPassAllowed, runCarefulPass, type PowerSnapshot } from '../../careful-pass-runner'
import { pace } from '../../infra/scheduler/pace'
import type { MeetingAudioSpool } from './meeting-audio-spool'

/**
 * Runs the careful pass for a saved meeting after Stop: background, one meeting at a time, interruptible, and polite
 * (it waits for a live meeting, for AC power or a cool machine, and for the speech model). The spooled audio is read
 * slab by slab, decoded with long windows and merged into the stored lines of its channel (`mergeCarefulWindows`).
 * The spool is deleted after a pass with no failed windows, or after repeated failed attempts. A partial pass keeps
 * the audio and retries. The spool owns the audio; this module only schedules and merges.
 */

/** Ten minutes of audio per slab bounds memory (about 38 MB of float samples) for a long meeting. */
const SLAB_SAMPLES = 16_000 * 600
const SAMPLE_RATE = 16_000
/** Failed or partial attempts before the spool is deleted. A partial pass keeps the audio and retries. */
const MAX_FAILED_ATTEMPTS = 3

/** Counts and enums only. Never transcript text or window contents. */
export interface CarefulPassEvent {
  phase: 'completed' | 'gave-up'
  windows?: number
  replaced?: number
  inserted?: number
  /** Windows whose decode threw. Set on every completed pass, and on gave-up after a partial pass. */
  failedWindows?: number
}

export interface CarefulPassServiceDeps {
  spool: Pick<MeetingAudioSpool, 'finish' | 'info' | 'read' | 'purge' | 'activeMeetings' | 'enabled'>
  readMeeting(file: string): Promise<{ ok: true; lines: TranscriptLine[] } | { ok: false }>
  writeLines(file: string, lines: TranscriptLine[]): Promise<boolean>
  /** One window of 16 kHz mono PCM in, text out (empty for no speech). Throws on a failed decode. */
  transcribe(samples: Float32Array): Promise<string>
  /** Drops non-speech captions and repetition loops and applies the vocabulary corrector. Empty means "no text". */
  clean(text: string): string
  modelReady(): Promise<boolean>
  readPower(): Promise<PowerSnapshot>
  retryMs?: number
  sleep?(ms: number): Promise<void>
  yieldToUi?(): Promise<void>
  /** Counts and enums only. */
  onEvent?(event: CarefulPassEvent): void
}

export interface CarefulPassService {
  /** The meeting was saved as `file`; starts the pass when audio was spooled. Never rejects. */
  schedule(startedAt: number, file: string): Promise<void>
  status(file: string): MeetingAudioStatus
  /** Stops and forgets the job (the meeting was deleted). The caller purges the audio. */
  cancel(file: string): void
  /** Stops every job (owner revoked). */
  cancelAll(): void
  dispose(): void
  /** Resolves when every scheduled job has settled (tests, quit). */
  idle(): Promise<void>
}

interface Job {
  startedAt: number
  file: string
  state: MeetingAudioStatus['state']
  percent: number
  waitingFor?: NonNullable<MeetingAudioStatus['waitingFor']>
  limited: boolean
  revision: number
  failures: number
  /** Decode throws on the latest partial attempt. */
  failedWindows: number
  controller: AbortController
  cancelled: boolean
}

export function createCarefulPassService(deps: CarefulPassServiceDeps): CarefulPassService {
  const retryMs = deps.retryMs ?? 60_000
  const sleep = deps.sleep ?? pace
  const yieldTick = deps.yieldToUi ?? (() => new Promise<void>((resolve) => setImmediate(resolve)))
  const jobs = new Map<string, Job>()
  let queue: Promise<unknown> = Promise.resolve()
  let disposed = false

  const liveMeeting = (): boolean => deps.spool.activeMeetings().length > 0

  /**
   * Consent revoked or the Settings switch turned off (SEC-03): the job stops where it is, decodes nothing more, merges
   * nothing into the meeting, and its audio is deleted. Returns true when it did.
   */
  async function revoked(job: Job): Promise<boolean> {
    if (deps.spool.enabled()) return false
    job.cancelled = true
    job.controller.abort()
    await deps.spool.purge(job.startedAt, 'setting-off')
    return true
  }

  async function attempt(job: Job): Promise<'done' | 'paused' | 'failed' | 'gone' | 'partial'> {
    const info = await deps.spool.info(job.startedAt)
    if (!info) return 'gone'
    job.limited = info.limited
    const total = Math.max(1, info.samples.you + info.samples.them)
    let power = await deps.readPower()
    let finished = 0
    const windows: Record<MeetingAudioSpeaker, CarefulWindow[]> = { them: [], you: [] }
    let failedWindows = 0
    let decoded = 0
    job.controller = new AbortController()
    for (const channel of ['them', 'you'] as const) {
      for await (const slab of deps.spool.read(job.startedAt, channel, SLAB_SAMPLES)) {
        const result = await runCarefulPass({
          pcm: slab.pcm,
          sampleRate: SAMPLE_RATE,
          startMs: slab.startMs,
          transcribe: async (samples) => {
            const text = deps.clean(await deps.transcribe(samples))
            // The window's place in its slab (it is a view onto the slab's own buffer) is the progress.
            const at = (samples.byteOffset >> 2) + samples.length
            job.percent = Math.min(99, Math.floor(((finished + at) / total) * 100))
            return text
          },
          power: () => power,
          yieldToUi: async () => {
            power = await deps.readPower()
            if (!deps.spool.enabled())
              job.controller.abort() // the check after the pass (below) deletes the audio
            else if (liveMeeting()) job.controller.abort()
            await yieldTick()
          },
          signal: job.controller.signal
        })
        windows[channel].push(...result.windows)
        failedWindows += result.failedWindows
        decoded += result.windows.length
        if (!result.completed) {
          if (await revoked(job)) return 'gone'
          if (job.cancelled || disposed) return 'gone'
          job.waitingFor =
            result.stoppedBecause === 'aborted' ? 'live-meeting' : (result.stoppedBecause as Job['waitingFor'])
          return 'paused'
        }
        finished += slab.pcm.length
      }
    }
    if (await revoked(job)) return 'gone' // switched off during the last window: nothing decoded is merged
    if (failedWindows > 0 && decoded === 0) return 'failed'
    const meeting = await deps.readMeeting(job.file)
    if (!meeting.ok) return 'failed'
    let lines = meeting.lines
    let replaced = 0
    let inserted = 0
    for (const channel of ['them', 'you'] as const) {
      if (windows[channel].length === 0) continue
      const merged = mergeCarefulWindows(lines, windows[channel], { speaker: channel })
      lines = merged.lines
      replaced += merged.replaced
      inserted += merged.inserted
    }
    if (await revoked(job)) return 'gone' // switched off while the meeting file was read: nothing is merged
    if (replaced + inserted > 0 && !(await deps.writeLines(job.file, lines))) return 'failed'
    if (failedWindows > 0) job.failedWindows = failedWindows
    deps.onEvent?.({ phase: 'completed', windows: decoded, replaced, inserted, failedWindows })
    return failedWindows > 0 ? 'partial' : 'done'
  }

  async function run(job: Job): Promise<void> {
    while (!job.cancelled && !disposed) {
      if (await revoked(job)) break
      const power = await deps.readPower()
      const allowed = carefulPassAllowed(power)
      if (liveMeeting() || !allowed.ok || !(await deps.modelReady())) {
        job.state = 'waiting'
        job.waitingFor = liveMeeting() ? 'live-meeting' : allowed.ok ? undefined : allowed.reason
        await sleep(retryMs)
        if (!(await deps.spool.info(job.startedAt))) break
        continue
      }
      job.state = 'running'
      job.waitingFor = undefined
      let outcome: Awaited<ReturnType<typeof attempt>>
      try {
        outcome = await attempt(job)
      } catch {
        outcome = 'failed'
      }
      if (outcome === 'done') {
        job.state = 'done'
        job.percent = 100
        job.revision += 1
        await deps.spool.purge(job.startedAt, 'pass-complete')
        return
      }
      if (outcome === 'gone') break
      if ((outcome === 'failed' || outcome === 'partial') && ++job.failures >= MAX_FAILED_ATTEMPTS) {
        const gaveUp: CarefulPassEvent =
          outcome === 'partial' ? { phase: 'gave-up', failedWindows: job.failedWindows } : { phase: 'gave-up' }
        deps.onEvent?.(gaveUp)
        await deps.spool.purge(job.startedAt, 'pass-complete')
        break
      }
      job.state = 'waiting'
      await sleep(retryMs)
    }
    if (job.state !== 'done') jobs.delete(job.file)
  }

  return {
    async schedule(startedAt, file) {
      try {
        const info = await deps.spool.finish(startedAt, file)
        if (!info || disposed) return
        const job: Job = {
          startedAt,
          file,
          state: 'queued',
          percent: 0,
          limited: info.limited,
          revision: 0,
          failures: 0,
          failedWindows: 0,
          controller: new AbortController(),
          cancelled: false
        }
        jobs.set(file, job)
        queue = queue.then(() => run(job)).catch(() => undefined)
      } catch {
        /* the pass is an improvement, never a reason for a save to fail */
      }
    },
    status(file) {
      const job = jobs.get(file)
      if (!job) return { state: 'none' }
      return {
        state: job.state,
        percent: job.state === 'done' ? 100 : job.percent,
        ...(job.waitingFor ? { waitingFor: job.waitingFor } : {}),
        ...(job.limited ? { limited: true } : {}),
        revision: job.revision
      }
    },
    cancel(file) {
      const job = jobs.get(file)
      if (!job) return
      job.cancelled = true
      job.controller.abort()
      jobs.delete(file)
    },
    cancelAll() {
      for (const file of [...jobs.keys()]) this.cancel(file)
    },
    dispose() {
      disposed = true
      for (const job of jobs.values()) {
        job.cancelled = true
        job.controller.abort()
      }
    },
    idle: () => queue.then(() => undefined)
  }
}

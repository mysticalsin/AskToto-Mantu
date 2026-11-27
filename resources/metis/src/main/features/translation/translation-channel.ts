/**
 * translation-channel.ts — the per-meeting live translation state machine (Métis 2.12 G73).
 *
 * A translation is bound to `(utteranceId, revision)`. The channel translates each applied final once and pushes it
 * only if that revision is still the latest final when the model answers, withdraws a delivered translation when its
 * line is corrected or retracted, and never touches the original transcript. Up to TRANSLATION_CONCURRENCY requests
 * run at once. When at least two finals are already waiting, the oldest lines share one numbered request (at most
 * TRANSLATION_MAX_BATCH, within TRANSLATION_MAX_SOURCE). A batch reply that is not one line per input is translated
 * again, one line at a time. Pure: the model call, the settings read and the pushes are injected. Logs are codes only;
 * meeting text never reaches `log`.
 */
import {
  TRANSLATION_MAX_SOURCE,
  type LiveTranslationTarget,
  type TranslationReset,
  type TranslationRetract,
  type TranslationSegment,
  type TranslationStatus
} from '@shared/live-translation'

export const TRANSLATION_MAX_PENDING = 32
export const TRANSLATION_CONCURRENCY = 2
export const TRANSLATION_MAX_BATCH = 4
const MAX_TRACKED_UTTERANCES = 4_096

export type TranslationLogCode = 'translation.unavailable' | 'translation.failed' | 'translation.stale_dropped'

export interface TranslationFrame {
  readonly processId: number
  readonly routingId: number
}

export interface TranslationScope {
  readonly tenantId: string
  readonly userId: string
  readonly sessionId: string
}

export interface TranslationUtterance {
  scope: TranslationScope
  utteranceId: string
  revision: number
  state: 'final' | 'retracted'
  text: string
  lang?: string
}

export type ActiveTranslationTarget = Exclude<LiveTranslationTarget, 'off'>

export interface TranslationSourceLine {
  utteranceId: string
  revision: number
  text: string
  lang?: string
}

export interface TranslateRequest {
  utteranceId: string
  revision: number
  text: string
  lang?: string
  target: ActiveTranslationTarget
  /** Set only when this call covers two or more finals. Absent on a single line. */
  lines?: readonly TranslationSourceLine[]
}

export interface TranslatedLine {
  text: string
  lowConfidence: boolean
}

export type TranslateOutcome =
  | { kind: 'ok'; text: string; lowConfidence: boolean }
  | { kind: 'lines'; lines: readonly TranslatedLine[] }
  | { kind: 'retry-lines' }
  | { kind: 'unavailable'; message: string }
  | { kind: 'failed' }

export interface TranslationPush {
  segment(frame: TranslationFrame, payload: TranslationSegment): void
  retract(frame: TranslationFrame, payload: TranslationRetract): void
  reset(frame: TranslationFrame, payload: TranslationReset): void
  status(frame: TranslationFrame, payload: TranslationStatus): void
}

export interface TranslationChannelDeps {
  /** The user's chosen target, read on every event so a change takes effect on the next final. */
  readTarget(): LiveTranslationTarget
  translate(request: TranslateRequest, signal: AbortSignal): Promise<TranslateOutcome>
  push: TranslationPush
  /** A code only. Never source text, translated text, prompts or model output. */
  log(code: TranslationLogCode): void
}

export interface TranslationChannels {
  onUtterance(frame: TranslationFrame, meetingStartedAt: number, utterance: TranslationUtterance): void
  closeMeeting(meetingStartedAt: number): void
  closeFrame(frameOwner: string): void
  closeAll(): void
}

interface Job {
  utteranceId: string
  revision: number
  text: string
  lang?: string
  epoch: number
  /** A line from a batch that did not parse. It must not be coalesced again. */
  alone?: boolean
}

interface Flight {
  controller: AbortController
  jobs: readonly Job[]
}

interface Channel {
  readonly frame: TranslationFrame
  readonly startedAt: number
  readonly scope: TranslationScope
  target: LiveTranslationTarget
  epoch: number
  closed: boolean
  unavailableNotified: boolean
  readonly latest: Map<string, { revision: number; state: 'final' | 'retracted' }>
  readonly delivered: Map<string, number>
  readonly pending: Map<string, Job>
  readonly inFlight: Set<Flight>
}

/** Numbered source for one coalesced request. Whitespace inside a line is flattened so one final stays one line. */
export function translationBatchTranscript(texts: readonly string[]): string {
  return texts.map((text, index) => `${index + 1}. ${text.replace(/\s+/g, ' ').trim()}`).join('\n')
}

function translationBatchFits(texts: readonly string[]): boolean {
  return (
    texts.length >= 2 &&
    texts.length <= TRANSLATION_MAX_BATCH &&
    translationBatchTranscript(texts).length <= TRANSLATION_MAX_SOURCE
  )
}

const sameScope = (a: TranslationScope, b: TranslationScope): boolean =>
  a.tenantId === b.tenantId && a.userId === b.userId && a.sessionId === b.sessionId

function bound<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key)
  map.set(key, value)
  while (map.size > MAX_TRACKED_UTTERANCES) {
    const oldest = map.keys().next()
    if (oldest.done) break
    map.delete(oldest.value)
  }
}

function takeOldest(channel: Channel): Job[] | null {
  for (const job of [...channel.pending.values()]) {
    if (job.epoch !== channel.epoch) channel.pending.delete(job.utteranceId)
  }
  if (channel.pending.size === 0) return null
  const queued = [...channel.pending.values()]
  const first = queued[0]
  let chosen: Job[]
  if (first.alone || queued.length < 2) {
    chosen = [first]
  } else {
    const batch: Job[] = []
    for (const job of queued) {
      if (job.alone || batch.length === TRANSLATION_MAX_BATCH) break
      const texts = [...batch.map((row) => row.text), job.text]
      if (batch.length >= 1 && !translationBatchFits(texts)) break
      batch.push(job)
    }
    chosen = batch.length >= 2 ? batch : [first]
  }
  for (const job of chosen) channel.pending.delete(job.utteranceId)
  return chosen
}

function requestFor(jobs: readonly Job[], target: ActiveTranslationTarget): TranslateRequest {
  const first = jobs[0]
  const base: TranslateRequest = {
    utteranceId: first.utteranceId,
    revision: first.revision,
    text: first.text,
    lang: first.lang,
    target
  }
  if (jobs.length < 2) return base
  return {
    ...base,
    lines: jobs.map((job) => ({
      utteranceId: job.utteranceId,
      revision: job.revision,
      text: job.text,
      lang: job.lang
    }))
  }
}

export function createTranslationChannels(deps: TranslationChannelDeps): TranslationChannels {
  const channels = new Map<number, Channel>()

  const safe = (fn: () => void): void => {
    try {
      fn()
    } catch {
      // a dead window or a throwing sink never reaches the transcript path
    }
  }

  const abortFlights = (channel: Channel): void => {
    for (const flight of channel.inFlight) flight.controller.abort()
    channel.inFlight.clear()
  }

  const close = (channel: Channel): void => {
    if (channel.closed) return
    channel.closed = true
    abortFlights(channel)
    channel.pending.clear()
    channel.latest.clear()
    channel.delivered.clear()
    if (channels.get(channel.startedAt) === channel) channels.delete(channel.startedAt)
  }

  const withdraw = (channel: Channel, utteranceId: string): void => {
    if (!channel.delivered.has(utteranceId)) return
    channel.delivered.delete(utteranceId)
    safe(() => deps.push.retract(channel.frame, { meetingStartedAt: channel.startedAt, utteranceIds: [utteranceId] }))
  }

  const stillCurrent = (channel: Channel, job: Job): boolean => {
    if (channel.closed || job.epoch !== channel.epoch) return false
    const latest = channel.latest.get(job.utteranceId)
    return latest?.revision === job.revision && latest.state === 'final'
  }

  const accept = (channel: Channel, job: Job, outcome: TranslateOutcome): void => {
    if (channel.closed) return
    const latest = channel.latest.get(job.utteranceId)
    if (job.epoch !== channel.epoch || latest?.revision !== job.revision || latest.state !== 'final') {
      deps.log('translation.stale_dropped')
      return
    }
    if (outcome.kind === 'ok') {
      const target = channel.target
      if (target === 'off') return
      bound(channel.delivered, job.utteranceId, job.revision)
      safe(() =>
        deps.push.segment(channel.frame, {
          meetingStartedAt: channel.startedAt,
          utteranceId: job.utteranceId,
          revision: job.revision,
          target,
          text: outcome.text,
          lowConfidence: outcome.lowConfidence
        })
      )
      return
    }
    if (outcome.kind === 'unavailable') {
      deps.log('translation.unavailable')
      if (channel.unavailableNotified) return
      channel.unavailableNotified = true
      safe(() =>
        deps.push.status(channel.frame, {
          meetingStartedAt: channel.startedAt,
          state: 'unavailable',
          message: outcome.message.slice(0, 300)
        })
      )
      return
    }
    deps.log('translation.failed')
  }

  const prependOwed = (channel: Channel, jobs: readonly Job[]): void => {
    const rest = [...channel.pending.entries()]
    channel.pending.clear()
    for (const job of jobs) {
      if (!stillCurrent(channel, job)) continue
      channel.pending.set(job.utteranceId, { ...job, alone: true })
    }
    for (const [id, job] of rest) {
      if (!channel.pending.has(id)) channel.pending.set(id, job)
    }
    while (channel.pending.size > TRANSLATION_MAX_PENDING) {
      const last = [...channel.pending.keys()].at(-1)
      if (last === undefined) break
      channel.pending.delete(last)
    }
  }

  const settle = (channel: Channel, flight: Flight, outcome: TranslateOutcome): void => {
    if (channel.closed) return
    const aborted = flight.controller.signal.aborted
    const staleEpoch = flight.jobs.some((job) => job.epoch !== channel.epoch)
    if (aborted || staleEpoch) {
      for (const job of flight.jobs) {
        if (!stillCurrent(channel, job)) deps.log('translation.stale_dropped')
      }
      return
    }
    if (flight.jobs.length > 1) {
      if (outcome.kind === 'lines' && outcome.lines.length === flight.jobs.length) {
        flight.jobs.forEach((job, index) => {
          const line = outcome.lines[index]
          accept(channel, job, { kind: 'ok', text: line.text, lowConfidence: line.lowConfidence })
        })
        return
      }
      if (outcome.kind === 'unavailable') {
        const live = flight.jobs.find((job) => stillCurrent(channel, job))
        if (live) accept(channel, live, outcome)
        for (const job of flight.jobs) {
          if (!stillCurrent(channel, job)) deps.log('translation.stale_dropped')
        }
        return
      }
      const owed: Job[] = []
      for (const job of flight.jobs) {
        if (stillCurrent(channel, job)) owed.push(job)
        else deps.log('translation.stale_dropped')
      }
      prependOwed(channel, owed)
      return
    }
    const job = flight.jobs[0]
    if (outcome.kind === 'lines' || outcome.kind === 'retry-lines') {
      accept(channel, job, { kind: 'failed' })
      return
    }
    accept(channel, job, outcome)
  }

  const pump = (channel: Channel): void => {
    if (channel.closed) return
    const target = channel.target
    if (target === 'off') return
    while (channel.inFlight.size < TRANSLATION_CONCURRENCY) {
      const jobs = takeOldest(channel)
      if (!jobs) return
      const controller = new AbortController()
      const flight: Flight = { controller, jobs }
      channel.inFlight.add(flight)
      let call: Promise<TranslateOutcome>
      try {
        call = deps.translate(requestFor(jobs, target), controller.signal)
      } catch {
        call = Promise.resolve({ kind: 'failed' })
      }
      void call
        .catch((): TranslateOutcome => ({ kind: 'failed' }))
        .then((outcome) => {
          channel.inFlight.delete(flight)
          settle(channel, flight, outcome)
          pump(channel)
        })
    }
  }

  const syncTarget = (channel: Channel, target: LiveTranslationTarget): void => {
    if (channel.target === target) return
    channel.target = target
    channel.epoch += 1
    channel.unavailableNotified = false
    abortFlights(channel)
    channel.pending.clear()
    channel.delivered.clear()
    safe(() => deps.push.reset(channel.frame, { meetingStartedAt: channel.startedAt, target }))
  }

  return {
    onUtterance(frame, meetingStartedAt, utterance) {
      const target = deps.readTarget()
      let channel = channels.get(meetingStartedAt)
      if (!channel) {
        if (target === 'off') return
        channel = {
          frame: { processId: frame.processId, routingId: frame.routingId },
          startedAt: meetingStartedAt,
          scope: utterance.scope,
          target,
          epoch: 1,
          closed: false,
          unavailableNotified: false,
          latest: new Map(),
          delivered: new Map(),
          pending: new Map(),
          inFlight: new Set()
        }
        channels.set(meetingStartedAt, channel)
      } else if (!sameScope(channel.scope, utterance.scope)) {
        return
      }
      syncTarget(channel, target)
      const id = utterance.utteranceId
      const known = channel.latest.get(id)
      if (utterance.state === 'final') {
        if (known && known.revision >= utterance.revision) return
        bound(channel.latest, id, { revision: utterance.revision, state: 'final' })
        withdraw(channel, id)
        if (channel.target === 'off') return
        channel.pending.delete(id)
        channel.pending.set(id, {
          utteranceId: id,
          revision: utterance.revision,
          text: utterance.text,
          lang: utterance.lang,
          epoch: channel.epoch
        })
        while (channel.pending.size > TRANSLATION_MAX_PENDING) {
          const oldest = channel.pending.keys().next()
          if (oldest.done) break
          channel.pending.delete(oldest.value)
        }
        pump(channel)
        return
      }
      if (known && known.revision >= utterance.revision && known.state === 'retracted') return
      bound(channel.latest, id, { revision: utterance.revision, state: 'retracted' })
      channel.pending.delete(id)
      withdraw(channel, id)
    },

    closeMeeting(meetingStartedAt) {
      const channel = channels.get(meetingStartedAt)
      if (channel) close(channel)
    },

    closeFrame(frameOwner) {
      for (const channel of [...channels.values()]) {
        if (`${channel.frame.processId}:${channel.frame.routingId}` === frameOwner) close(channel)
      }
    },

    closeAll() {
      for (const channel of [...channels.values()]) close(channel)
    }
  }
}

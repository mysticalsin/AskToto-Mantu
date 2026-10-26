// Section 5.1: one job = one meeting x one claim. State machine
//   queued -> launching -> joining -> in_meeting -> announced -> recording -> leaving -> done
// with side exits failed / fenced / objected / denied. Every I/O seam is injected, so the whole lifecycle runs on a
// virtual clock against the fake provider.

import { ActiveSpeakerTimeline, Diarizer } from '../pipeline/diarization'
import { Chunker } from '../pipeline/chunker'
import { buildAnnouncement, botDisplayName, isMetisBotName } from './announcement'
import { detectChatObjection } from './chat-filter'
import {
  HEARTBEAT_MS,
  JoinDeniedError,
  LOBBY_WAIT_MS,
  NOOP_METRICS,
  OBJECTION_MAX_REFUSALS,
  OBJECTION_RETRY_BASE_MS,
  OBJECTION_RETRY_MAX_MS,
  REANNOUNCE_MIN_MS
} from './types'
import type {
  AudioChunk,
  AuditSink,
  BotMetrics,
  BotState,
  Clock,
  JoinAdapter,
  LeaseClient,
  LeaseFence,
  LeaveReason,
  MeetingSession,
  ObjectionKind,
  Participant,
  Scheduler,
  Transcriber,
  WriteResult,
  Cancel
} from './types'

export interface BotRunnerConfig {
  meetingKey: string
  claimId: string
  joinUrl: string
  /** Host (or enrolled user) the bot takes notes for. Display name and announcement use it. */
  hostName: string
  lang: string
}
export interface BotRunnerDeps {
  clock: Clock
  scheduler: Scheduler
  lease: LeaseClient
  adapter: JoinAdapter
  transcriber: Transcriber
  audit: AuditSink
  config: BotRunnerConfig
  /** Content-free operational counters; defaults to a no-op. */
  metrics?: BotMetrics
}
export interface BotStats {
  acceptedFrames: number
  /** Frames seen while not recording (before announce, or while paused). Never chunked, never sent. */
  rejectedFrames: number
  /** Samples discarded from memory by a hard stop (objection, fenced, removal, pause). */
  droppedSamples: number
  chunksWritten: number
  announcements: number
  firstAcceptedAtMs: number | null
  announcedAtMs: number | null
  epochs: number[]
}
export interface BotOutcome {
  state: BotState
  reason: string
  stats: BotStats
  /**
   * True when the bot has left but its objection has not reached the Operator yet. The retry continues in the
   * background; the pod must `await runner.drain()` before it exits.
   */
  objectionPending: boolean
}

type Terminal = Extract<BotState, 'done' | 'failed' | 'fenced' | 'objected' | 'denied'>
type LeaseTail =
  | { kind: 'none' }
  | { kind: 'leave'; reason: LeaveReason }
  | { kind: 'objection'; objection: ObjectionKind }

export class BotRunner {
  private st: BotState = 'queued'
  private fence: LeaseFence | null = null
  private session: MeetingSession | null = null
  private readonly chunker = new Chunker()
  private readonly timeline = new ActiveSpeakerTimeline()
  private readonly diarizer = new Diarizer(this.timeline)
  private readonly announcementText: string
  private readonly stats: BotStats = {
    acceptedFrames: 0,
    rejectedFrames: 0,
    droppedSamples: 0,
    chunksWritten: 0,
    announcements: 0,
    firstAcceptedAtMs: null,
    announcedAtMs: null,
    epochs: []
  }

  private accepting = false
  private aborted = false
  private finishing = false
  private paused = false
  private generation = 0
  private seq = 0
  private lastHeartbeatOkAt = 0
  private heartbeatInFlight = false
  private lastAnnounceAt = -Infinity
  private reannounceTimer: Cancel | null = null
  private readonly known = new Set<string>()
  private readonly lobbyAbort = new AbortController()
  private cancelHeartbeat: Cancel | null = null
  private unsubs: (() => void)[] = []
  private queue: Promise<void> = Promise.resolve()
  private loopDone: Promise<void> = Promise.resolve()
  private resolveOutcome: (o: BotOutcome) => void = () => {}
  private readonly outcome: Promise<BotOutcome>
  private readonly metrics: BotMetrics
  private startedAt = 0
  /** Set the instant an objection is seen; nothing is written to the Operator for this claim except the objection. */
  private objected = false
  private pendingObjection: { fence: LeaseFence; kind: ObjectionKind; attempts: number; refusals: number } | null = null
  private resolveDrain: (delivered: boolean) => void = () => {}
  private readonly drained = new Promise<boolean>((r) => {
    this.resolveDrain = r
  })

  constructor(private readonly d: BotRunnerDeps) {
    this.announcementText = buildAnnouncement(d.config.lang, d.config.hostName)
    this.metrics = d.metrics ?? NOOP_METRICS
    this.outcome = new Promise((r) => {
      this.resolveOutcome = r
    })
  }

  get state(): BotState {
    return this.st
  }
  get currentEpoch(): number | null {
    return this.fence?.epoch ?? null
  }
  get snapshot(): BotStats {
    return { ...this.stats, epochs: [...this.stats.epochs] }
  }
  /** True from the moment a participant objected or the host removed the bot. */
  get hasObjected(): boolean {
    return this.objected
  }
  /** True while an objection waits for a 2xx from the Operator. */
  get objectionPending(): boolean {
    return this.pendingObjection !== null
  }

  /**
   * Resolves once there is nothing left to deliver: immediately when the bot never objected, otherwise after the
   * Operator accepted the objection (true) or refused it for good (false). A pod calls this before it exits.
   */
  async drain(): Promise<boolean> {
    await this.outcome
    return this.objected ? this.drained : true
  }

  /** Starts the job. Resolves when the bot reaches a terminal state. Safe to call once. */
  run(): Promise<BotOutcome> {
    void this.start()
    return this.outcome
  }

  // ---- lifecycle --------------------------------------------------------------------------------------

  private async start(): Promise<void> {
    const { config, adapter, lease, scheduler, clock } = this.d
    this.startedAt = clock.now()
    this.setState('launching')
    if (!adapter.matches(config.joinUrl)) return this.finish('failed', 'unsupported_url', { kind: 'none' })

    const acq = await lease.acquire({ meetingKey: config.meetingKey, claimId: config.claimId })
    if (!acq.ok) {
      if (acq.reason === 'objected') return this.finish('objected', 'meeting_objected', { kind: 'none' })
      if (acq.reason === 'ended') return this.finish('done', 'meeting_already_ended', { kind: 'none' })
      return this.finish('failed', `acquire_${acq.reason}`, { kind: 'none' })
    }
    this.fence = { meetingKey: config.meetingKey, claimId: config.claimId, epoch: acq.epoch }
    this.stats.epochs.push(acq.epoch)
    this.lastHeartbeatOkAt = clock.now()
    this.audit('acquire', { epoch: acq.epoch })
    if (acq.epoch > 1) this.metrics.count('failover') // we took over from an earlier holder
    // The lobby wait (up to 10 min) outlives the 30 s lease TTL, so heartbeats start before joining.
    this.cancelHeartbeat = scheduler.setInterval(() => void this.heartbeatTick(), HEARTBEAT_MS)

    this.setState('joining')
    let lobbyExpired = false
    const lobbyTimer = scheduler.setTimeout(() => {
      lobbyExpired = true
      this.lobbyAbort.abort()
    }, LOBBY_WAIT_MS)
    let session: MeetingSession
    try {
      session = await adapter.join({
        joinUrl: config.joinUrl,
        displayName: botDisplayName(config.hostName),
        signal: this.lobbyAbort.signal
      })
    } catch (e) {
      lobbyTimer()
      if (this.finishing) return
      if (e instanceof JoinDeniedError) return this.finish('denied', 'lobby_denied', { kind: 'leave', reason: 'bot_error' })
      if (lobbyExpired) return this.finish('denied', 'lobby_timeout', { kind: 'leave', reason: 'bot_error' })
      return this.finish('failed', 'join_error', { kind: 'leave', reason: 'bot_error' })
    }
    lobbyTimer()
    this.metrics.timing('join_latency_ms', Math.max(0, clock.now() - this.startedAt))
    this.session = session
    if (this.finishing) {
      await session.leave('stopped_while_joining')
      return
    }

    this.setState('in_meeting')
    this.diarizer.setRoster(session.roster())
    this.unsubs.push(
      session.onChat((m) => this.onChat(m.fromId, m.text)),
      session.onRoster((r) => this.onRoster(r)),
      session.onActiveSpeaker((id, at) => this.timeline.mark(id, at))
    )
    void session.ended().then((end) => this.onEnded(end))
    this.loopDone = this.frameLoop(session)

    const lg = await this.guard(() => this.d.lease.closeGap(this.fence as LeaseFence, this.d.clock.now()))
    if (lg === 'stopped') return

    // Announce-then-record, with camera and mic verified off first.
    const media = session.mediaState()
    if (media.cameraOn || media.micOn) {
      this.audit('media_not_off', { camera: media.cameraOn, mic: media.micOn })
      return this.finish('failed', 'media_not_off', { kind: 'leave', reason: 'bot_error' })
    }
    for (const p of session.roster()) this.known.add(p.id)
    try {
      await session.sendChat(this.announcementText)
    } catch {
      if (this.finishing) return
      return this.finish('failed', 'announce_failed', { kind: 'leave', reason: 'bot_error' })
    }
    if (this.finishing) return
    this.lastAnnounceAt = clock.now()
    this.stats.announcements++
    this.stats.announcedAtMs = clock.now()
    this.audit('announce', { n: this.stats.announcements })
    this.setState('announced')
    this.accepting = true
    this.setState('recording')
    this.onRoster(session.roster()) // anyone who arrived during the announce latency gets the notice too
  }

  /** Runs a lease call; a `fenced` answer stops the bot. Returns 'stopped' when the bot is no longer running. */
  private async guard(call: () => Promise<WriteResult>): Promise<'ok' | 'stopped'> {
    const res = await call()
    if (this.finishing) return 'stopped'
    if (!res.ok && res.reason === 'fenced') {
      void this.stopFenced()
      return 'stopped'
    }
    return 'ok'
  }

  // ---- frames and chunks ------------------------------------------------------------------------------

  private async frameLoop(session: MeetingSession): Promise<void> {
    for await (const frame of session.audio()) {
      if (this.aborted) break
      if (!this.accepting || this.paused) {
        this.stats.rejectedFrames++
        continue
      }
      this.stats.acceptedFrames++
      this.stats.firstAcceptedAtMs ??= frame.atMs
      for (const chunk of this.chunker.push(frame)) this.enqueue(chunk)
    }
  }

  private enqueue(chunk: AudioChunk): void {
    const gen = this.generation
    this.queue = this.queue.then(() => this.process(chunk, gen)).catch(() => {})
  }

  private async process(chunk: AudioChunk, gen: number): Promise<void> {
    const stale = (): boolean => this.aborted || gen !== this.generation || this.paused
    if (stale() || !this.fence) return
    let text: string
    try {
      text = await this.d.transcriber.transcribe(chunk)
    } catch {
      this.audit('transcribe_failed')
      return
    }
    if (stale() || !this.fence || !text.trim()) return
    const speaker = this.diarizer.speakerFor(chunk.speakerId, chunk.startMs, chunk.endMs)
    const seq = this.seq++
    const res = await this.d.lease.appendChunk(this.fence, {
      seq,
      speaker,
      startMs: chunk.startMs,
      endMs: chunk.endMs,
      text: text.trim()
    })
    if (res.ok) this.stats.chunksWritten++
    else if (res.reason === 'fenced') void this.stopFenced()
    else this.audit('chunk_write_failed', { reason: res.reason })
  }

  // ---- participants, chat -----------------------------------------------------------------------------

  private onChat(fromId: string, text: string): void {
    if (this.finishing || !this.session) return
    const sender = this.session.roster().find((p) => p.id === fromId)
    // Another Métis bot's announcement contains the stop phrase and must never count (see chat-filter.ts).
    const hit = detectChatObjection(sender, text)
    if (!hit) return
    // Synchronous from here to the first await: nothing more is accepted after this line runs.
    this.objected = true
    this.metrics.count('objection', 'chat')
    this.audit('objection', { lang: hit.lang })
    void this.finish('objected', 'participant_objected', { kind: 'objection', objection: 'chat' })
  }

  private onRoster(roster: Participant[]): void {
    if (this.finishing) return
    this.diarizer.setRoster(roster)
    if (this.st !== 'recording') return
    const fresh = roster.filter((p) => !p.isBot && !isMetisBotName(p.name) && !this.known.has(p.id))
    if (fresh.length === 0) return
    for (const p of fresh) this.known.add(p.id)
    const wait = this.lastAnnounceAt + REANNOUNCE_MIN_MS - this.d.clock.now()
    if (wait <= 0) void this.reannounce()
    else if (!this.reannounceTimer) {
      this.reannounceTimer = this.d.scheduler.setTimeout(() => {
        this.reannounceTimer = null
        void this.reannounce()
      }, wait)
    }
  }

  private async reannounce(): Promise<void> {
    if (this.finishing || !this.session) return
    this.lastAnnounceAt = this.d.clock.now()
    try {
      await this.session.sendChat(this.announcementText)
      this.stats.announcements++
      this.audit('reannounce', { n: this.stats.announcements })
    } catch {
      this.audit('reannounce_failed')
    }
  }

  private onEnded(end: { kind: string; reason?: string }): void {
    if (this.finishing) return
    if (end.kind === 'ended') void this.finish('done', 'meeting_ended', { kind: 'leave', reason: 'meeting_ended' }, true)
    else if (end.kind === 'removed_by_host') {
      this.objected = true
      this.metrics.count('objection', 'removed_by_host')
      this.audit('removed_by_host')
      void this.finish('objected', 'removed_by_host', { kind: 'objection', objection: 'removed_by_host' })
    } else if (end.kind === 'denied') void this.finish('denied', 'lobby_denied', { kind: 'leave', reason: 'bot_error' })
    else void this.finish('failed', 'session_error', { kind: 'leave', reason: 'bot_error' })
  }

  // ---- heartbeat, pause, re-acquire -------------------------------------------------------------------

  private async heartbeatTick(): Promise<void> {
    if (this.finishing || !this.fence) return
    const now = this.d.clock.now()
    if (!this.paused && now - this.lastHeartbeatOkAt >= 2 * HEARTBEAT_MS) this.pause()
    if (this.heartbeatInFlight) return
    this.heartbeatInFlight = true
    try {
      if (this.paused) return await this.reacquire()
      const res = await this.d.lease.heartbeat(this.fence)
      if (this.finishing) return
      if (res.ok) {
        this.lastHeartbeatOkAt = this.d.clock.now()
        if (res.leave) await this.finish('done', 'asked_to_leave', { kind: 'leave', reason: res.leave })
      } else if (res.reason === 'fenced') await this.stopFenced()
      else {
        this.metrics.count('heartbeat_missed', res.reason)
        this.audit('heartbeat_missed', { reason: res.reason })
      }
    } finally {
      this.heartbeatInFlight = false
    }
  }

  /** 2 x HEARTBEAT_MS without a 2xx: stop recording, drop what is buffered, and re-acquire before writing again. */
  private pause(): void {
    this.paused = true
    this.generation++
    this.stats.droppedSamples += this.chunker.drop()
    this.metrics.count('recording_paused')
    this.audit('recording_paused')
  }

  private async reacquire(): Promise<void> {
    const { config, lease } = this.d
    const res = await lease.acquire({ meetingKey: config.meetingKey, claimId: config.claimId })
    if (this.finishing) return
    if (!res.ok) {
      if (res.reason === 'unavailable') return
      if (res.reason === 'objected') return this.finish('objected', 'meeting_objected', { kind: 'none' })
      if (res.reason === 'ended') return this.finish('done', 'meeting_ended', { kind: 'none' })
      // standby / disabled: someone else holds the lease (or the kill switch is on). Stand down.
      return this.stopFenced()
    }
    this.fence = { meetingKey: config.meetingKey, claimId: config.claimId, epoch: res.epoch }
    this.stats.epochs.push(res.epoch)
    this.seq = 0
    this.metrics.count('failover') // a new epoch for this claim: someone else held the lease, or it lapsed, in between
    this.lastHeartbeatOkAt = this.d.clock.now()
    const closed = await lease.closeGap(this.fence, this.d.clock.now())
    if (this.finishing) return
    if (!closed.ok && closed.reason === 'fenced') return this.stopFenced()
    this.paused = false
    this.audit('recording_resumed', { epoch: res.epoch })
  }

  private stopFenced(): Promise<void> {
    this.audit('fenced')
    return this.finish('fenced', 'fenced', { kind: 'none' })
  }

  // ---- termination ------------------------------------------------------------------------------------

  /**
   * First caller wins. The synchronous prefix (before the first await) stops acceptance and, for every exit but a
   * normal end, drops buffers. `flush` is true only for a normal meeting end.
   */
  private async finish(final: Terminal, reason: string, tail: LeaseTail, flush = false): Promise<void> {
    if (this.finishing) return
    this.finishing = true
    this.accepting = false
    this.generation += flush ? 0 : 1
    if (!flush) {
      this.aborted = true
      this.stats.droppedSamples += this.chunker.drop()
    }
    this.cancelHeartbeat?.()
    this.reannounceTimer?.()
    this.lobbyAbort.abort()
    for (const u of this.unsubs) u()
    this.unsubs = []
    this.setState('leaving')

    if (flush) {
      await Promise.race([this.loopDone, new Promise<void>((r) => this.d.scheduler.setTimeout(r, 2_000))])
      for (const c of this.chunker.flush()) this.enqueue(c)
      await this.queue
      this.aborted = true
    }
    const fence = this.fence
    let outcomeFinal = final
    let outcomeReason = reason
    if (tail.kind === 'objection') {
      // Leave the meeting NOW; the objection is delivered alongside and, if the Operator is unreachable or this bot was
      // just fenced, keeps being retried after the bot is gone.
      const leaving = this.leaveSession(reason)
      let delivered = false
      if (fence) {
        this.pendingObjection = { fence, kind: tail.objection, attempts: 0, refusals: 0 }
        delivered = await this.tryObjection()
      } else this.resolveDrain(false)
      await leaving
      this.audit('leave', { reason: outcomeReason })
      this.setState(outcomeFinal)
      this.resolveOutcome({ state: outcomeFinal, reason: outcomeReason, stats: this.snapshot, objectionPending: !delivered && this.pendingObjection !== null })
      if (!delivered && this.pendingObjection) this.scheduleObjectionRetry()
      return
    }
    if (fence && tail.kind === 'leave') {
      const res = await this.d.lease.leave(fence, tail.reason)
      if (!res.ok && res.reason === 'fenced' && final === 'done') {
        outcomeFinal = 'fenced'
        outcomeReason = 'fenced_on_leave'
      }
    }
    await this.leaveSession(reason)
    this.audit('leave', { reason: outcomeReason })
    this.setState(outcomeFinal)
    this.resolveOutcome({ state: outcomeFinal, reason: outcomeReason, stats: this.snapshot, objectionPending: false })
  }

  private async leaveSession(reason: string): Promise<void> {
    try {
      await this.session?.leave(reason)
    } catch {
      this.audit('leave_failed')
    }
  }

  // ---- objection delivery -----------------------------------------------------------------------------

  /** One attempt. True when the Operator accepted (2xx) or the objection was given up as undeliverable. */
  private async tryObjection(): Promise<boolean> {
    const p = this.pendingObjection
    if (!p) return true
    p.attempts++
    let res: WriteResult
    try {
      res = await this.d.lease.objection(p.fence, p.kind)
    } catch {
      res = { ok: false, reason: 'unavailable' }
    }
    if (res.ok) {
      this.pendingObjection = null
      this.metrics.count('objection_delivered')
      this.audit('objection_delivered', { attempts: p.attempts })
      this.resolveDrain(true)
      return true
    }
    this.metrics.count('objection_retry', res.reason)
    this.audit('objection_retry', { reason: res.reason, attempt: p.attempts })
    if (res.reason === 'refused' && ++p.refusals >= OBJECTION_MAX_REFUSALS) {
      // A permanent refusal (unknown claim, bad token): retrying forever cannot help. Report it, loudly, and stop.
      this.pendingObjection = null
      this.metrics.count('objection_undeliverable')
      this.audit('objection_undeliverable', { attempts: p.attempts })
      this.resolveDrain(false)
      return true
    }
    return false
  }

  private scheduleObjectionRetry(): void {
    const p = this.pendingObjection
    if (!p) return
    const delay = Math.min(OBJECTION_RETRY_MAX_MS, OBJECTION_RETRY_BASE_MS * 2 ** Math.min(p.attempts - 1, 16))
    this.d.scheduler.setTimeout(() => {
      void this.tryObjection().then((done) => {
        if (!done) this.scheduleObjectionRetry()
      })
    }, delay)
  }

  // ---- helpers ----------------------------------------------------------------------------------------

  private setState(to: BotState): void {
    const from = this.st
    this.st = to
    if (from !== to) this.audit('state', { from, to })
  }

  private audit(event: string, detail?: Record<string, string | number | boolean>): void {
    const { config, clock, audit } = this.d
    audit.record({ at: clock.now(), meetingKey: config.meetingKey, claimId: config.claimId, event, detail })
  }
}

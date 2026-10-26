// CAP-41 port interfaces. Section 5.2 of the design is reproduced exactly; the lease, transcription,
// clock and audit ports below it are the seams the bot core talks through. Nothing here performs I/O.

export type Provider = 'meet' | 'teams' | 'zoom'
export interface Participant {
  id: string
  name: string
  isHost: boolean
  /**
   * Adapter contract: true for every automated participant the provider can identify, and ALWAYS true for a Métis bot
   * (ours or another organisation's). The runner also recognises a Métis bot by its display name and its announcement
   * text, so a provider that cannot flag bots stays safe, but a flag is the first line of defence.
   */
  isBot: boolean
}
export interface AudioFrame {
  atMs: number
  speakerId: string | null
  pcm16: Int16Array
  sampleRate: 16000
}
export interface ChatMessage {
  atMs: number
  fromId: string
  text: string
}
export type SessionEnd =
  | { kind: 'ended' }
  | { kind: 'removed_by_host' }
  | { kind: 'denied' }
  | { kind: 'error'; reason: string }

export interface JoinRequest {
  joinUrl: string
  displayName: string
  signal: AbortSignal
}
export interface MeetingSession {
  roster(): Participant[]
  onRoster(cb: (r: Participant[]) => void): () => void
  onChat(cb: (m: ChatMessage) => void): () => void
  onActiveSpeaker(cb: (participantId: string | null, atMs: number) => void): () => void
  audio(): AsyncIterable<AudioFrame>
  sendChat(text: string): Promise<void>
  mediaState(): { cameraOn: boolean; micOn: boolean }
  ended(): Promise<SessionEnd>
  leave(reason: string): Promise<void>
}
export interface JoinAdapter {
  provider: Provider
  matches(joinUrl: string): boolean
  join(req: JoinRequest): Promise<MeetingSession>
}

// ---- Lease port (the Operator, behind a seam) -------------------------------------------------------------

/** Fencing identity. Every write after acquire carries it; the Operator answers `fenced` when stale. */
export interface LeaseFence {
  meetingKey: string
  claimId: string
  epoch: number
}
export interface TranscriptChunk {
  seq: number
  speaker: string | null
  startMs: number
  endMs: number
  text: string
}
export type ObjectionKind = 'chat' | 'removed_by_host'

export type AcquireResult =
  | {
      ok: true
      epoch: number
      leaseExpiresAt: number
      /** Carried by the HTTP client from the Operator's answer; the dispatcher normally supplies both up front. */
      joinUrl?: string | null
      botName?: string | null
    }
  | { ok: false; reason: 'standby' | 'objected' | 'ended' | 'disabled' | 'unavailable' }
/** `fenced` is definitive (stop and leave). `unavailable` is a transport failure (counts as a missed beat). */
export type WriteResult =
  | { ok: true; leave?: 'kill_switch' | 'org_disabled' }
  | { ok: false; reason: 'fenced' | 'refused' | 'unavailable' }

/** Exactly the reasons the Operator's `/v1/meeting-bot/leave` route accepts. Finer detail stays in the audit trail. */
export type LeaveReason = 'meeting_ended' | 'kill_switch' | 'org_disabled' | 'bot_error'

export interface LeaseClient {
  acquire(req: { meetingKey: string; claimId: string }): Promise<AcquireResult>
  heartbeat(fence: LeaseFence): Promise<WriteResult>
  appendChunk(fence: LeaseFence, chunk: TranscriptChunk): Promise<WriteResult>
  /**
   * Contract with the Operator: accepted from a valid bot token for ANY claim of the session, even when fenced, and
   * idempotent (a repeat is `ok`). `fenced` is therefore not expected; the runner retries it like `unavailable`.
   */
  objection(fence: LeaseFence, kind: ObjectionKind): Promise<WriteResult>
  leave(fence: LeaseFence, reason: LeaveReason): Promise<WriteResult>
  /** Closes the open failover gap (if any) at `atMs`. Idempotent. */
  closeGap(fence: LeaseFence, atMs: number): Promise<WriteResult>
}

// ---- Speech, clock, audit ---------------------------------------------------------------------------------

/** One 5 s window of PCM from a single stream (one speaker, or the mixed stream when speakerId is null). */
export interface AudioChunk {
  streamKey: string
  speakerId: string | null
  startMs: number
  endMs: number
  pcm16: Int16Array
}
/** The speech path (Operator speech relay in production). Returns plain text; no names, no ids. */
export interface Transcriber {
  transcribe(chunk: AudioChunk, signal?: AbortSignal): Promise<string>
}

export type Cancel = () => void
export interface Clock {
  now(): number
}
export interface Scheduler {
  setTimeout(fn: () => void, ms: number): Cancel
  setInterval(fn: () => void, ms: number): Cancel
}

export type BotState =
  | 'queued'
  | 'launching'
  | 'joining'
  | 'in_meeting'
  | 'announced'
  | 'recording'
  | 'leaving'
  | 'done'
  | 'failed'
  | 'fenced'
  | 'objected'
  | 'denied'

/** Content-free audit record: states, reasons from a closed vocabulary, counts. Never text, names or URLs. */
export interface AuditEvent {
  at: number
  meetingKey: string
  claimId: string
  event: string
  detail?: Record<string, string | number | boolean>
}
export interface AuditSink {
  record(e: AuditEvent): void
}

// ---- Metrics port -----------------------------------------------------------------------------------------------------

/** Closed vocabulary. Nothing here can carry a name, a meeting key, a claim id, a URL or any text. */
export type BotCounter =
  | 'failover'
  | 'heartbeat_missed'
  | 'recording_paused'
  | 'objection'
  | 'objection_retry'
  | 'objection_delivered'
  | 'objection_undeliverable'
export type BotTiming = 'join_latency_ms'
export type MetricLabel = 'chat' | 'removed_by_host' | 'unavailable' | 'fenced' | 'refused'
/** Content-free operational signals. Production wires the Operator's metrics path; the default is a no-op. */
export interface BotMetrics {
  count(name: BotCounter, label?: MetricLabel): void
  timing(name: BotTiming, ms: number): void
}
export const NOOP_METRICS: BotMetrics = { count() {}, timing() {} }

export const HEARTBEAT_MS = 10_000
export const LEASE_TTL_MS = 30_000
export const LOBBY_WAIT_MS = 10 * 60_000
export const REANNOUNCE_MIN_MS = 60_000
export const CHUNK_MS = 5_000
/** Objection delivery retries with capped exponential backoff: 1 s, 2 s, 4 s ... 30 s. */
export const OBJECTION_RETRY_BASE_MS = 1_000
export const OBJECTION_RETRY_MAX_MS = 30_000
/** A permanent refusal (4xx other than fenced) is retried this many times, then reported as undeliverable. */
export const OBJECTION_MAX_REFUSALS = 5

/** Thrown by an adapter's join() when the host refuses entry. Any other rejection is a launch/join failure. */
export class JoinDeniedError extends Error {
  constructor(message = 'join denied') {
    super(message)
    this.name = 'JoinDeniedError'
  }
}

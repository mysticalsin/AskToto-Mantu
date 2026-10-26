// CAP-41 port interfaces. Section 5.2 of the design is reproduced exactly; the lease, transcription,
// clock and audit ports below it are the seams the bot core talks through. Nothing here performs I/O.

export type Provider = 'meet' | 'teams' | 'zoom'
export interface Participant {
  id: string
  name: string
  isHost: boolean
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
  | { ok: true; epoch: number; leaseExpiresAt: number }
  | { ok: false; reason: 'standby' | 'objected' | 'ended' | 'disabled' | 'unavailable' }
/** `fenced` is definitive (stop and leave). `unavailable` is a transport failure (counts as a missed beat). */
export type WriteResult =
  | { ok: true; leave?: boolean }
  | { ok: false; reason: 'fenced' | 'refused' | 'unavailable' }

export interface LeaseClient {
  acquire(req: { meetingKey: string; claimId: string }): Promise<AcquireResult>
  heartbeat(fence: LeaseFence): Promise<WriteResult>
  appendChunk(fence: LeaseFence, chunk: TranscriptChunk): Promise<WriteResult>
  objection(fence: LeaseFence, kind: ObjectionKind): Promise<WriteResult>
  leave(fence: LeaseFence, reason: string): Promise<WriteResult>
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

export const HEARTBEAT_MS = 10_000
export const LEASE_TTL_MS = 30_000
export const LOBBY_WAIT_MS = 10 * 60_000
export const REANNOUNCE_MIN_MS = 60_000
export const CHUNK_MS = 5_000

/** Thrown by an adapter's join() when the host refuses entry. Any other rejection is a launch/join failure. */
export class JoinDeniedError extends Error {
  constructor(message = 'join denied') {
    super(message)
    this.name = 'JoinDeniedError'
  }
}

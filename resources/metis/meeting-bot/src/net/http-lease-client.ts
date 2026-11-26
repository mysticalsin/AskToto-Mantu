// The production LeaseClient: the bot pod talking to the Operator's /v1/meeting-bot/* routes over fetch. The wire shapes
// are those of operator/src/routes/meeting-bot.ts (zod strict bodies): the per-claim bearer token, `claimId` in every
// body, `epoch` on every fenced write, the leave reasons the route's enum accepts and the objection kinds it accepts.
// The bot's own vocabulary (BotRunner reasons, `removed_by_host`) is mapped here and nowhere else. Nothing is logged;
// the token, the join URL and transcript text never leave the request.
import type {
  AcquireResult,
  LeaseClient,
  LeaseFence,
  LeaveReason,
  ObjectionKind,
  TranscriptChunk,
  WriteResult
} from '../core/types'

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>
export type TokenSource = string | (() => string | Promise<string>)

export interface HttpLeaseClientOptions {
  /** Operator origin, e.g. `https://operator.example.test`. No trailing path. */
  baseUrl: string
  /** The claim's bearer token (minted by the dispatcher), or a function that returns a fresh one per call. */
  token: TokenSource
  /** The region this pod runs in; declared at acquire, and the Operator refuses a session of another region (`region_mismatch`). */
  region: 'eu' | 'us'
  fetch?: FetchLike
  /** Per-request timeout; a timeout is a transport failure (`unavailable`). Default 8 s, under the 10 s heartbeat. */
  timeoutMs?: number
}

/** `kind` values the route's Objection schema accepts. */
const OBJECTION_WIRE: Record<ObjectionKind, 'chat' | 'host_removed'> = { chat: 'chat', removed_by_host: 'host_removed' }
const LEAVE_WIRE: readonly LeaveReason[] = ['meeting_ended', 'kill_switch', 'org_disabled', 'bot_error']

interface Answer {
  status: number
  body: Record<string, unknown> | null
}

/** Summary the bot posts once the session has ended. Mirrors the route's Summary schema (minus claimId/epoch). */
export interface SummaryBody {
  title: string
  notes: {
    overview: string
    keyPoints: { topic: string; speaker: string | null; text: string }[]
    actionItems: { text: string; owner: string | null }[]
  }
  markdown: string
}
export type SummaryResult =
  | { ok: true; recipients: number; queued: number; alreadyQueued: number }
  | { ok: false; reason: 'not_final_holder' | 'refused' | 'unavailable'; detail?: string }

export class HttpLeaseClient implements LeaseClient {
  private readonly doFetch: FetchLike
  private readonly base: string
  private readonly timeoutMs: number

  constructor(private readonly o: HttpLeaseClientOptions) {
    this.doFetch = o.fetch ?? ((input, init) => fetch(input, init))
    this.base = `${o.baseUrl.replace(/\/+$/, '')}/v1/meeting-bot/`
    this.timeoutMs = o.timeoutMs ?? 8_000
  }

  /** POST one action. Returns null on any transport failure (network, timeout). Never throws. */
  private async post(action: string, body: Record<string, unknown>): Promise<Answer | null> {
    try {
      const token = typeof this.o.token === 'function' ? await this.o.token() : this.o.token
      const res = await this.doFetch(`${this.base}${action}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
        redirect: 'manual',
        signal: AbortSignal.timeout(this.timeoutMs)
      })
      let parsed: unknown = null
      try {
        parsed = await res.json()
      } catch {
        parsed = null
      }
      return { status: res.status, body: parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null }
    } catch {
      return null
    }
  }

  /** Shared mapping for every fenced write: 2xx ok, 409 fenced, 429/5xx/transport unavailable, other 4xx refused. */
  private write(a: Answer | null): WriteResult {
    if (!a) return { ok: false, reason: 'unavailable' }
    if (a.status >= 200 && a.status < 300 && a.body?.ok !== false) return { ok: true }
    if (a.status === 409) return { ok: false, reason: 'fenced' }
    if (a.status === 429 || a.status >= 500) return { ok: false, reason: 'unavailable' }
    return { ok: false, reason: 'refused' }
  }

  async acquire(req: { meetingKey: string; claimId: string }): Promise<AcquireResult> {
    const a = await this.post('acquire', { claimId: req.claimId, region: this.o.region })
    if (!a) return { ok: false, reason: 'unavailable' }
    const b = a.body ?? {}
    if (a.status === 200 && b.ok === true && typeof b.epoch === 'number' && typeof b.leaseExpiresAt === 'number') {
      return {
        ok: true,
        epoch: b.epoch,
        leaseExpiresAt: b.leaseExpiresAt,
        joinUrl: typeof b.joinUrl === 'string' ? b.joinUrl : null,
        botName: typeof b.botName === 'string' ? b.botName : null
      }
    }
    switch (b.reason) {
      case 'meeting_objected':
        return { ok: false, reason: 'objected' }
      case 'session_closed':
        return { ok: false, reason: 'ended' }
      case 'kill_switch':
      case 'org_disabled':
      case 'quota':
        return { ok: false, reason: 'disabled' }
      case 'claim_inactive':
      case 'not_top_ranked':
      case 'lease_held':
      case 'raced':
        return { ok: false, reason: 'standby' }
      case 'region_mismatch':
        return { ok: false, reason: 'disabled' } // this pod may never serve the session: not a lease race, never retried
      default:
        return { ok: false, reason: 'unavailable' } // unknown claim, bad token, 5xx, 429: not an answer about the lease
    }
  }

  async heartbeat(f: LeaseFence): Promise<WriteResult> {
    const a = await this.post('heartbeat', { claimId: f.claimId, epoch: f.epoch })
    const r = this.write(a)
    if (!r.ok) return r
    const leave = a?.body?.leave
    return leave === 'kill_switch' || leave === 'org_disabled' ? { ok: true, leave } : { ok: true }
  }

  async appendChunk(f: LeaseFence, c: TranscriptChunk): Promise<WriteResult> {
    const startMs = Math.max(0, Math.round(c.startMs))
    return this.write(
      await this.post('chunks', {
        claimId: f.claimId,
        epoch: f.epoch,
        seq: c.seq,
        ...(c.speaker === null ? {} : { speaker: c.speaker }),
        startMs,
        endMs: Math.max(startMs, Math.round(c.endMs)),
        text: c.text
      })
    )
  }

  /** The bot reached the meeting: the route is `in-meeting`; `atMs` is not sent (the Operator uses its own clock). */
  async closeGap(f: LeaseFence, _atMs?: number): Promise<WriteResult> {
    return this.write(await this.post('in-meeting', { claimId: f.claimId, epoch: f.epoch }))
  }

  async objection(f: LeaseFence, kind: ObjectionKind): Promise<WriteResult> {
    return this.write(await this.post('objection', { claimId: f.claimId, epoch: f.epoch, kind: OBJECTION_WIRE[kind] }))
  }

  async leave(f: LeaseFence, reason: LeaveReason): Promise<WriteResult> {
    const wire: LeaveReason = LEAVE_WIRE.includes(reason) ? reason : 'bot_error'
    return this.write(await this.post('leave', { claimId: f.claimId, epoch: f.epoch, reason: wire }))
  }

  /** Posted by the final holder after the session ended; the Operator builds one package per enrolled recipient. */
  async postSummary(f: LeaseFence, summary: SummaryBody): Promise<SummaryResult> {
    const a = await this.post('summary', { claimId: f.claimId, epoch: f.epoch, ...summary })
    if (!a) return { ok: false, reason: 'unavailable' }
    const b = a.body ?? {}
    if (a.status === 200 && b.ok === true) {
      return {
        ok: true,
        recipients: Number(b.recipients ?? 0),
        queued: Number(b.queued ?? 0),
        alreadyQueued: Number(b.alreadyQueued ?? 0)
      }
    }
    if (a.status === 403 && b.reason === 'not_final_holder') return { ok: false, reason: 'not_final_holder' }
    if (a.status === 429 || a.status >= 500) return { ok: false, reason: 'unavailable' }
    return { ok: false, reason: 'refused', detail: typeof b.reason === 'string' ? b.reason : typeof b.error === 'string' ? b.error : undefined }
  }
}

// Test support: a LeaseClient over the REAL claim/lease functions (operator/src/meeting-claims*) and the node:sqlite D1
// kit. The mapping from Operator answers to the bot's port is the contract the future HTTP routes must honour:
//   fenced               -> { ok: false, reason: 'fenced' }
//   thrown / partitioned -> 'unavailable'
//   acquire refusals     -> standby | objected | ended | disabled
//   kill switch          -> heartbeat { ok: true, leave: true } (and the leave is recorded with its real reason)
import type { D1DatabaseLike } from '../../../../operator/src/d1'
import {
  acquire,
  appendTranscriptChunk,
  heartbeat,
  leave,
  markInMeeting,
  objection,
  type LeaveReason,
  type SealerPort
} from '../../../../operator/src/meeting-claims'
import type {
  AcquireResult,
  Clock,
  LeaseClient,
  LeaseFence,
  ObjectionKind,
  TranscriptChunk,
  WriteResult
} from '../../core/types'

/** Test sealer: reversible and clearly not a secret. Production seals with AES-GCM under the Operator key. */
export const testSealer: SealerPort & { open(sealed: Uint8Array): string } = {
  async seal(plaintext) {
    return new TextEncoder().encode(`sealed:${plaintext}`)
  },
  open(sealed) {
    return new TextDecoder().decode(sealed).replace(/^sealed:/, '')
  }
}

/** Switches the Operator knows about when it answers a bot. Mutable so a scenario can flip them mid-meeting. */
export interface OperatorFlags {
  killSwitch: boolean
  orgEnabled: boolean
  /** Plan limits the Operator reads for the org (monthly bot minutes used, concurrent bot cap). Unset means unlimited. */
  quota?: { monthlyBotMinutes?: number; botMinutesUsed?: number; maxConcurrentBots?: number }
}

export interface LeaseCall {
  op: 'acquire' | 'heartbeat' | 'append' | 'objection' | 'leave' | 'closeGap'
  claimId: string
  epoch?: number
  result: string
}

export class ClaimsLeaseClient implements LeaseClient {
  readonly flags: OperatorFlags = { killSwitch: false, orgEnabled: true }
  readonly calls: LeaseCall[] = []
  /** Claims whose transport is down: every call fails as `unavailable`. */
  readonly down = new Set<string>()
  private readonly leaveHint = new Map<string, LeaveReason>()

  constructor(
    private readonly db: D1DatabaseLike,
    private readonly clock: Clock
  ) {}

  private record(op: LeaseCall['op'], claimId: string, result: string, epoch?: number): void {
    this.calls.push({ op, claimId, epoch, result })
  }

  private async call<T>(op: LeaseCall['op'], claimId: string, epoch: number | undefined, fn: () => Promise<T>): Promise<T | 'unavailable'> {
    if (this.down.has(claimId)) {
      this.record(op, claimId, 'unavailable', epoch)
      return 'unavailable'
    }
    try {
      return await fn()
    } catch {
      this.record(op, claimId, 'unavailable', epoch)
      return 'unavailable'
    }
  }

  async acquire(req: { meetingKey: string; claimId: string }): Promise<AcquireResult> {
    const r = await this.call('acquire', req.claimId, undefined, () =>
      acquire(this.db, {
        now: this.clock.now(),
        claimId: req.claimId,
        killSwitch: this.flags.killSwitch,
        policy: { meetingBotEnabled: this.flags.orgEnabled, ...this.flags.quota }
      })
    )
    if (r === 'unavailable') return { ok: false, reason: 'unavailable' }
    if (r.acquired) {
      this.record('acquire', req.claimId, 'ok', r.epoch)
      return { ok: true, epoch: r.epoch, leaseExpiresAt: r.leaseExpiresAt }
    }
    let reason: Extract<AcquireResult, { ok: false }>['reason']
    switch (r.reason) {
      case 'meeting_objected':
        reason = 'objected'
        break
      case 'session_closed':
        reason = 'ended'
        break
      case 'kill_switch':
      case 'org_disabled':
      case 'quota':
        reason = 'disabled'
        break
      case 'claim_inactive': {
        // A revoked claim (objection) must read as `objected`, a released one after the end as `ended`; a lost claim
        // simply stands down.
        const s = await this.db
          .prepare(
            'SELECT s.state AS state FROM meeting_claims c JOIN meeting_sessions s ON s.meeting_key = c.meeting_key WHERE c.claim_id = ?'
          )
          .bind(req.claimId)
          .first<{ state: string }>()
        reason = s?.state === 'deleted' ? 'objected' : s?.state === 'ended' ? 'ended' : 'standby'
        break
      }
      case 'unknown_claim':
        reason = 'unavailable'
        break
      default:
        reason = 'standby' // not_top_ranked, lease_held, raced
    }
    this.record('acquire', req.claimId, reason)
    return { ok: false, reason }
  }

  async heartbeat(f: LeaseFence): Promise<WriteResult> {
    const r = await this.call('heartbeat', f.claimId, f.epoch, () =>
      heartbeat(this.db, {
        now: this.clock.now(),
        claimId: f.claimId,
        epoch: f.epoch,
        killSwitch: this.flags.killSwitch,
        orgEnabled: this.flags.orgEnabled
      })
    )
    if (r === 'unavailable') return { ok: false, reason: 'unavailable' }
    if (!r.ok) {
      this.record('heartbeat', f.claimId, 'fenced', f.epoch)
      return { ok: false, reason: 'fenced' }
    }
    if (r.leave) {
      this.leaveHint.set(f.claimId, r.leave)
      this.record('heartbeat', f.claimId, `leave:${r.leave}`, f.epoch)
      return { ok: true, leave: true }
    }
    this.record('heartbeat', f.claimId, 'ok', f.epoch)
    return { ok: true }
  }

  async appendChunk(f: LeaseFence, chunk: TranscriptChunk): Promise<WriteResult> {
    const r = await this.call('append', f.claimId, f.epoch, async () =>
      appendTranscriptChunk(this.db, {
        now: this.clock.now(),
        claimId: f.claimId,
        epoch: f.epoch,
        seq: chunk.seq,
        speaker: chunk.speaker,
        startMs: Math.round(chunk.startMs),
        endMs: Math.round(chunk.endMs),
        textSealed: await testSealer.seal(chunk.text, { meetingKey: f.meetingKey, epoch: f.epoch, seq: chunk.seq })
      })
    )
    if (r === 'unavailable') return { ok: false, reason: 'unavailable' }
    if (r.ok) {
      this.record('append', f.claimId, 'ok', f.epoch)
      return { ok: true }
    }
    const reason = r.error === 'fenced' ? 'fenced' : 'refused'
    this.record('append', f.claimId, reason, f.epoch)
    return { ok: false, reason }
  }

  async objection(f: LeaseFence, kind: ObjectionKind): Promise<WriteResult> {
    const r = await this.call('objection', f.claimId, f.epoch, () =>
      objection(this.db, {
        now: this.clock.now(),
        claimId: f.claimId,
        epoch: f.epoch,
        kind: kind === 'removed_by_host' ? 'host_removed' : 'chat'
      })
    )
    if (r === 'unavailable') return { ok: false, reason: 'unavailable' }
    this.record('objection', f.claimId, r.ok ? 'ok' : r.error, f.epoch)
    return r.ok ? { ok: true } : { ok: false, reason: r.error === 'fenced' ? 'fenced' : 'refused' }
  }

  async leave(f: LeaseFence, reason: string): Promise<WriteResult> {
    const mapped: LeaveReason =
      reason === 'meeting_ended'
        ? 'meeting_ended'
        : reason === 'asked_to_leave'
          ? (this.leaveHint.get(f.claimId) ?? 'bot_error')
          : 'bot_error'
    const r = await this.call('leave', f.claimId, f.epoch, () =>
      leave(this.db, { now: this.clock.now(), claimId: f.claimId, epoch: f.epoch, reason: mapped })
    )
    if (r === 'unavailable') return { ok: false, reason: 'unavailable' }
    this.record('leave', f.claimId, r.ok ? mapped : r.error, f.epoch)
    return r.ok ? { ok: true } : { ok: false, reason: r.error === 'fenced' ? 'fenced' : 'refused' }
  }

  /** The bot reached the meeting: the Operator records `in_meeting_at` (no more preemption) and closes any open gap. */
  async closeGap(f: LeaseFence, atMs: number): Promise<WriteResult> {
    const r = await this.call('closeGap', f.claimId, f.epoch, () =>
      markInMeeting(this.db, { now: Math.max(atMs, this.clock.now()), claimId: f.claimId, epoch: f.epoch })
    )
    if (r === 'unavailable') return { ok: false, reason: 'unavailable' }
    this.record('closeGap', f.claimId, r.ok ? 'ok' : 'fenced', f.epoch)
    return r.ok ? { ok: true } : { ok: false, reason: 'fenced' }
  }
}

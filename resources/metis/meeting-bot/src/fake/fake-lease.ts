import type {
  AcquireResult,
  Clock,
  LeaseClient,
  LeaseFence,
  ObjectionKind,
  TranscriptChunk,
  WriteResult
} from '../core/types'
import { LEASE_TTL_MS } from '../core/types'

export interface FakeSessionState {
  state: 'scheduled' | 'active' | 'ended' | 'deleted'
  activeClaimId: string | null
  epoch: number
  leaseExpiresAt: number
  chunks: { epoch: number; chunk: TranscriptChunk }[]
  gaps: { fromAt: number; toAt: number | null; reason: string }[]
  leftReason: string | null
  objection: ObjectionKind | null
  auditEvents: string[]
}

/**
 * In-memory LeaseClient with the contract the real Operator module must honour: single holder, monotonic epoch,
 * fenced writes, objection deletes chunks and refuses later acquires. NOT the production claim logic (winner
 * ranking, standby, D1): this fake exists so the bot core is testable alone.
 */
export class FakeLeaseClient implements LeaseClient {
  private readonly sessions = new Map<string, FakeSessionState>()
  private readonly partitioned = new Set<string>()
  disabled = false
  /** While true every objection call fails as a transport error (the Operator is unreachable for objections only). */
  objectionDown = false
  readonly calls: { op: string; claimId: string; epoch?: number }[] = []

  constructor(
    private readonly clock: Clock,
    private readonly ttlMs: number = LEASE_TTL_MS
  ) {}

  session(meetingKey: string): FakeSessionState {
    let s = this.sessions.get(meetingKey)
    if (!s) {
      s = {
        state: 'scheduled',
        activeClaimId: null,
        epoch: 0,
        leaseExpiresAt: 0,
        chunks: [],
        gaps: [],
        leftReason: null,
        objection: null,
        auditEvents: []
      }
      this.sessions.set(meetingKey, s)
    }
    return s
  }

  /** Make every call from this claim fail as a transport error until heal(). */
  partition(claimId: string): void {
    this.partitioned.add(claimId)
  }
  heal(claimId: string): void {
    this.partitioned.delete(claimId)
  }
  /** Simulate lease expiry without the holder noticing: a failover gap opens. */
  expire(meetingKey: string): void {
    const s = this.session(meetingKey)
    if (s.activeClaimId && s.gaps.every((g) => g.toAt !== null)) {
      s.gaps.push({ fromAt: this.clock.now(), toAt: null, reason: 'failover' })
    }
    s.activeClaimId = null
    s.leaseExpiresAt = 0
  }

  chunksFor(meetingKey: string): TranscriptChunk[] {
    return this.session(meetingKey).chunks.map((c) => c.chunk)
  }

  private fenceOk(f: LeaseFence): WriteResult | null {
    this.calls.push({ op: 'write', claimId: f.claimId, epoch: f.epoch })
    if (this.partitioned.has(f.claimId)) return { ok: false, reason: 'unavailable' }
    const s = this.session(f.meetingKey)
    if (s.state === 'deleted' || s.state === 'ended' || s.activeClaimId !== f.claimId || s.epoch !== f.epoch) {
      return { ok: false, reason: 'fenced' }
    }
    return null
  }

  async acquire(req: { meetingKey: string; claimId: string }): Promise<AcquireResult> {
    this.calls.push({ op: 'acquire', claimId: req.claimId })
    if (this.partitioned.has(req.claimId)) return { ok: false, reason: 'unavailable' }
    const s = this.session(req.meetingKey)
    if (s.state === 'deleted') return { ok: false, reason: 'objected' }
    if (s.state === 'ended') return { ok: false, reason: 'ended' }
    if (this.disabled) return { ok: false, reason: 'disabled' }
    const now = this.clock.now()
    const free = s.activeClaimId === null || s.leaseExpiresAt < now || s.activeClaimId === req.claimId
    if (!free) return { ok: false, reason: 'standby' }
    s.activeClaimId = req.claimId
    s.epoch += 1
    s.leaseExpiresAt = now + this.ttlMs
    s.state = 'active'
    s.auditEvents.push('acquire')
    return { ok: true, epoch: s.epoch, leaseExpiresAt: s.leaseExpiresAt }
  }

  async heartbeat(f: LeaseFence): Promise<WriteResult> {
    const bad = this.fenceOk(f)
    if (bad) return bad
    const s = this.session(f.meetingKey)
    if (s.leaseExpiresAt < this.clock.now()) return { ok: false, reason: 'fenced' }
    s.leaseExpiresAt = this.clock.now() + this.ttlMs
    return this.disabled ? { ok: true, leave: 'kill_switch' } : { ok: true }
  }

  async appendChunk(f: LeaseFence, chunk: TranscriptChunk): Promise<WriteResult> {
    const bad = this.fenceOk(f)
    if (bad) return bad
    this.session(f.meetingKey).chunks.push({ epoch: f.epoch, chunk })
    return { ok: true }
  }

  /**
   * Operator contract: an objection from a valid token is accepted for any claim of the session, even a fenced one,
   * and a repeat is `ok`. Only a transport partition (or `down`) stops it.
   */
  async objection(f: LeaseFence, kind: ObjectionKind): Promise<WriteResult> {
    this.calls.push({ op: 'objection', claimId: f.claimId })
    if (this.partitioned.has(f.claimId) || this.objectionDown) return { ok: false, reason: 'unavailable' }
    const s = this.session(f.meetingKey)
    if (s.state === 'deleted') return { ok: true }
    s.chunks = []
    s.state = 'deleted'
    s.objection = kind
    s.activeClaimId = null
    s.auditEvents.push('objection', 'delete')
    return { ok: true }
  }

  async leave(f: LeaseFence, reason: string): Promise<WriteResult> {
    const bad = this.fenceOk(f)
    if (bad) return bad
    const s = this.session(f.meetingKey)
    s.leftReason = reason
    s.activeClaimId = null
    if (reason === 'meeting_ended') s.state = 'ended'
    s.auditEvents.push('leave')
    return { ok: true }
  }

  async closeGap(f: LeaseFence, atMs: number): Promise<WriteResult> {
    const bad = this.fenceOk(f)
    if (bad) return bad
    for (const g of this.session(f.meetingKey).gaps) if (g.toAt === null) g.toAt = atMs
    return { ok: true }
  }
}

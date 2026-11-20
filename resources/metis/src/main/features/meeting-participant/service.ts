/**
 * CAP-41 desktop service: tracks the meetings this seat registered an intent for, polls their status, and exposes a
 * typed read model. It is OFF unless the user opted in (`meetingParticipantOptIn`, default false): with no opt-in
 * nothing is registered and no request is ever made, and turning the setting off withdraws everything tracked.
 *
 * Pure of Electron: settings, the Operator connection, the clock and the poll timer are injected. The claim id stays
 * here; callers and the renderer use the meeting key. State is in memory only (a relaunch re-registers from the UI).
 */
import { meetingKeyFromJoinUrl } from '@shared/meeting-participant/meeting-key'
import type {
  MeetingParticipantActionResult,
  MeetingParticipantEntry,
  MeetingParticipantReadModel,
  MeetingParticipantRegisterRequest,
  MeetingParticipantRegisterResult
} from '@shared/meeting-participant/ipc'
import type { MeetingParticipantDelivery } from '@shared/meeting-participant-settings'
import type { OwnerSessionRevokeReason } from '@shared/contracts/owner-session'
import type { OperatorMeetingClient, OperatorPersonalExport } from './client'
import type { InboxWriter } from './inbox'

export const STATUS_POLL_MS = 15_000
export const ENDED_KEEP_MS = 10 * 60_000
/** Notes packages are pulled at most this often, backing off to PACKAGE_PULL_MAX_MS while the Operator is unreachable. */
export const PACKAGE_PULL_MS = 60_000
export const PACKAGE_PULL_MAX_MS = 10 * 60_000
const MAX_PACKAGES_PER_PASS = 20
/** A package that fails this many passes in a row is shelved: left on the server until PACKAGE_SHELVE_MS has passed. */
const MAX_PACKAGE_FAILURES = 5
/** A shelved package is tried again once this long has passed since its last failure. */
export const PACKAGE_SHELVE_MS = 60 * 60_000
const MAX_BACKOFF_STEPS = 4
const MAX_TRACKED = 20

export interface MeetingParticipantSettingsView {
  meetingParticipantOptIn: boolean
  meetingParticipantDelivery: MeetingParticipantDelivery
}

export interface MeetingParticipantServiceDeps {
  settings(): MeetingParticipantSettingsView
  /** The Operator client for this seat, or null when the seat has no managed connection. */
  client(): OperatorMeetingClient | null
  now(): number
  /** Destination for delivered notes packages. Absent: packages are never pulled. */
  inbox?(): InboxWriter | null
}

export interface PullReport {
  /** Packages newly written to the inbox this pass. */
  filed: number
  /** Packages that were already filed (a previous ack was lost) and were only acked. */
  alreadyFiled: number
  /** Packages that could not be fetched, written or acked this pass (they stay on the server). */
  failed: number
}

interface PackageFailure {
  count: number
  lastAt: number
}

interface Tracked {
  claimId: string
  entry: MeetingParticipantEntry
  failures: number
  nextPollAt: number
  endedAt: number | null
}

export class MeetingParticipantService {
  private readonly tracked = new Map<string, Tracked>()
  private polling = false
  private identityRequired = false
  private pulling = false
  private nextPullAt = 0
  private pullFailures = 0
  private readonly packageFailures = new Map<string, PackageFailure>()
  /** Bumped by standDown: a pass started under the previous owner stops at its next await. */
  private generation = 0

  constructor(private readonly deps: MeetingParticipantServiceDeps) {}

  readModel(): MeetingParticipantReadModel {
    const entries = [...this.tracked.values()].map((t) => ({ ...t.entry }))
    const open = entries.filter((e) => e.state === 'active' || e.state === 'scheduled')
    const indicator = open.some((e) => e.role === 'active' && e.state === 'active')
      ? 'self'
      : open.some((e) => e.role === 'standby' && e.state === 'active' && e.notesBy)
        ? 'other'
        : 'none'
    return {
      optedIn: this.deps.settings().meetingParticipantOptIn,
      available: this.deps.client() !== null,
      indicator,
      identityRequired: this.identityRequired,
      entries
    }
  }

  async register(request: MeetingParticipantRegisterRequest): Promise<MeetingParticipantRegisterResult> {
    const settings = this.deps.settings()
    if (!settings.meetingParticipantOptIn) return { ok: false, reason: 'not_opted_in' }
    const client = this.deps.client()
    if (!client) return { ok: false, reason: 'unavailable' }
    if (this.tracked.size >= MAX_TRACKED) return { ok: false, reason: 'quota' }
    // Refuse a link that is not a Meet, Teams or Zoom meeting before anything leaves the device.
    if (!(await meetingKeyFromJoinUrl(request.joinUrl)).ok) return { ok: false, reason: 'invalid' }
    const outcome = await client.intent({
      ...request,
      optIn: true,
      delivery: settings.meetingParticipantDelivery
    })
    if (outcome.kind === 'refused') {
      this.identityRequired = outcome.reason === 'identity_unverified'
      return { ok: false, reason: outcome.reason }
    }
    if (outcome.kind !== 'ok') return { ok: false, reason: 'unavailable' }
    this.identityRequired = false
    const { claimId, meetingKey, role, state } = outcome.data
    const now = this.deps.now()
    this.tracked.set(meetingKey, {
      claimId,
      failures: 0,
      nextPollAt: now + STATUS_POLL_MS,
      endedAt: null,
      entry: { meetingKey, role, notesBy: null, state, gaps: 0, disabled: null, checkedAt: now, stale: false }
    })
    return { ok: true, meetingKey, role, state }
  }

  async withdraw(meetingKey: string): Promise<MeetingParticipantActionResult> {
    const t = this.tracked.get(meetingKey)
    if (!t) return { ok: false, reason: 'unknown_meeting' }
    const client = this.deps.client()
    if (!client) return { ok: false, reason: 'unavailable' }
    const outcome = await client.withdraw(t.claimId)
    if (
      outcome.kind === 'ok' ||
      outcome.kind === 'gone' ||
      (outcome.kind === 'refused' && outcome.reason === 'invalid')
    ) {
      this.tracked.delete(meetingKey)
      return { ok: true }
    }
    return { ok: false, reason: outcome.kind === 'refused' ? outcome.reason : 'unavailable' }
  }

  /** Stop and delete everything stored for the meeting. The entry stays (state `deleted`) until it ages out. */
  async deleteMeeting(meetingKey: string): Promise<MeetingParticipantActionResult> {
    const t = this.tracked.get(meetingKey)
    if (!t) return { ok: false, reason: 'unknown_meeting' }
    const client = this.deps.client()
    if (!client) return { ok: false, reason: 'unavailable' }
    const outcome = await client.deleteMeeting(t.claimId)
    if (outcome.kind === 'ok') {
      t.entry = { ...t.entry, role: 'none', notesBy: null, state: 'deleted', checkedAt: this.deps.now(), stale: false }
      t.endedAt = this.deps.now()
      return { ok: true }
    }
    return {
      ok: false,
      reason: outcome.kind === 'refused' ? outcome.reason : outcome.kind === 'gone' ? 'unknown_meeting' : 'unavailable'
    }
  }

  /** One poll pass. Safe to call on a timer; overlapping passes are skipped. */
  async poll(): Promise<void> {
    if (this.polling) return
    this.polling = true
    try {
      if (!this.deps.settings().meetingParticipantOptIn) {
        await this.standDown()
        return
      }
      const client = this.deps.client()
      if (!client) return
      const gen = this.generation
      const now = this.deps.now()
      for (const [key, t] of [...this.tracked]) {
        if (t.endedAt !== null) {
          if (now - t.endedAt >= ENDED_KEEP_MS) this.tracked.delete(key)
          continue
        }
        if (now < t.nextPollAt) continue
        const outcome = await client.status(t.claimId)
        if (gen !== this.generation) return
        const at = this.deps.now()
        if (outcome.kind === 'ok') {
          const s = outcome.data
          this.identityRequired = false
          t.failures = 0
          t.nextPollAt = at + STATUS_POLL_MS
          t.entry = {
            meetingKey: key,
            role: s.role,
            notesBy: s.notesBy,
            state: s.state,
            gaps: s.gaps,
            disabled: s.disabled,
            ...(s.region ? { region: s.region } : {}),
            checkedAt: at,
            stale: false
          }
          if (s.state === 'ended' || s.state === 'deleted' || s.role === 'none') t.endedAt = at
        } else if (outcome.kind === 'gone') {
          this.tracked.delete(key)
        } else {
          if (outcome.kind === 'refused' && outcome.reason === 'identity_unverified') this.identityRequired = true
          t.failures += 1
          t.nextPollAt = at + STATUS_POLL_MS * 2 ** Math.min(t.failures, MAX_BACKOFF_STEPS)
          t.entry = { ...t.entry, stale: true }
        }
      }
      await this.pullPackages()
    } finally {
      this.polling = false
    }
  }

  /**
   * Pulls pending notes packages (opted in only) and files each into the second-brain inbox, then acks it. The ack is
   * sent only after the write succeeded, so a failed write leaves the package on the server for the next pass. A
   * package whose note already exists is acked without writing again, so a lost ack never duplicates a note.
   */
  async pullPackages(force = false): Promise<PullReport | null> {
    const report: PullReport = { filed: 0, alreadyFiled: 0, failed: 0 }
    if (this.pulling || !this.deps.settings().meetingParticipantOptIn) return null
    const client = this.deps.client()
    const inbox = this.deps.inbox?.() ?? null
    if (!client || !inbox) return null
    if (!force && this.deps.now() < this.nextPullAt) return null
    this.pulling = true
    const gen = this.generation
    try {
      const listed = await client.listPackages()
      if (gen !== this.generation) return report
      if (listed.kind !== 'ok') {
        if (listed.kind === 'refused' && listed.reason === 'identity_unverified') this.identityRequired = true
        this.backOff()
        return report
      }
      let hadFailure = false
      for (const item of listed.data.packages.slice(0, MAX_PACKAGES_PER_PASS)) {
        if (gen !== this.generation) break
        if (this.shelved(item.packageId)) continue
        const outcome = await this.fileOne(client, inbox, item.packageId)
        if (outcome === 'filed') report.filed++
        else if (outcome === 'already') report.alreadyFiled++
        else {
          report.failed++
          hadFailure = true
          this.noteFailure(item.packageId)
        }
        if (outcome !== 'failed') this.packageFailures.delete(item.packageId)
      }
      if (hadFailure) this.backOff()
      else {
        this.pullFailures = 0
        this.nextPullAt = this.deps.now() + PACKAGE_PULL_MS
      }
      return report
    } catch {
      this.backOff()
      return report
    } finally {
      this.pulling = false
    }
  }

  /** True while a package sits on the shelf: MAX_PACKAGE_FAILURES passes in a row, for PACKAGE_SHELVE_MS after the last. */
  private shelved(packageId: string): boolean {
    const failure = this.packageFailures.get(packageId)
    if (!failure || failure.count < MAX_PACKAGE_FAILURES) return false
    if (this.deps.now() - failure.lastAt < PACKAGE_SHELVE_MS) return true
    this.packageFailures.delete(packageId)
    return false
  }

  private noteFailure(packageId: string): void {
    const count = (this.packageFailures.get(packageId)?.count ?? 0) + 1
    this.packageFailures.set(packageId, { count, lastAt: this.deps.now() })
  }

  private backOff(): void {
    this.pullFailures += 1
    this.nextPullAt = this.deps.now() + Math.min(PACKAGE_PULL_MAX_MS, PACKAGE_PULL_MS * 2 ** this.pullFailures)
  }

  private async fileOne(
    client: OperatorMeetingClient,
    inbox: InboxWriter,
    packageId: string
  ): Promise<'filed' | 'already' | 'failed'> {
    try {
      if (await inbox.has(packageId)) {
        const acked = await client.ackPackage(packageId)
        return acked.kind === 'ok' || acked.kind === 'gone' ? 'already' : 'failed'
      }
      const fetched = await client.fetchPackage(packageId)
      if (fetched.kind === 'gone') return 'already'
      if (fetched.kind !== 'ok') return 'failed'
      await inbox.write(fetched.data)
      // Only a note that is really on disk may be acked.
      if (!(await inbox.has(packageId))) return 'failed'
      const acked = await client.ackPackage(packageId)
      return acked.kind === 'ok' || acked.kind === 'gone' ? 'filed' : 'failed'
    } catch {
      return 'failed'
    }
  }

  /**
   * Data rights, Article 17: asks the Operator to delete what it holds about this person in the meeting tables. Reached
   * from the erase flow, which is an explicit user action, so it is sent whenever a managed connection exists.
   * `nothing` also covers a seat with no verified identity (the Operator holds nothing under it).
   */
  async eraseServerData(): Promise<'erased' | 'nothing' | 'failed' | 'not-configured'> {
    const client = this.deps.client()
    if (!client) return 'not-configured'
    const out = await client.eraseServerData()
    if (out.kind === 'ok') return out.data.claims + out.data.deliveries + out.data.audit > 0 ? 'erased' : 'nothing'
    if (out.kind === 'refused' && out.reason === 'identity_unverified') return 'nothing'
    return 'failed'
  }

  /** Data rights, Article 15: the Operator-side record of this person (metadata only), or null when unavailable. */
  async exportServerData(): Promise<OperatorPersonalExport | null> {
    const client = this.deps.client()
    if (!client) return null
    const out = await client.exportServerData()
    return out.kind === 'ok' ? out.data : null
  }

  /** Opt-out, sign-out or an account change: withdraw whatever is tracked (best effort) and forget this owner. */
  async standDown(): Promise<void> {
    this.generation += 1
    const client = this.deps.client()
    const claims = [...this.tracked.values()].filter((t) => t.endedAt === null).map((t) => t.claimId)
    this.tracked.clear()
    this.packageFailures.clear()
    this.identityRequired = false
    if (!client) return
    await Promise.all(claims.map((id) => client.withdraw(id)))
  }

  /** Drop all state without any network call (runtime teardown). */
  reset(): void {
    this.tracked.clear()
    this.polling = false
    this.identityRequired = false
    this.pulling = false
    this.nextPullAt = 0
    this.pullFailures = 0
    this.packageFailures.clear()
  }
}

/**
 * Sign-out and an account change end the seat's intents here, so the next owner never inherits them. The other
 * revocations (lock, suspend, quit, renderer reset) keep them, as a relaunch does.
 */
export function bindStandDownToOwnerSession(
  service: Pick<MeetingParticipantService, 'standDown'>,
  ownerSession: { onRevoked(cb: (ref: unknown, reason: OwnerSessionRevokeReason) => void): () => void }
): () => void {
  return ownerSession.onRevoked((_ref, reason) => {
    if (reason !== 'sign-out' && reason !== 'auth-changed') return
    void service.standDown().catch(() => undefined)
  })
}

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
import type { OperatorMeetingClient } from './client'

export const STATUS_POLL_MS = 15_000
export const ENDED_KEEP_MS = 10 * 60_000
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
    if (outcome.kind === 'refused') return { ok: false, reason: outcome.reason }
    if (outcome.kind !== 'ok') return { ok: false, reason: 'unavailable' }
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
    if (outcome.kind === 'ok' || outcome.kind === 'gone' || (outcome.kind === 'refused' && outcome.reason === 'invalid')) {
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
    return { ok: false, reason: outcome.kind === 'refused' ? outcome.reason : outcome.kind === 'gone' ? 'unknown_meeting' : 'unavailable' }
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
      const now = this.deps.now()
      for (const [key, t] of [...this.tracked]) {
        if (t.endedAt !== null) {
          if (now - t.endedAt >= ENDED_KEEP_MS) this.tracked.delete(key)
          continue
        }
        if (now < t.nextPollAt) continue
        const outcome = await client.status(t.claimId)
        const at = this.deps.now()
        if (outcome.kind === 'ok') {
          const s = outcome.data
          t.failures = 0
          t.nextPollAt = at + STATUS_POLL_MS
          t.entry = {
            meetingKey: key,
            role: s.role,
            notesBy: s.notesBy,
            state: s.state,
            gaps: s.gaps,
            disabled: s.disabled,
            checkedAt: at,
            stale: false
          }
          if (s.state === 'ended' || s.state === 'deleted' || s.role === 'none') t.endedAt = at
        } else if (outcome.kind === 'gone') {
          this.tracked.delete(key)
        } else {
          t.failures += 1
          t.nextPollAt = at + STATUS_POLL_MS * 2 ** Math.min(t.failures, MAX_BACKOFF_STEPS)
          t.entry = { ...t.entry, stale: true }
        }
      }
    } finally {
      this.polling = false
    }
  }

  /** Opt-out or sign-out: withdraw whatever is tracked (best effort) and forget it. */
  async standDown(): Promise<void> {
    const client = this.deps.client()
    const claims = [...this.tracked.values()].filter((t) => t.endedAt === null).map((t) => t.claimId)
    this.tracked.clear()
    if (!client) return
    await Promise.all(claims.map((id) => client.withdraw(id)))
  }

  /** Drop all state without any network call (runtime teardown). */
  reset(): void {
    this.tracked.clear()
    this.polling = false
  }
}

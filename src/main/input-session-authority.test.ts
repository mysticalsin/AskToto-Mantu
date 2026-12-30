import { describe, expect, it } from 'vitest'
import { InputSessionAuthority } from './input-session-authority'

const owner = {
  webContentsId: 7,
  frameId: '12:3',
  isTopFrame: true,
  authSessionGeneration: 3,
  contextRevision: 9
} as const
const otherOwner = {
  webContentsId: 8,
  frameId: '12:3',
  isTopFrame: true,
  authSessionGeneration: 3,
  contextRevision: 9
} as const

function authority() {
  let now = 100
  let token = 0
  return new InputSessionAuthority({ now: () => now++, token: () => (++token).toString(16).padStart(48, '0') })
}

describe('InputSessionAuthority', () => {
  it('fails closed on competing starts without replacing the existing owner', () => {
    const sessions = authority()
    const first = sessions.start(owner, { source: 'push-to-talk', purpose: 'conversation', activation: 'explicit' })
    expect(first.ok).toBe(true)
    const second = sessions.start(otherOwner, { source: 'deliberate-talk', purpose: 'command', activation: 'explicit' })
    expect(second).toEqual({ ok: false, reason: 'busy' })
    expect(sessions.activeLease).toEqual(first.ok ? first.lease : null)
  })

  it('treats renderer source and activation as metadata, never trusted action authority', () => {
    const sessions = authority()
    expect(sessions.start(owner, { source: 'push-to-talk', purpose: 'command', activation: 'ambient' })).toEqual({
      ok: false,
      reason: 'invalid_request'
    })
    const wake = sessions.start(owner, { source: 'wake', purpose: 'conversation', activation: 'ambient' })
    expect(wake.ok && wake.lease.actionAuthority).toBe(false)
    sessions.hardStop('cancelled')
    const talk = sessions.start(owner, { source: 'deliberate-talk', purpose: 'conversation', activation: 'explicit' })
    expect(talk.ok && talk.lease.actionAuthority).toBe(false)
    sessions.hardStop('cancelled')
    const dictation = sessions.start(owner, { source: 'push-to-talk', purpose: 'dictation', activation: 'explicit' })
    expect(dictation.ok && dictation.lease.actionAuthority).toBe(false)
  })

  it('atomically replaces meeting reservations and preempts interactive authority', () => {
    const sessions = authority()
    const interactive = sessions.start(owner, { source: 'push-to-talk', purpose: 'dictation', activation: 'explicit' })
    expect(interactive.ok).toBe(true)
    expect(sessions.reserveMeeting(500)).toBe(true)
    expect(sessions.activeLease).toBeNull()
    expect(sessions.start(owner, { source: 'push-to-talk', purpose: 'dictation', activation: 'explicit' })).toEqual({
      ok: false,
      reason: 'meeting_reserved'
    })
    expect(sessions.reserveMeeting(501)).toBe(true)
    expect(sessions.meetingStartedAt).toBe(501)
    expect(sessions.releaseMeeting(500)).toBe(false)
    expect(sessions.releaseMeeting(501)).toBe(true)
    expect(sessions.reserveMeeting(null)).toBe(true)
    expect(sessions.reserveMeeting(502)).toBe(true)
    expect(sessions.meetingStartedAt).toBe(502)
  })

  it('does not clear the isolated meeting reservation during an interactive hard stop', () => {
    const sessions = authority()
    expect(sessions.reserveMeeting(500)).toBe(true)
    sessions.hardStop('window-hidden')
    expect(sessions.meetingStartedAt).toBe(500)
    expect(sessions.start(owner, { source: 'push-to-talk', purpose: 'command', activation: 'explicit' })).toEqual({
      ok: false,
      reason: 'meeting_reserved'
    })
  })

  it('rejects an old auth/context owner and drops its stale lease on context reconciliation', () => {
    const sessions = authority()
    const started = sessions.start(owner, { source: 'push-to-talk', purpose: 'command', activation: 'explicit' })
    expect(started.ok).toBe(true)
    sessions.reconcileContext({ authSessionGeneration: 4, contextRevision: 9 })
    expect(sessions.activeLease).toBeNull()
    expect(sessions.stop(owner, { sessionId: started.ok ? started.lease.sessionId : '0'.repeat(48) })).toEqual({
      ok: false,
      reason: 'stale_session'
    })
    expect(
      sessions.start(
        { ...owner, authSessionGeneration: 4 },
        {
          source: 'push-to-talk',
          purpose: 'command',
          activation: 'explicit'
        }
      ).ok
    ).toBe(true)
  })

  it('binds stop to both the trusted owner and current session id', () => {
    const sessions = authority()
    const started = sessions.start(owner, {
      source: 'deliberate-talk',
      purpose: 'conversation',
      activation: 'explicit'
    })
    if (!started.ok) throw new Error('expected test session')
    expect(sessions.stop(otherOwner, { sessionId: started.lease.sessionId })).toEqual({
      ok: false,
      reason: 'stale_session'
    })
    expect(sessions.stop(owner, { sessionId: 'f'.repeat(48) })).toEqual({ ok: false, reason: 'stale_session' })
    expect(sessions.stop(owner, { sessionId: started.lease.sessionId })).toEqual({ ok: true })
    expect(sessions.activeLease).toBeNull()
  })

  it('allows only one permission request and requires exact post-capture confirmation', () => {
    const sessions = authority()
    const started = sessions.start(owner, { source: 'push-to-talk', purpose: 'dictation', activation: 'explicit' })
    if (!started.ok) throw new Error('expected test session')
    expect(sessions.hasPermissionCheckOwner(owner)).toBe(false)
    expect(sessions.hasPermissionRequestOwner(owner)).toBe(true)
    expect(sessions.claimPermissionRequest(otherOwner)).toBe(false)
    expect(sessions.claimPermissionRequest(owner)).toBe(true)
    expect(sessions.claimPermissionRequest(owner)).toBe(false)
    expect(sessions.hasPermissionCheckOwner(owner)).toBe(true)
    expect(sessions.confirmCapture(otherOwner, started.lease.sessionId)).toBe(false)
    expect(sessions.confirmCapture(owner, 'f'.repeat(48))).toBe(false)
    expect(sessions.confirmCapture(owner, started.lease.sessionId)).toBe(true)
    expect(sessions.hasPermissionCheckOwner(owner)).toBe(true)
    expect(sessions.claimPermissionRequest(owner)).toBe(false)
    expect(sessions.stop(owner, { sessionId: started.lease.sessionId })).toEqual({ ok: true })
    expect(sessions.hasPermissionCheckOwner(owner)).toBe(false)
  })

  it('invalidates interactive authority on a hard stop and rejects starts after shutdown', () => {
    const sessions = authority()
    expect(sessions.start(owner, { source: 'push-to-talk', purpose: 'command', activation: 'explicit' }).ok).toBe(true)
    sessions.hardStop('device-change')
    expect(sessions.activeLease).toBeNull()
    sessions.shutdown()
    expect(sessions.start(owner, { source: 'push-to-talk', purpose: 'command', activation: 'explicit' })).toEqual({
      ok: false,
      reason: 'shutdown'
    })
  })

  it('refuses ambient starts between a screen lock and the unlock, and explicit starts never', () => {
    const sessions = authority()
    const probe = { source: 'application-probe', purpose: 'conversation', activation: 'ambient' } as const
    sessions.hardStop('system-suspend')
    sessions.noteSystemResumed()
    expect(sessions.start(owner, probe).ok).toBe(true)
    sessions.hardStop('screen-locked')
    expect(sessions.start(owner, probe)).toEqual({ ok: false, reason: 'screen_locked' })
    expect(sessions.start(owner, { source: 'push-to-talk', purpose: 'command', activation: 'explicit' }).ok).toBe(true)
    sessions.hardStop('user-stop')
    expect(sessions.start(owner, probe)).toEqual({ ok: false, reason: 'screen_locked' })
    sessions.noteScreenUnlocked()
    expect(sessions.start(owner, probe).ok).toBe(true)
  })

  it('refuses ambient starts between a system suspend and the resume, and an unlock also reopens them', () => {
    const sessions = authority()
    const probe = { source: 'application-probe', purpose: 'conversation', activation: 'ambient' } as const
    sessions.hardStop('system-suspend')
    expect(sessions.start(owner, probe)).toEqual({ ok: false, reason: 'system_suspend' })
    expect(sessions.start(owner, { source: 'push-to-talk', purpose: 'command', activation: 'explicit' }).ok).toBe(true)
    sessions.hardStop('user-stop')
    expect(sessions.start(owner, probe)).toEqual({ ok: false, reason: 'system_suspend' })
    sessions.noteSystemResumed()
    expect(sessions.start(owner, probe).ok).toBe(true)
    sessions.hardStop('device-change')
    sessions.hardStop('system-suspend')
    sessions.noteScreenUnlocked()
    expect(sessions.start(owner, probe).ok).toBe(true)
    sessions.hardStop('screen-locked')
    sessions.hardStop('system-suspend')
    sessions.noteSystemResumed()
    expect(sessions.start(owner, probe)).toEqual({ ok: false, reason: 'screen_locked' })
    sessions.noteScreenUnlocked()
    expect(sessions.start(owner, probe).ok).toBe(true)
  })

  it('closes interactive admission on first quit request while preserving meeting reservation for flush', () => {
    const sessions = authority()
    const interactive = sessions.start(owner, {
      source: 'deliberate-talk',
      purpose: 'conversation',
      activation: 'explicit'
    })
    expect(interactive.ok).toBe(true)
    expect(sessions.reserveMeeting(700)).toBe(true)
    sessions.beginShutdown()
    expect(sessions.activeLease).toBeNull()
    expect(sessions.meetingStartedAt).toBe(700)
    expect(sessions.reserveMeeting(701)).toBe(false)
    expect(sessions.meetingStartedAt).toBe(700)
    expect(sessions.start(owner, { source: 'push-to-talk', purpose: 'command', activation: 'explicit' })).toEqual({
      ok: false,
      reason: 'shutdown'
    })
    sessions.shutdown()
    expect(sessions.meetingStartedAt).toBeNull()
  })
})

describe('explicit push-to-talk versus ambient interactive leases', () => {
  const ptt = { source: 'push-to-talk', purpose: 'command', activation: 'explicit' } as const
  const wake = { source: 'wake', purpose: 'conversation', activation: 'ambient' } as const

  function recording() {
    const revoked: string[] = []
    let token = 0
    const sessions = new InputSessionAuthority({
      now: () => 1,
      token: () => (++token).toString(16).padStart(48, '0'),
      onRevoked: (_o, _l, reason) => revoked.push(reason)
    })
    return { sessions, revoked }
  }

  it('an explicit push-to-talk start preempts an active ambient lease and is notified as arbitration-preempted', () => {
    const { sessions, revoked } = recording()
    const ambient = sessions.start(owner, wake)
    expect(ambient.ok).toBe(true)
    const explicit = sessions.start(owner, ptt)
    expect(explicit.ok).toBe(true)
    expect(revoked).toEqual(['arbitration-preempted'])
    expect(sessions.activeLease?.source).toBe('push-to-talk')
  })

  it('an explicit lease is never preempted: a second explicit start and an ambient start are refused busy', () => {
    const { sessions, revoked } = recording()
    expect(sessions.start(owner, ptt).ok).toBe(true)
    expect(sessions.start(owner, ptt)).toEqual({ ok: false, reason: 'busy' })
    expect(sessions.start(owner, wake)).toEqual({ ok: false, reason: 'busy' })
    expect(revoked).toEqual([])
    expect(sessions.activeLease?.source).toBe('push-to-talk')
  })

  it('only push-to-talk preempts: a deliberate-talk start still fails closed behind an ambient lease', () => {
    const { sessions, revoked } = recording()
    expect(sessions.start(owner, wake).ok).toBe(true)
    expect(sessions.start(owner, { source: 'deliberate-talk', purpose: 'command', activation: 'explicit' })).toEqual({
      ok: false,
      reason: 'busy'
    })
    expect(revoked).toEqual([])
  })

  it('a meeting reservation still wins over push-to-talk and no lease is created', () => {
    const { sessions } = recording()
    expect(sessions.reserveMeeting(500)).toBe(true)
    expect(sessions.start(owner, ptt)).toEqual({ ok: false, reason: 'meeting_reserved' })
    expect(sessions.activeLease).toBeNull()
  })

  it('does not preempt an ambient lease for a push-to-talk start that is not a command (stays busy)', () => {
    const { sessions } = recording()
    expect(sessions.start(owner, wake).ok).toBe(true)
    expect(sessions.start(owner, { source: 'push-to-talk', purpose: 'dictation', activation: 'explicit' })).toEqual({
      ok: false,
      reason: 'busy'
    })
  })

  it('preemptAmbientProbe revokes the Settings mic meter probe without touching wake or explicit leases', () => {
    const { sessions, revoked } = recording()
    const probe = { source: 'application-probe', purpose: 'conversation', activation: 'ambient' } as const
    expect(sessions.start(owner, probe).ok).toBe(true)
    expect(recording().sessions.preemptAmbientProbe()).toBe(false)
    expect(sessions.preemptAmbientProbe()).toBe(true)
    expect(sessions.activeLease).toBeNull()
    expect(revoked).toEqual(['arbitration-preempted'])

    expect(sessions.start(owner, wake).ok).toBe(true)
    expect(sessions.preemptAmbientProbe()).toBe(false)
    expect(sessions.activeLease?.source).toBe('wake')
    sessions.hardStop('cancelled')

    expect(sessions.start(owner, { source: 'deliberate-talk', purpose: 'command', activation: 'explicit' }).ok).toBe(
      true
    )
    expect(sessions.preemptAmbientProbe()).toBe(false)
    expect(sessions.activeLease?.activation).toBe('explicit')
    sessions.hardStop('cancelled')

    expect(sessions.start(owner, { ...probe, activation: 'explicit' }).ok).toBe(false)
    expect(sessions.start(owner, { source: 'application-probe', purpose: 'command', activation: 'ambient' }).ok).toBe(
      false
    )
  })
})

describe('InputSessionAuthority observers for the voice session', () => {
  it('onHardStop fires for every hard stop, with or without an active lease', () => {
    const reasons: string[] = []
    const sessions = new InputSessionAuthority({ onHardStop: (reason) => reasons.push(reason) })
    sessions.hardStop('screen-locked')
    sessions.start(owner, { source: 'push-to-talk', purpose: 'command', activation: 'explicit' })
    sessions.hardStop('sign-out')
    expect(reasons).toEqual(['screen-locked', 'sign-out'])
  })

  it('onHardStop is not reached for an arbitration preempt, which the preempted lease already reports', () => {
    const reasons: string[] = []
    const sessions = new InputSessionAuthority({ onHardStop: (reason) => reasons.push(reason) })
    sessions.start(owner, { source: 'wake', purpose: 'conversation', activation: 'ambient' })
    sessions.start(owner, { source: 'push-to-talk', purpose: 'command', activation: 'explicit' })
    expect(reasons).toEqual([])
  })

  it('onMeetingReserved fires after an accepted reservation and not for a refused one', () => {
    let calls = 0
    const sessions = new InputSessionAuthority({ onMeetingReserved: () => void calls++ })
    expect(sessions.reserveMeeting(-5)).toBe(false)
    expect(calls).toBe(0)
    expect(sessions.reserveMeeting(500)).toBe(true)
    expect(calls).toBe(1)
  })

  it('onMeetingReleased fires once for a normal stop, and not when one meeting replaces another', () => {
    let ends = 0
    const sessions = new InputSessionAuthority({ onMeetingReleased: () => void ends++ })
    sessions.reserveMeeting(500)
    sessions.markMeetingCapturing(500)
    sessions.reserveMeeting(600)
    sessions.markMeetingCapturing(600)
    sessions.beginMeetingStop(600)
    expect(ends).toBe(0)
    sessions.releaseMeeting(600)
    sessions.resetDrainedMeeting()
    sessions.shutdown()
    expect(ends).toBe(1)
  })

  it.each([
    [
      'a hard stop',
      (sessions: InputSessionAuthority) => sessions.releaseMeeting(500, { hardStop: true, reason: 'sign-out' })
    ],
    ['shutdown', (sessions: InputSessionAuthority) => sessions.shutdown()]
  ] as const)('onMeetingReleased fires once for %s', (_name, end) => {
    let ends = 0
    const sessions = new InputSessionAuthority({ onMeetingReleased: () => void ends++ })
    sessions.reserveMeeting(500)
    end(sessions)
    sessions.shutdown()
    expect(ends).toBe(1)
  })

  it('an observer that throws never leaves authority un-revoked', () => {
    const sessions = new InputSessionAuthority({
      onHardStop: () => {
        throw new Error('observer failed')
      },
      onMeetingReserved: () => {
        throw new Error('observer failed')
      },
      onMeetingReleased: () => {
        throw new Error('observer failed')
      }
    })
    sessions.start(owner, { source: 'push-to-talk', purpose: 'command', activation: 'explicit' })
    expect(() => sessions.reserveMeeting(500)).not.toThrow()
    expect(sessions.activeLease).toBeNull()
    expect(sessions.hasMeetingReservation).toBe(true)
    expect(() => sessions.releaseMeeting(500)).not.toThrow()
    expect(sessions.hasMeetingReservation).toBe(false)
  })
})

describe('InputSessionAuthority speech leases (G22)', () => {
  it.each([
    'command',
    'dictation'
  ] as const)('an established %s lease is a speech lease for its owner only', (purpose) => {
    const sessions = authority()
    const started = sessions.start(owner, { source: 'push-to-talk', purpose, activation: 'explicit' })
    if (!started.ok) throw new Error('expected a lease')
    const id = started.lease.sessionId
    expect(sessions.isEstablishedLease(owner, id, 'speech')).toBe(false)
    expect(sessions.claimPermissionRequest(owner)).toBe(true)
    expect(sessions.confirmCapture(owner, id)).toBe(true)
    expect(sessions.isEstablishedLease(owner, id, 'speech')).toBe(true)
    expect(sessions.isEstablishedLease(otherOwner, id, 'speech')).toBe(false)
    expect(sessions.isEstablishedLease(owner, 'f'.repeat(48), 'speech')).toBe(false)
    expect(sessions.isEstablishedLease(owner, id, purpose)).toBe(true)
  })

  it('a dictation lease is not a command lease, and a conversation lease is not a speech lease', () => {
    const sessions = authority()
    const dictation = sessions.start(owner, { source: 'push-to-talk', purpose: 'dictation', activation: 'explicit' })
    if (!dictation.ok) throw new Error('expected a lease')
    sessions.claimPermissionRequest(owner)
    sessions.confirmCapture(owner, dictation.lease.sessionId)
    expect(sessions.isEstablishedLease(owner, dictation.lease.sessionId, 'command')).toBe(false)
    sessions.hardStop('cancelled')
    const talk = sessions.start(owner, { source: 'deliberate-talk', purpose: 'conversation', activation: 'explicit' })
    if (!talk.ok) throw new Error('expected a lease')
    sessions.claimPermissionRequest(owner)
    sessions.confirmCapture(owner, talk.lease.sessionId)
    expect(sessions.isEstablishedLease(owner, talk.lease.sessionId, 'speech')).toBe(false)
  })

  it('a push-to-talk dictation lease cannot preempt an explicit lease, and nothing preempts it', () => {
    const sessions = authority()
    const first = sessions.start(owner, { source: 'deliberate-talk', purpose: 'command', activation: 'explicit' })
    expect(first.ok).toBe(true)
    expect(sessions.start(owner, { source: 'push-to-talk', purpose: 'dictation', activation: 'explicit' })).toEqual({
      ok: false,
      reason: 'busy'
    })
  })

  it('a meeting reservation refuses a dictation lease and revokes one that is running', () => {
    const sessions = authority()
    const started = sessions.start(owner, { source: 'push-to-talk', purpose: 'dictation', activation: 'explicit' })
    expect(started.ok).toBe(true)
    expect(sessions.reserveMeeting(1_000)).toBe(true)
    expect(sessions.activeLease).toBeNull()
    expect(sessions.start(owner, { source: 'push-to-talk', purpose: 'dictation', activation: 'explicit' })).toEqual({
      ok: false,
      reason: 'meeting_reserved'
    })
  })
})

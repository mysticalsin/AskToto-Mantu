import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { TrustedInputOwner } from '@shared/input-session'
import { InputSessionAuthority } from './input-session-authority'

const SEED = 20261129

const owner: TrustedInputOwner = {
  webContentsId: 7,
  frameId: '12:3',
  isTopFrame: true,
  authSessionGeneration: 3,
  contextRevision: 9
}

const AMBIENT = { source: 'wake' as const, purpose: 'conversation' as const, activation: 'ambient' as const }
const EXPLICIT = { source: 'push-to-talk' as const, purpose: 'conversation' as const, activation: 'explicit' as const }

type Cmd = 'suspend' | 'resume' | 'lock' | 'unlock' | 'ambient' | 'explicit'
type Flags = { suspended: boolean; locked: boolean; busy: boolean }

function authority(): InputSessionAuthority {
  let token = 0
  return new InputSessionAuthority({
    now: () => 1_000,
    token: () => (++token).toString(16).padStart(48, '0')
  })
}

function control(sessions: InputSessionAuthority, flags: Flags, cmd: Cmd): void {
  if (cmd === 'suspend') {
    sessions.hardStop('system-suspend')
    flags.suspended = true
    flags.busy = false
  } else if (cmd === 'lock') {
    sessions.hardStop('screen-locked')
    flags.locked = true
    flags.busy = false
  } else if (cmd === 'resume') {
    sessions.noteSystemResumed()
    flags.suspended = false
  } else if (cmd === 'unlock') {
    sessions.noteScreenUnlocked()
    flags.suspended = false
    flags.locked = false
  }
}

describe('ambient microphone stays closed across sleep (5a00984c)', () => {
  it('suspend, lock, resume, and unlock agree with the power flags', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom<Cmd>('suspend', 'resume', 'lock', 'unlock', 'ambient', 'explicit'), {
          minLength: 0,
          maxLength: 8
        }),
        (commands) => {
          const sessions = authority()
          const flags: Flags = { suspended: false, locked: false, busy: false }
          for (const cmd of commands) {
            if (cmd === 'ambient' || cmd === 'explicit') {
              const result = sessions.start(owner, cmd === 'ambient' ? AMBIENT : EXPLICIT)
              if (cmd === 'ambient' && flags.locked) expect(result).toEqual({ ok: false, reason: 'screen_locked' })
              else if (cmd === 'ambient' && flags.suspended) {
                expect(result).toEqual({ ok: false, reason: 'system_suspend' })
              } else if (flags.busy) expect(result).toEqual({ ok: false, reason: 'busy' })
              else {
                expect(result.ok).toBe(true)
                flags.busy = true
              }
            } else control(sessions, flags, cmd)
          }
        }
      ),
      { seed: SEED, numRuns: 200 }
    )
  })

  it('a bad owner, a bad pair, and an empty body never open the microphone', () => {
    const sessions = authority()
    sessions.hardStop('system-suspend')
    const stranger = { ...owner, isTopFrame: false }
    expect(sessions.start(stranger, AMBIENT)).toEqual({ ok: false, reason: 'unauthorized' })
    expect(sessions.start({ ...owner, webContentsId: 0 }, EXPLICIT)).toEqual({ ok: false, reason: 'unauthorized' })
    expect(sessions.start({ ...owner, frameId: '' }, AMBIENT)).toEqual({ ok: false, reason: 'unauthorized' })
    expect(sessions.start(owner, {})).toEqual({ ok: false, reason: 'invalid_request' })
    expect(sessions.start(owner, { source: 'wake', purpose: 'command', activation: 'ambient' })).toEqual({
      ok: false,
      reason: 'invalid_request'
    })
    expect(sessions.start(owner, { source: 'push-to-talk', purpose: 'command', activation: 'ambient' })).toEqual({
      ok: false,
      reason: 'invalid_request'
    })
    sessions.noteSystemResumed()
    const opened = sessions.start(owner, EXPLICIT)
    expect(opened.ok).toBe(true)
    if (opened.ok) expect(opened.lease.actionAuthority).toBe(false)
  })

  it('explicit speech still starts during sleep; resume and unlock admit the meter again', () => {
    const sessions = authority()
    sessions.hardStop('system-suspend')
    const explicit = sessions.start(owner, EXPLICIT)
    expect(explicit.ok).toBe(true)
    sessions.hardStop('system-suspend')
    expect(sessions.start(owner, AMBIENT)).toEqual({ ok: false, reason: 'system_suspend' })
    sessions.noteSystemResumed()
    expect(sessions.start(owner, AMBIENT).ok).toBe(true)
    const locked = authority()
    locked.hardStop('screen-locked')
    locked.noteSystemResumed()
    expect(locked.start(owner, AMBIENT)).toEqual({ ok: false, reason: 'screen_locked' })
    locked.noteScreenUnlocked()
    expect(locked.start(owner, AMBIENT).ok).toBe(true)
  })
})

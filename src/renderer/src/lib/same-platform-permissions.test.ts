import { describe, expect, it } from 'vitest'
import type { PlatformPermissions } from '@shared/ipc'
import { applyPermissionPoll, samePlatformPermissions } from './same-platform-permissions'

const mac = (): PlatformPermissions => ({
  microphone: 'granted',
  screenRecording: 'denied',
  accessibility: 'unknown',
  microphoneRestricted: false,
  screenDiagnosis: {
    state: 'denied',
    reasons: ['identity-changed'],
    action: 'open-settings',
    duplicates: [],
    grantedFor: null,
    repairFailed: false
  },
  identity: { version: '2.12.0', cdhash: 'abc', teamId: '', adhoc: true },
  appBundlePath: '/Applications/Metis QA.app'
})

const windows = (): PlatformPermissions => ({
  microphone: 'granted',
  screenRecording: 'granted'
})

describe('samePlatformPermissions', () => {
  it('treats key order and omitted undefined fields as the same object', () => {
    const a = mac()
    const b: PlatformPermissions = {
      appBundlePath: a.appBundlePath,
      identity: a.identity,
      screenDiagnosis: a.screenDiagnosis,
      microphoneRestricted: false,
      accessibility: 'unknown',
      screenRecording: 'denied',
      microphone: 'granted'
    }
    expect(samePlatformPermissions(a, b)).toBe(true)
    expect(samePlatformPermissions(windows(), { ...windows(), accessibility: undefined })).toBe(true)
  })

  it('notices a status, a diagnosis, a null identity, or a Windows field the Mac build omits', () => {
    expect(samePlatformPermissions(mac(), { ...mac(), microphone: 'denied' })).toBe(false)
    const changed = mac()
    changed.screenDiagnosis = { ...changed.screenDiagnosis!, repairFailed: true }
    expect(samePlatformPermissions(mac(), changed)).toBe(false)
    expect(samePlatformPermissions(mac(), { ...mac(), identity: null })).toBe(false)
    expect(samePlatformPermissions(windows(), { ...windows(), accessibility: 'not-required' })).toBe(false)
    expect(samePlatformPermissions(mac(), { ...mac(), appBundlePath: '' })).toBe(false)
  })

  it('does not throw on an empty object or a nested empty diagnosis list', () => {
    const empty = {} as PlatformPermissions
    expect(samePlatformPermissions(empty, empty)).toBe(true)
    const bare = windows()
    bare.screenDiagnosis = {
      state: 'not-asked',
      reasons: [],
      action: 'none',
      duplicates: [],
      grantedFor: null,
      repairFailed: false
    }
    expect(samePlatformPermissions(bare, { ...bare, screenDiagnosis: { ...bare.screenDiagnosis } })).toBe(true)
  })
})

describe('applyPermissionPoll', () => {
  it('returns the same reference when nothing changed, and the next one when a field did', () => {
    const prev = mac()
    expect(applyPermissionPoll(prev, { ...mac() }, 1, 1)).toBe(prev)
    const next = { ...mac(), microphone: 'denied' as const }
    expect(applyPermissionPoll(prev, next, 1, 1)).toBe(next)
  })

  it('drops a stale reply, a non-finite ticket, and keeps null until the current reply arrives', () => {
    const prev = windows()
    const late = { ...windows(), screenRecording: 'denied' as const }
    expect(applyPermissionPoll(prev, late, 1, 2)).toBe(prev)
    expect(applyPermissionPoll(prev, late, Number.NaN, Number.NaN)).toBe(prev)
    expect(applyPermissionPoll(null, late, 1, 2)).toBeNull()
    expect(applyPermissionPoll(null, late, 2, 2)).toBe(late)
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app } from 'electron'
import { InputSessionAuthority } from './input-session-authority'
import { createListeningStateHandler } from './listening-state-ipc'
import { acceptLiveSpeakerTransition, type MeetingPhaseTransitionDeps } from './lifecycle/meeting-phase-wiring'
import { readModuleSource } from '../test-helpers/module-source'

vi.mock('electron')

const AZURE_ENV = ['AZURE_CLIENT_ID', 'AZURE_TENANT_ID', 'ASKTOTO_ALLOWED_DOMAIN', 'ASKTOTO_REQUIRE_AUTH']

function transitionDeps(sessions: InputSessionAuthority): MeetingPhaseTransitionDeps {
  return {
    isClosing: () => sessions.isClosing,
    powerHooksReady: () => true,
    hasMeetingReservation: () => sessions.hasMeetingReservation,
    meetingStartedAt: () => sessions.meetingStartedAt,
    reserveMeeting: (startedAt) => sessions.reserveMeeting(startedAt),
    releaseMeeting: (startedAt, options) => sessions.releaseMeeting(startedAt, options),
    hardStopMeetingCapture: () => undefined,
    bumpContextRevision: () => undefined,
    setCaptureOwnerWebContentsId: () => undefined,
    currentWebContentsId: () => 1,
    revokeMeetingStartGrants: () => undefined,
    revokeMeetingMicGrants: () => undefined,
    closeLiveSpeakerReceipt: () => undefined,
    cleanupExpiredLiveSpeakerReceipts: () => undefined,
    admitLiveSpeaker: () => undefined,
    highWater: () => 0,
    setHighWater: () => undefined
  }
}

function functionBody(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`)
  expect(start, `missing function ${name}`).toBeGreaterThan(-1)
  const open = source.indexOf('{', start)
  let depth = 0
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`unclosed function ${name}`)
}

function hookCallAt(body: string): number {
  const hits = ['leave()', 'beforeSessionClear()', 'beforeSessionClear?.()']
    .map((mark) => body.indexOf(mark))
    .filter((at) => at >= 0)
  return hits.length === 0 ? -1 : Math.min(...hits)
}

describe('lock, sleep, and window replacement leave without a second stop', () => {
  it.each(['screen-locked', 'system-suspend', 'owner-replaced'] as const)(
    'a %s hard stop rejects the later Listen stop and does not call onMeetingStop',
    async (reason) => {
      const sessions = new InputSessionAuthority()
      expect(sessions.reserveMeeting(10)).toBe(true)
      expect(sessions.markMeetingCapturing(10)).toBe(true)
      expect(sessions.releaseMeeting(10, { hardStop: true, reason })).toBe(true)
      const onMeetingStop = vi.fn()
      const setListeningActive = vi.fn()
      const handler = createListeningStateHandler({
        assertMainWindow: () => undefined,
        requireAuth: () => true,
        acceptTransition: (change, authorizeStart) =>
          acceptLiveSpeakerTransition(transitionDeps(sessions), change, authorizeStart),
        consumeMeetingStartActivation: () => true,
        setListeningActive,
        setTrayRecording: () => undefined,
        setRecordingPowerSaveBlock: () => undefined,
        onMeetingStart: () => undefined,
        onMeetingStop,
        releaseParakeet: async () => undefined,
        releaseSpeakerEmbedding: async () => undefined
      })
      await expect(handler({}, { on: false, startedAt: 10 })).resolves.toBe(false)
      expect(onMeetingStop).not.toHaveBeenCalled()
      expect(setListeningActive).not.toHaveBeenCalled()
    }
  )

  it('an accepted Listen stop still calls onMeetingStop once', async () => {
    const sessions = new InputSessionAuthority()
    expect(sessions.reserveMeeting(10)).toBe(true)
    expect(sessions.markMeetingCapturing(10)).toBe(true)
    const onMeetingStop = vi.fn()
    const handler = createListeningStateHandler({
      assertMainWindow: () => undefined,
      requireAuth: () => true,
      acceptTransition: (change, authorizeStart) =>
        acceptLiveSpeakerTransition(transitionDeps(sessions), change, authorizeStart),
      consumeMeetingStartActivation: () => true,
      setListeningActive: () => undefined,
      setTrayRecording: () => undefined,
      setRecordingPowerSaveBlock: () => undefined,
      onMeetingStart: () => undefined,
      onMeetingStop,
      releaseParakeet: async () => undefined,
      releaseSpeakerEmbedding: async () => undefined
    })
    await expect(handler({}, { on: false, startedAt: 10 })).resolves.toBe(true)
    expect(onMeetingStop).toHaveBeenCalledTimes(1)
  })

  it('noteRecordingOff asks presence to leave on the same callback', () => {
    const index = readModuleSource(__dirname, './index').text
    const at = index.indexOf('noteRecordingOff:')
    expect(at).toBeGreaterThan(-1)
    const line = index.slice(at, index.indexOf('\n', at))
    expect(line).toContain('noteListening(false)')
    expect(line).toContain('teamsMeetingPresence.onStop()')
  })
})

describe('session clear leaves before the token cache is deleted', () => {
  let ud: string
  let releaseHold: (() => void) | null = null
  let auth: typeof import('./auth')

  const cachePath = (): string => join(ud, 'msal-cache.bin')
  const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

  beforeEach(async () => {
    ud = mkdtempSync(join(tmpdir(), 'asktoto-presence-clear-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? ud : join(ud, name)
    )
    for (const key of AZURE_ENV) delete process.env[key]
    auth = await import('./auth')
    expect(typeof auth.setBeforeSessionClear, 'setBeforeSessionClear is not exported').toBe('function')
    auth.setBeforeSessionClear(null)
  })

  afterEach(async () => {
    releaseHold?.()
    releaseHold = null
    auth?.setBeforeSessionClear?.(null)
    await settle()
    rmSync(ud, { recursive: true, force: true })
    for (const key of AZURE_ENV) delete process.env[key]
  })

  it('keeps the cache until the leave hook settles, and ignores a second clear', async () => {
    const { encryptSecret } = await import('./secrets')
    const sessionFile = join(ud, 'auth-session.bin')
    writeFileSync(
      sessionFile,
      encryptSecret(JSON.stringify({ email: 'fixture-user', domain: 'fixture', tid: 'tid', at: Date.now() })),
      { mode: 0o600 }
    )
    writeFileSync(cachePath(), 'fixture', { mode: 0o600 })
    expect(auth.authStatus().signedIn).toBe(true)
    let calls = 0
    const held = new Promise<void>((resolve) => {
      releaseHold = resolve
    })
    auth.setBeforeSessionClear(() => {
      calls += 1
      return held
    })
    auth.signOut()
    auth.signOut()
    expect(calls).toBe(1)
    expect(auth.authStatus().signedIn).toBe(true)
    expect(existsSync(sessionFile)).toBe(true)
    expect(existsSync(cachePath())).toBe(true)
    releaseHold?.()
    releaseHold = null
    await held
    await settle()
    expect(auth.authStatus().signedIn).toBe(false)
    expect(existsSync(sessionFile)).toBe(false)
    expect(existsSync(cachePath())).toBe(false)
  })

  it('still drops the cache when the profile is reset during the leave hook', async () => {
    writeFileSync(cachePath(), 'fixture', { mode: 0o600 })
    auth.setBeforeSessionClear(() => {
      auth.resetSpeechAuthProfile()
      return Promise.resolve()
    })
    auth.signOut()
    await settle()
    expect(existsSync(cachePath())).toBe(false)
  })

  it('deletes the cache before signOut returns when no leave hook is registered', () => {
    writeFileSync(cachePath(), 'fixture', { mode: 0o600 })
    auth.signOut()
    expect(existsSync(cachePath())).toBe(false)
  })

  it('still deletes the cache when the leave hook throws or rejects', async () => {
    writeFileSync(cachePath(), 'fixture', { mode: 0o600 })
    auth.setBeforeSessionClear(() => {
      throw new Error('leave failed')
    })
    expect(() => auth.signOut()).not.toThrow()
    await settle()
    expect(existsSync(cachePath())).toBe(false)

    writeFileSync(cachePath(), 'fixture', { mode: 0o600 })
    auth.setBeforeSessionClear(() => Promise.reject(new Error('leave failed')))
    expect(() => auth.signOut()).not.toThrow()
    await settle()
    await settle()
    expect(existsSync(cachePath())).toBe(false)
  })

  it('runs the leave hook again after the previous clear has finished', async () => {
    writeFileSync(cachePath(), 'fixture', { mode: 0o600 })
    let calls = 0
    auth.setBeforeSessionClear(() => {
      calls += 1
      return Promise.resolve()
    })
    auth.signOut()
    await settle()
    writeFileSync(cachePath(), 'fixture', { mode: 0o600 })
    auth.signOut()
    await settle()
    expect(calls).toBe(2)
    expect(existsSync(cachePath())).toBe(false)
  })

  it('calls the before-hook inside clearSession before the session and the cache are dropped', () => {
    const authSrc = readModuleSource(__dirname, './auth').text
    const body = functionBody(authSrc, 'clearSession')
    const call = hookCallAt(body)
    expect(body).toContain('beforeSessionClear')
    expect(call).toBeGreaterThan(-1)
    expect(body.indexOf('session = null')).toBeGreaterThan(call)
    expect(body.indexOf('msalCachePath()')).toBeGreaterThan(call)
  })

  it('registers the presence leave on the session-clear hook', () => {
    const index = readModuleSource(__dirname, './index').text
    expect(index).toContain('setBeforeSessionClear(() => teamsMeetingPresence.finishExit())')
  })
})

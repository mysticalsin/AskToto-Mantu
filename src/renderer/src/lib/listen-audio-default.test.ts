import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS } from '@shared/ipc'
import type { PlatformPermissions, ScreenDiagnosisState } from '@shared/screen-permission'
import { OperatorGateToast } from '../components/OperatorGateToast'
import {
  defaultListenPreflight,
  LISTEN_RIGHTS_MSG,
  listenPreflight,
  startUnlessRightsOff
} from './listen-preflight'
import { runListenToggle, type StartWatchdog } from './listen-toggle'

vi.mock('./keys', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./keys')>()),
  isWindows: false
}))

function installed(value: unknown, present = true): 'mic' | 'system' | 'both' {
  const raw: Record<string, unknown> = { ...DEFAULT_SETTINGS }
  if (present) raw.audioSource = value
  else delete raw.audioSource
  return BaseSettingsSchema.parse(raw).audioSource
}

function perms(
  state: ScreenDiagnosisState | string,
  screenRecording: PlatformPermissions['screenRecording'] = 'denied'
): PlatformPermissions {
  return {
    microphone: 'granted',
    screenRecording,
    screenDiagnosis: {
      state: state as ScreenDiagnosisState,
      reasons: [],
      action: 'none',
      duplicates: [],
      grantedFor: null,
      repairFailed: false
    }
  }
}

const watchdog = (): StartWatchdog => ({ arm: vi.fn(), disarm: vi.fn(), dispose: vi.fn() })

async function preflight(source: string, state: ScreenDiagnosisState | string, windows = false) {
  return listenPreflight({ source, windows, getPermissions: async () => perms(state) })
}

describe('first Listen prompts when meeting audio is on and the OS right is missing', () => {
  it('a new install on macOS shows the short prompt and does not start', async () => {
    const source = installed(undefined, false)
    expect(source).toBe('both')
    for (const state of ['not-asked', 'denied', 'needs-relaunch', 'not-effective', 'restricted'] as const) {
      expect(await preflight(source, state)).toBe('fix')
    }
    const start = vi.fn()
    const notify = vi.fn()
    const w = globalThis as unknown as { window?: unknown }
    const prev = w.window
    w.window = { toto: { getPermissions: async () => perms('not-asked') } }
    try {
      expect(await defaultListenPreflight(source)).toBe('fix')
      startUnlessRightsOff(source, notify, start)
      await new Promise((resolve) => setTimeout(resolve, 0))
    } finally {
      w.window = prev
    }
    expect(start).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith(LISTEN_RIGHTS_MSG)
    expect(LISTEN_RIGHTS_MSG).toBe('Meeting audio is off. Turn it on to hear the other side of the call.')
    expect(LISTEN_RIGHTS_MSG).not.toMatch(/System Settings|transcript|\/Users\/|@/)

    const actions = {
      startListen: vi.fn(),
      endReview: vi.fn(),
      notify: vi.fn(),
      watchdog: watchdog(),
      preflight: () => defaultListenPreflight(source)
    }
    w.window = { toto: { getPermissions: async () => perms('denied', 'unknown') } }
    try {
      runListenToggle({ listening: false, stopInProgress: false }, actions)
      await new Promise((resolve) => setTimeout(resolve, 0))
    } finally {
      w.window = prev
    }
    expect(actions.notify).toHaveBeenCalledWith(LISTEN_RIGHTS_MSG)
    expect(actions.startListen).not.toHaveBeenCalled()
    expect(actions.watchdog.arm).not.toHaveBeenCalled()

    const html = renderToStaticMarkup(
      createElement(OperatorGateToast, { message: LISTEN_RIGHTS_MSG, onDismiss: () => undefined })
    )
    expect(html).toContain('role="alert"')
    expect(html).toContain('aria-live="assertive"')
    expect(html).toContain(LISTEN_RIGHTS_MSG)
    expect(html).toContain('Meeting audio')
  })

  it('keeps an explicit mic off, so a missing screen right does not prompt', async () => {
    const source = installed('mic')
    expect(source).toBe('mic')
    expect(await preflight(source, 'not-asked')).toBe('start')
    expect(await preflight(source, 'denied')).toBe('start')
    const start = vi.fn()
    const notify = vi.fn()
    startUnlessRightsOff(source, notify, start)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(start).toHaveBeenCalledTimes(1)
    expect(notify).not.toHaveBeenCalled()
  })

  it('starts on Windows without a screen prompt when the saved source includes system audio', async () => {
    const fresh = installed(undefined, false)
    expect(fresh).toBe('both')
    expect(await preflight(fresh, 'denied', true)).toBe('start')
    expect(await preflight(installed(undefined, true), 'not-asked', true)).toBe('start')
    expect(await preflight(installed('system'), 'restricted', true)).toBe('start')
    expect(await preflight(installed('both'), 'denied', true)).toBe('start')
  })

  it('starts when the right is granted, and when the permission read fails', async () => {
    const source = installed(undefined, false)
    expect(await preflight(source, 'granted')).toBe('start')
    const thrown = await listenPreflight({
      source,
      windows: false,
      getPermissions: async () => {
        throw new Error('ipc down')
      }
    })
    expect(thrown).toBe('start')
    const empty = await listenPreflight({
      source,
      windows: false,
      getPermissions: async () => ({}) as PlatformPermissions
    })
    expect(empty).toBe('fix')
    const nullPerms = await listenPreflight({
      source,
      windows: false,
      getPermissions: async () => null as unknown as PlatformPermissions
    })
    expect(nullPerms).toBe('start')
  })

  it('waits out a slow permission read, then prompts once the answer is not granted', async () => {
    const source = installed(undefined, false)
    expect(source).toBe('both')
    let resolvePerms: (value: PlatformPermissions) => void = () => undefined
    let settled = false
    const pending = listenPreflight({
      source,
      windows: false,
      getPermissions: () =>
        new Promise((resolve) => {
          resolvePerms = resolve
        })
    })
    void pending.then(() => {
      settled = true
    })
    await Promise.resolve()
    expect(settled).toBe(false)
    resolvePerms(perms('not-asked', 'unknown'))
    expect(await pending).toBe('fix')
    expect(settled).toBe(true)
  })

  it('two in-flight reads keep their own answers', async () => {
    const source = installed(undefined, false)
    expect(source).toBe('both')
    const answers: Array<(value: PlatformPermissions) => void> = []
    const read = () =>
      new Promise<PlatformPermissions>((resolve) => {
        answers.push(resolve)
      })
    const first = listenPreflight({ source, windows: false, getPermissions: read })
    const second = listenPreflight({ source, windows: false, getPermissions: read })
    expect(answers).toHaveLength(2)
    answers[0](perms('denied'))
    answers[1](perms('granted'))
    expect(await first).toBe('fix')
    expect(await second).toBe('start')
  })

  it('treats an unknown diagnosis as missing, and a granted flag without a diagnosis as granted', async () => {
    const source = installed(undefined, true)
    expect(source).toBe('both')
    expect(await preflight(source, 'bogus')).toBe('fix')
    expect(await preflight(source, ' GRANTED')).toBe('fix')
    const grantedFlag = await listenPreflight({
      source,
      windows: false,
      getPermissions: async () => ({ microphone: 'denied', screenRecording: 'granted' })
    })
    expect(grantedFlag).toBe('start')
    const unknownFlag = await listenPreflight({
      source,
      windows: false,
      getPermissions: async () => ({ microphone: 'unknown', screenRecording: 'unknown' })
    })
    expect(unknownFlag).toBe('fix')
  })
})

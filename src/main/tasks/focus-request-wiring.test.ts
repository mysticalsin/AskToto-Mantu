import { describe, expect, it, vi } from 'vitest'

/** The window of Métis that has the keyboard, as Electron reports it. */
const metis = vi.hoisted(() => ({ typingIn: null as object | null }))
vi.mock('electron', () => ({ globalShortcut: {}, BrowserWindow: { getFocusedWindow: () => metis.typingIn } }))
vi.mock('../lifecycle/overlay-native-dialog', () => ({ showOverlayMessageBox: vi.fn() }))
vi.mock('../logger', () => ({ auditLog: vi.fn() }))

import { showOverlayMessageBox } from '../lifecycle/overlay-native-dialog'
import {
  createDesktopActionFocusStep,
  createFocusDecisionDialog,
  createGlobalShortcutEscapeSource,
  releasingEscapeSource
} from './focus-request-wiring'

describe('Escape source on Electron globalShortcut (G40)', () => {
  it('registers Escape only while armed and releases it on disarm', () => {
    const registered = new Set<string>()
    const shortcuts = {
      isRegistered: (key: string) => registered.has(key),
      register: (key: string) => (registered.add(key), true),
      unregister: (key: string) => void registered.delete(key)
    }
    const disarm = createGlobalShortcutEscapeSource(shortcuts).arm(() => undefined)
    expect(registered.has('Escape')).toBe(true)
    disarm?.()
    expect(registered.has('Escape')).toBe(false)
  })

  it('does not take Escape from another owner, and a refused registration is not armed', () => {
    const taken = { isRegistered: () => true, register: vi.fn(() => true), unregister: vi.fn() }
    expect(createGlobalShortcutEscapeSource(taken).arm(() => undefined)).toBeNull()
    expect(taken.register).not.toHaveBeenCalled()
    const refused = { isRegistered: () => false, register: () => false, unregister: vi.fn() }
    expect(createGlobalShortcutEscapeSource(refused).arm(() => undefined)).toBeNull()
    const throws = {
      isRegistered: () => false,
      register: () => {
        throw new Error('no')
      },
      unregister: vi.fn()
    }
    expect(createGlobalShortcutEscapeSource(throws).arm(() => undefined)).toBeNull()
  })
})

describe('an Escape release hook runs before the hold (G38)', () => {
  it('releases the helper first, then runs the hold, and keeps the hold when the release throws', () => {
    const order: string[] = []
    let fire: () => void = () => undefined
    const inner = { arm: (cb: () => void) => ((fire = cb), () => order.push('disarmed')) }
    const source = releasingEscapeSource(inner, () => order.push('released'))
    const disarm = source.arm(() => order.push('hold'))
    fire()
    expect(order).toEqual(['released', 'hold'])
    disarm?.()
    expect(order).toEqual(['released', 'hold', 'disarmed'])

    const throwing = releasingEscapeSource(inner, () => {
      throw new Error('gone')
    })
    const held: string[] = []
    throwing.arm(() => held.push('hold'))
    fire()
    expect(held).toEqual(['hold'])
  })

  it('stays unarmed when Escape cannot be armed', () => {
    expect(releasingEscapeSource({ arm: () => null }, () => undefined).arm(() => undefined)).toBeNull()
  })
})

describe('focus decision dialog (G40)', () => {
  const box = (response: number) => vi.fn(async () => ({ response }))
  const timers = { set: vi.fn(() => 1), clear: vi.fn() }
  /** A box nobody answers. It must not stay on the screen when its answer no longer counts. */
  const unanswered = () => {
    let signal: AbortSignal | undefined
    const show = (options: { signal?: AbortSignal }): Promise<never> => {
      signal = options.signal
      return new Promise(() => undefined)
    }
    return { show, closed: () => signal?.aborted }
  }

  it('names the app from a fixed label, defaults to not now, and only the explicit button grants', async () => {
    const showMessageBox = box(1)
    const decide = createFocusDecisionDialog({ showMessageBox, timers })
    expect(await decide({ actionId: 'desktop.photo_booth_capture' }, new AbortController().signal)).toBe('granted')
    const options = (showMessageBox.mock.calls[0] as unknown[])[0] as {
      message: string
      defaultId: number
      cancelId: number
    }
    expect(options.message).toContain('Photo Booth')
    expect(options.defaultId).toBe(0)
    expect(options.cancelId).toBe(0)
    expect(
      await createFocusDecisionDialog({ showMessageBox: box(0), timers })(
        { actionId: 'x' },
        new AbortController().signal
      )
    ).toBe('declined')
  })

  it('counts a Stop before or during the question as declined', async () => {
    const controller = new AbortController()
    controller.abort()
    const showMessageBox = box(1)
    expect(await createFocusDecisionDialog({ showMessageBox, timers })({ actionId: 'x' }, controller.signal)).toBe(
      'declined'
    )
    expect(showMessageBox).not.toHaveBeenCalled()

    const live = new AbortController()
    const open = unanswered()
    const pending = createFocusDecisionDialog({ showMessageBox: open.show, timers })({ actionId: 'x' }, live.signal)
    live.abort()
    expect(await pending).toBe('declined')
    expect(open.closed()).toBe(true)
  })

  it('counts the time limit as declined', async () => {
    let fire: () => void = () => undefined
    const fakeTimers = { set: (cb: () => void) => ((fire = cb), 1), clear: vi.fn() }
    const open = unanswered()
    const pending = createFocusDecisionDialog({ showMessageBox: open.show, timers: fakeTimers })(
      { actionId: 'x' },
      new AbortController().signal
    )
    expect(open.closed()).toBe(false)
    fire()
    expect(await pending).toBe('declined')
    expect(open.closed()).toBe(true)
  })
})

describe('the keyboard after a refused question', () => {
  const METIS = { pid: 1, windowId: 'com.mantu.asktoto' }
  const EDITOR = { pid: 42, windowId: 'com.example.editor' }
  const MAIL = { pid: 77, windowId: 'com.example.mail' }
  type App = typeof METIS | null

  /** The person is in `before`. The question opens, `meanwhile` happens, and it ends by a press or by Stop. */
  async function refused(before: App, meanwhile: { front: App; typing: boolean }, end: 'Not now' | 'Stop') {
    let front = before
    const stop = new AbortController()
    const activatePid = vi.fn(async (_pid: number) => true)
    vi.mocked(showOverlayMessageBox).mockImplementation(async () => {
      front = meanwhile.front
      metis.typingIn = meanwhile.typing ? {} : null
      if (end === 'Not now') return { response: 0, checkboxChecked: false }
      stop.abort()
      return new Promise(() => undefined)
    })
    const step = createDesktopActionFocusStep({
      platform: 'darwin',
      ownPid: METIS.pid,
      frontmost: () => front,
      activatePid,
      blurWindow: vi.fn(),
      preflight: async () => ({ ok: true })
    })
    const request = { id: 'desktop.photo_booth_capture', args: {} } as const
    const result = await step.run(request, { viaGrant: false, signal: stop.signal, stop: vi.fn() })
    expect(result).toMatchObject({ ok: false, reason: end === 'Stop' ? 'focus_stopped' : 'focus_declined' })
    return activatePid.mock.calls.flat()
  }

  it('goes back to the app the person was in', async () => {
    expect(await refused(EDITOR, { front: METIS, typing: false }, 'Not now')).toEqual([EDITOR.pid])
    // With the question gone, the system may already have given the keyboard to a window of Métis.
    expect(await refused(EDITOR, { front: METIS, typing: true }, 'Not now')).toEqual([EDITOR.pid])
    expect(await refused(EDITOR, { front: METIS, typing: false }, 'Stop')).toEqual([EDITOR.pid])
  })

  it('stays with a person who is busy in another app or in Métis when the question closes by itself', async () => {
    expect(await refused(EDITOR, { front: MAIL, typing: false }, 'Stop')).toEqual([])
    expect(await refused(EDITOR, { front: METIS, typing: true }, 'Stop')).toEqual([])
  })

  it('stays in Métis when no other app was in front, or none is known', async () => {
    expect(await refused(METIS, { front: METIS, typing: false }, 'Not now')).toEqual([])
    expect(await refused(null, { front: METIS, typing: false }, 'Not now')).toEqual([])
  })
})

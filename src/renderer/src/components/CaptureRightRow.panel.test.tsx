/**
 * Settings rows: Test and Check move to a visible in-flight state immediately, then settle, and a rights
 * poll must not wipe that result.
 */
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { elementsOf, mountComponent, textOf, type El, type Mounted } from '../test-helpers/hook-runtime'
import { MEETING_LIVE_POLL_MS, setMeetingLive } from '../lib/capture-rights-flow'
import { PermissionsSection } from '../features/settings/PermissionsSection'
import { CaptureRightFix } from './CaptureRightRow'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const api = vi.hoisted(() => ({
  runMicLevelTest: vi.fn(),
  runBrowserMeetingAudioTest: vi.fn(),
  windows: false
}))

vi.mock('../lib/keys', async (original) => ({
  ...(await original<typeof import('../lib/keys')>()),
  get isWindows() {
    return api.windows
  }
}))

vi.mock('../lib/mic-level-test', () => ({
  MIC_LEVEL_TEST_BUDGET_MS: 3000,
  runMicLevelTest: api.runMicLevelTest,
  browserMicLevelDeps: () => ({
    open: async () => {
      throw new Error('unused')
    },
    createProbe: () => ({ peak: () => 0, close: () => undefined }),
    wait: async () => undefined,
    now: () => 0
  })
}))

vi.mock('../lib/meeting-audio-test', () => ({
  runBrowserMeetingAudioTest: api.runBrowserMeetingAudioTest
}))

const SILENT = 'No sound came through. Check your microphone, then test again.'
const HEARD = 'Your microphone is picking you up.'
const BLOCKED_AUDIO = 'The system would not let Métis capture the meeting audio. Allow it, then test again.'
const NOT_ARMED =
  'Audio capture was not switched on, so nothing was tested. Stop Listening if it is running, then test again.'
const HELP = 'switched on in the list'
const PERMS = {
  microphone: 'granted',
  screenRecording: 'granted',
  accessibility: 'granted',
  screenDiagnosis: {
    state: 'granted',
    reasons: [],
    action: 'none',
    duplicates: [],
    grantedFor: null,
    repairFailed: false
  }
}

type Host = Mounted<Record<string, never>>
type Toto = {
  getPermissions: ReturnType<typeof vi.fn>
  captureRightTestScreen: ReturnType<typeof vi.fn>
  captureRightAsk: ReturnType<typeof vi.fn>
  screenCaptureCheck: ReturnType<typeof vi.fn>
}

function expandTree(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map((child) => expandTree(child))
  if (!isValidElement(node)) return node
  const el = node as ReactElement<{ children?: ReactNode }>
  if (typeof el.type === 'function') return expandTree((el.type as (props: unknown) => ReactNode)(el.props))
  if (el.props.children === undefined || el.props.children === null) return el
  return { ...el, props: { ...el.props, children: expandTree(el.props.children) } }
}

function SettingsHarness(): ReactNode {
  return expandTree(createElement(PermissionsSection))
}

function installWindow(): { toto: Toto; focus: () => void } {
  const listeners = new Map<string, Set<() => void>>()
  const toto: Toto = {
    getPermissions: vi.fn(async () => PERMS),
    captureRightTestScreen: vi.fn(),
    captureRightAsk: vi.fn(async () => ({ outcome: 'opened-settings' })),
    screenCaptureCheck: vi.fn()
  }
  vi.stubGlobal('window', {
    toto,
    localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
    addEventListener: (type: string, fn: () => void) => {
      const set = listeners.get(type) ?? new Set()
      set.add(fn)
      listeners.set(type, set)
    },
    removeEventListener: (type: string, fn: () => void) => listeners.get(type)?.delete(fn)
  })
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  })
  return {
    toto,
    focus: () => {
      for (const fn of [...(listeners.get('focus') ?? [])]) fn()
    }
  }
}

const later = <T,>(ms: number, value: T): Promise<T> => new Promise((resolve) => setTimeout(() => resolve(value), ms))

let mounted: Host | null = null
let env: ReturnType<typeof installWindow>

function mount(): Host {
  mounted?.unmount()
  mounted = mountComponent(SettingsHarness as () => unknown, {})
  return mounted
}

function buttons(m: Host, label: string): El[] {
  return m.all().filter((e) => e.type === 'button' && textOf(e).trim() === label)
}

async function press(m: Host, label: string): Promise<void> {
  const found = buttons(m, label)
  expect(found, m.text()).toHaveLength(1)
  found[0]!.props.onClick()
  await m.settle()
}

function stateOf(m: Host, kind: string): string | undefined {
  return m.one((e) => e.props['data-capture-right'] === kind, kind).props['data-test-state'] as string | undefined
}

function rowText(m: Host, kind: string): string {
  return textOf(m.one((e) => e.props['data-capture-right'] === kind, kind))
}

async function ready(m: Host): Promise<void> {
  await m.settle()
  expect(buttons(m, 'Test meeting audio'), m.text()).toHaveLength(1)
}

function listeningDocument(on: boolean): void {
  const doc = document as { querySelector?: (selector: string) => unknown }
  doc.querySelector = (selector: string) =>
    on && selector === '[data-bar-listening="true"]' ? { listening: true } : null
}

function toneMock(): { armAudio: ReturnType<typeof vi.fn>; playTone: ReturnType<typeof vi.fn> } {
  const armAudio = vi.fn(async () => true)
  const playTone = vi.fn()
  api.runBrowserMeetingAudioTest.mockImplementation(async () => {
    await armAudio(true, 'self-test')
    playTone()
    await armAudio(false, 'self-test')
    return { state: 'passed' }
  })
  return { armAudio, playTone }
}

beforeEach(() => {
  mounted = null
  setMeetingLive(false)
  api.windows = false
  api.runMicLevelTest.mockReset()
  api.runBrowserMeetingAudioTest.mockReset()
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] })
  env = installWindow()
})

afterEach(() => {
  mounted?.unmount()
  mounted = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Settings capture tests', () => {
  it('moves Microphone to testing immediately, then shows the silence result through a poll', async () => {
    api.runMicLevelTest.mockImplementation(() => later(3000, 'silent'))
    const m = mount()
    await ready(m)
    expect(stateOf(m, 'microphone')).toBe('idle')
    await press(m, 'Test')
    expect(stateOf(m, 'microphone')).toBe('testing')
    expect(rowText(m, 'microphone')).toContain('Testing…')
    await vi.advanceTimersByTimeAsync(3000)
    await m.settle()
    expect(stateOf(m, 'microphone')).toBe('failed')
    expect(rowText(m, 'microphone')).toContain(SILENT)
    const calls = env.toto.getPermissions.mock.calls.length
    await vi.advanceTimersByTimeAsync(2000)
    await m.settle()
    env.focus()
    await m.settle()
    expect(env.toto.getPermissions.mock.calls.length).toBeGreaterThan(calls)
    expect(stateOf(m, 'microphone')).toBe('failed')
    expect(rowText(m, 'microphone')).toContain(SILENT)
  })

  it('a rejected microphone test settles blocked instead of staying on Testing…', async () => {
    api.runMicLevelTest.mockRejectedValue(new Error('no device'))
    const m = mount()
    await ready(m)
    await press(m, 'Test')
    expect(stateOf(m, 'microphone')).toBe('blocked')
    expect(rowText(m, 'microphone')).toContain('could not be opened')
  })

  it('ignores a second Microphone click while the first test is still running', async () => {
    api.runMicLevelTest.mockImplementation(() => later(3000, 'heard'))
    const m = mount()
    await ready(m)
    const test = buttons(m, 'Test')
    expect(test).toHaveLength(1)
    test[0]!.props.onClick()
    test[0]!.props.onClick()
    await m.settle()
    expect(api.runMicLevelTest).toHaveBeenCalledTimes(1)
    expect(stateOf(m, 'microphone')).toBe('testing')
    await vi.advanceTimersByTimeAsync(3000)
    await m.settle()
    expect(stateOf(m, 'microphone')).toBe('passed')
    expect(rowText(m, 'microphone')).toContain(HEARD)
  })

  it('moves Test meeting audio to testing, then blocked with a reason a poll cannot clear', async () => {
    api.runBrowserMeetingAudioTest.mockImplementation(() => later(50, { state: 'blocked', reason: 'permission' }))
    const m = mount()
    await ready(m)
    expect(rowText(m, 'meetingAudio')).not.toContain(BLOCKED_AUDIO)
    expect(stateOf(m, 'meetingAudio')).toBe('idle')
    const test = buttons(m, 'Test meeting audio')
    test[0]!.props.onClick()
    test[0]!.props.onClick()
    await m.settle()
    expect(stateOf(m, 'meetingAudio')).toBe('testing')
    expect(api.runBrowserMeetingAudioTest).toHaveBeenCalledTimes(1)
    expect(buttons(m, 'Testing…')).toHaveLength(1)
    expect(buttons(m, 'Testing…')[0]!.props.disabled).toBe(true)
    await vi.advanceTimersByTimeAsync(50)
    await m.settle()
    expect(stateOf(m, 'meetingAudio')).toBe('blocked')
    expect(rowText(m, 'meetingAudio')).toContain(BLOCKED_AUDIO)
    expect(buttons(m, 'Open System Settings')).toHaveLength(1)
    const calls = env.toto.getPermissions.mock.calls.length
    await vi.advanceTimersByTimeAsync(2000)
    await m.settle()
    env.focus()
    await m.settle()
    expect(env.toto.getPermissions.mock.calls.length).toBeGreaterThan(calls)
    expect(stateOf(m, 'meetingAudio')).toBe('blocked')
    expect(rowText(m, 'meetingAudio')).toContain(BLOCKED_AUDIO)
    // One click is one try. A second click in the same turn must not open the "check the list" help.
    expect(rowText(m, 'meetingAudio')).not.toContain(HELP)
  })

  it('shows the not-armed sentence, and a focus event does not cancel an in-flight screen test', async () => {
    api.runBrowserMeetingAudioTest.mockResolvedValue({ state: 'blocked', reason: 'not-armed' })
    const m = mount()
    await ready(m)
    await press(m, 'Test meeting audio')
    expect(stateOf(m, 'meetingAudio')).toBe('blocked')
    expect(rowText(m, 'meetingAudio')).toContain(NOT_ARMED)
    expect(rowText(m, 'meetingAudio')).not.toContain(BLOCKED_AUDIO)
    env.toto.captureRightTestScreen.mockImplementation(() => later(30, { state: 'passed' }))
    await press(m, 'Test screen')
    expect(stateOf(m, 'screen')).toBe('testing')
    env.focus()
    await m.settle()
    expect(stateOf(m, 'screen')).toBe('testing')
    await vi.advanceTimersByTimeAsync(30)
    await m.settle()
    expect(stateOf(m, 'screen')).toBe('passed')
  })

  it('uses the same testing then passed path on Windows, without an accessibility row', async () => {
    api.windows = true
    api.runBrowserMeetingAudioTest.mockImplementation(() => later(15, { state: 'passed' }))
    const m = mount()
    await ready(m)
    expect(elementsOf(m.tree()).some((e) => e.props['data-capture-right'] === 'accessibility')).toBe(false)
    await press(m, 'Test meeting audio')
    expect(stateOf(m, 'meetingAudio')).toBe('testing')
    expect(buttons(m, 'Testing…')[0]!.props.disabled).toBe(true)
    await vi.advanceTimersByTimeAsync(15)
    await m.settle()
    expect(stateOf(m, 'meetingAudio')).toBe('passed')
    expect(buttons(m, 'Test meeting audio')).toHaveLength(1)
  })

  it('moves Test screen to testing, then Ready, and the re-test can run again', async () => {
    env.toto.captureRightTestScreen.mockImplementation(() => later(20, { state: 'passed' }))
    const m = mount()
    await ready(m)
    await press(m, 'Test screen')
    expect(stateOf(m, 'screen')).toBe('testing')
    expect(buttons(m, 'Testing…')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(20)
    await m.settle()
    expect(stateOf(m, 'screen')).toBe('passed')
    expect(rowText(m, 'screen')).toContain('Ready')
    expect(buttons(m, 'Test screen')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(2000)
    env.focus()
    await m.settle()
    expect(stateOf(m, 'screen')).toBe('passed')
    env.toto.captureRightTestScreen.mockImplementation(() => later(20, { state: 'passed' }))
    await press(m, 'Test screen')
    expect(stateOf(m, 'screen')).toBe('testing')
    await vi.advanceTimersByTimeAsync(20)
    await m.settle()
    expect(stateOf(m, 'screen')).toBe('passed')
  })

  it('a thrown screen test is blocked, and a hearing failure survives the poll only', async () => {
    env.toto.captureRightTestScreen.mockRejectedValueOnce(new Error('display down'))
    const m = mount()
    await ready(m)
    await press(m, 'Test screen')
    expect(stateOf(m, 'screen')).toBe('blocked')
    expect(rowText(m, 'screen')).toContain('could not start capturing your screen')
    env.toto.captureRightTestScreen.mockImplementation(() => later(10, { state: 'failed' }))
    await press(m, 'Test screen')
    expect(stateOf(m, 'screen')).toBe('testing')
    await vi.advanceTimersByTimeAsync(10)
    await m.settle()
    expect(stateOf(m, 'screen')).toBe('failed')
    await vi.advanceTimersByTimeAsync(2000)
    await m.settle()
    expect(stateOf(m, 'screen')).toBe('failed')
    env.focus()
    await m.settle()
    expect(stateOf(m, 'screen')).toBe('idle')
    expect(buttons(m, 'Test screen')).toHaveLength(1)
  })

  it('does not arm audio or play a tone when meeting audio is re-tested during a live meeting', async () => {
    const { armAudio, playTone } = toneMock()
    const m = mount()
    await ready(m)
    await press(m, 'Test meeting audio')
    expect(stateOf(m, 'meetingAudio')).toBe('passed')
    expect(armAudio).toHaveBeenCalledWith(true, 'self-test')
    expect(playTone).toHaveBeenCalledTimes(1)
    expect(armAudio).toHaveBeenCalledWith(false, 'self-test')
    armAudio.mockClear()
    playTone.mockClear()
    api.runBrowserMeetingAudioTest.mockClear()
    listeningDocument(true)
    const again = buttons(m, 'Test meeting audio')
    expect(again, m.text()).toHaveLength(1)
    again[0]!.props.onClick()
    await m.settle()
    expect(api.runBrowserMeetingAudioTest).not.toHaveBeenCalled()
    expect(armAudio).not.toHaveBeenCalled()
    expect(playTone).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(MEETING_LIVE_POLL_MS)
    await m.settle()
    expect(rowText(m, 'meetingAudio')).toContain('Stop the meeting to test')
    expect(rowText(m, 'meetingAudio')).toContain('Ready')
    expect(buttons(m, 'Test meeting audio')[0]!.props.disabled).toBe(true)
    expect(stateOf(m, 'meetingAudio')).toBe('passed')
    env.toto.captureRightTestScreen.mockResolvedValue({ state: 'passed' })
    await press(m, 'Test screen')
    expect(env.toto.captureRightTestScreen).toHaveBeenCalledTimes(1)
  })

  it('does not start meeting audio on Windows while the bar is already listening', async () => {
    api.windows = true
    listeningDocument(true)
    const { armAudio, playTone } = toneMock()
    const m = mount()
    await ready(m)
    expect(elementsOf(m.tree()).some((e) => e.props['data-capture-right'] === 'accessibility')).toBe(false)
    expect(rowText(m, 'meetingAudio')).toContain('Stop the meeting to test')
    expect(buttons(m, 'Test meeting audio')[0]!.props.disabled).toBe(true)
    await press(m, 'Test meeting audio')
    expect(api.runBrowserMeetingAudioTest).not.toHaveBeenCalled()
    expect(armAudio).not.toHaveBeenCalled()
    expect(playTone).not.toHaveBeenCalled()
    expect(stateOf(m, 'meetingAudio')).toBe('idle')
  })

  it('does not start Test meeting audio while the bar is already listening, and still tests the mic', async () => {
    listeningDocument(true)
    const { armAudio, playTone } = toneMock()
    const m = mount()
    await ready(m)
    expect(rowText(m, 'meetingAudio')).toContain('Stop the meeting to test')
    expect(buttons(m, 'Test meeting audio')[0]!.props.disabled).toBe(true)
    await press(m, 'Test meeting audio')
    expect(api.runBrowserMeetingAudioTest).not.toHaveBeenCalled()
    expect(armAudio).not.toHaveBeenCalled()
    expect(playTone).not.toHaveBeenCalled()
    expect(stateOf(m, 'meetingAudio')).toBe('idle')
    api.runMicLevelTest.mockResolvedValue('heard')
    await press(m, 'Test')
    expect(api.runMicLevelTest).toHaveBeenCalledTimes(1)
    expect(stateOf(m, 'microphone')).toBe('passed')
  })

  it('does not apply a screen result after the panel unmounts', async () => {
    let resolve: (value: { state: string }) => void = () => undefined
    env.toto.captureRightTestScreen.mockImplementation(() => new Promise((res) => { resolve = res }))
    const m = mount()
    await ready(m)
    await press(m, 'Test screen')
    expect(stateOf(m, 'screen')).toBe('testing')
    m.unmount()
    resolve({ state: 'passed' })
    await m.settle()
    const again = mount()
    await ready(again)
    expect(stateOf(again, 'screen')).toBe('idle')
  })
})

describe('inline Listen fix during a live meeting', () => {
  it('does not arm audio or play a tone from the degraded-capture button', async () => {
    listeningDocument(true)
    const { armAudio, playTone } = toneMock()
    mounted?.unmount()
    function Harness(): ReactNode {
      return expandTree(createElement(CaptureRightFix, { right: 'meetingAudio' }))
    }
    const m = mountComponent(Harness as () => unknown, {})
    mounted = m
    await m.settle()
    const test = buttons(m, 'Test meeting audio')
    expect(test, m.text()).toHaveLength(1)
    expect(test[0]!.props.disabled).toBe(true)
    test[0]!.props.onClick({ stopPropagation() {} })
    await m.settle()
    expect(api.runBrowserMeetingAudioTest).not.toHaveBeenCalled()
    expect(armAudio).not.toHaveBeenCalled()
    expect(playTone).not.toHaveBeenCalled()
  })
})

describe('row elements', () => {
  it('walks every capture row the settings panel rendered', async () => {
    const m = mount()
    await ready(m)
    expect(elementsOf(m.tree()).some((e) => e.props['data-capture-right'] === 'accessibility')).toBe(true)
  })
})

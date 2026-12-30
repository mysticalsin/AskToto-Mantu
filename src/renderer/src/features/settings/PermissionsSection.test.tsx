/**
 * Check screen capture: the result line enters checking on the click and settles on pass or error.
 */
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mountComponent, textOf, type El, type Mounted } from '../../test-helpers/hook-runtime'
import { PermissionsSection } from './PermissionsSection'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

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

const later = <T,>(ms: number, value: T): Promise<T> => new Promise((resolve) => setTimeout(() => resolve(value), ms))

let mounted: Host | null = null
let screenCaptureCheck: ReturnType<typeof vi.fn>

function mount(): Host {
  mounted?.unmount()
  mounted = mountComponent(SettingsHarness as () => unknown, {})
  return mounted
}

function checkLine(m: Host): El {
  return m.one((e) => typeof e.props['data-check-state'] === 'string', 'check status')
}

function buttons(m: Host, label: string): El[] {
  return m.all().filter((e) => e.type === 'button' && textOf(e).trim() === label)
}

beforeEach(() => {
  mounted = null
  screenCaptureCheck = vi.fn()
  vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'Date'] })
  vi.stubGlobal('window', {
    toto: {
      getPermissions: vi.fn(async () => PERMS),
      captureRightAsk: vi.fn(async () => ({ outcome: 'none' })),
      captureRightTestScreen: vi.fn(async () => ({ state: 'passed' })),
      screenCaptureCheck,
      repairScreenPermission: vi.fn(async () => ({ ok: true })),
      relaunch: vi.fn(async () => undefined)
    },
    localStorage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  })
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  })
})

afterEach(() => {
  mounted?.unmount()
  mounted = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Check screen capture', () => {
  it('enters checking immediately and settles passed within 3s', async () => {
    screenCaptureCheck.mockImplementation(() =>
      later(30, { ok: true, pass: 'probe', message: 'Screen capture works.', preview: 'a window' })
    )
    const m = mount()
    await m.settle()
    expect(checkLine(m).props['data-check-state']).toBe('idle')
    expect(checkLine(m).props.role).toBe('status')
    const button = buttons(m, 'Check screen capture')
    expect(button).toHaveLength(1)
    button[0]!.props.onClick()
    button[0]!.props.onClick()
    await m.settle()
    expect(screenCaptureCheck).toHaveBeenCalledTimes(1)
    expect(screenCaptureCheck).toHaveBeenCalledWith('probe')
    expect(checkLine(m).props['data-check-state']).toBe('checking')
    expect(buttons(m, 'Checking…')[0]!.props.disabled).toBe(true)
    expect(textOf(checkLine(m))).toContain('Checking…')
    await vi.advanceTimersByTimeAsync(30)
    await m.settle()
    expect(checkLine(m).props['data-check-state']).toBe('passed')
    expect(textOf(checkLine(m))).toContain('Screen capture works.')
    expect(textOf(checkLine(m))).toContain('a window')
    // The second check is an on-device read: the card must not promise an AI or a sent frame.
    expect(m.text()).toContain('nothing is sent')
    expect(m.text()).not.toMatch(/with AI|active API|Dust/)
    await vi.advanceTimersByTimeAsync(3000)
    await m.settle()
    expect(checkLine(m).props['data-check-state']).toBe('passed')
  })

  it('settles failed when the check rejects, and ignores the result after unmount', async () => {
    screenCaptureCheck.mockRejectedValueOnce(new Error('probe failed'))
    const m = mount()
    await m.settle()
    buttons(m, 'Check screen capture')[0]!.props.onClick()
    await m.settle()
    expect(checkLine(m).props['data-check-state']).toBe('failed')
    expect(checkLine(m).props.role).toBe('status')
    expect(m.text()).toContain('probe failed')
    let resolve: (value: { ok: boolean; pass: string; message: string }) => void = () => undefined
    screenCaptureCheck.mockImplementation(
      () =>
        new Promise((res) => {
          resolve = res
        })
    )
    buttons(m, 'Check again on this device')[0]!.props.onClick()
    await m.settle()
    expect(checkLine(m).props['data-check-state']).toBe('checking')
    m.unmount()
    resolve({ ok: true, pass: 'vision', message: 'late' })
    await Promise.resolve()
    const again = mount()
    await again.settle()
    expect(checkLine(again).props['data-check-state']).toBe('idle')
    expect(again.text()).not.toContain('late')
  })
})

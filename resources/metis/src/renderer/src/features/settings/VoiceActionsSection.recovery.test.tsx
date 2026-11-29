import { cloneElement, createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../components/CaptureRightRow', () => ({
  useAudioDeviceCounts: () => ({ input: 1, output: 0 })
}))
import type { PublicSettings } from '@shared/ipc'
import { DEFAULT_VOICE_ACTIONS_SETTINGS } from '@shared/voice-actions-settings'
import { VoiceActionsSection } from './VoiceActionsSection'

const hooks = vi.hoisted(() => ({
  slots: new Map<number, { current: unknown }>(),
  effects: new Map<number, () => void | (() => void)>(),
  next: 0
}))

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  const take = (): number => hooks.next++
  return {
    ...actual,
    useContext: () => {
      take()
      return undefined
    },
    useEffect: (fn: () => void | (() => void)) => {
      hooks.effects.set(take(), fn)
    },
    useLayoutEffect: (fn: () => void | (() => void)) => {
      hooks.effects.set(take(), fn)
    },
    useId: () => `h${take()}`,
    useCallback: <T,>(fn: T) => {
      take()
      return fn
    },
    useMemo: <T,>(fn: () => T) => {
      take()
      return fn()
    },
    useRef: (init: unknown) => {
      const key = take()
      if (!hooks.slots.has(key)) hooks.slots.set(key, { current: init })
      return hooks.slots.get(key)
    },
    useState: (init: unknown) => {
      const key = take()
      if (!hooks.slots.has(key)) {
        hooks.slots.set(key, { current: typeof init === 'function' ? (init as () => unknown)() : init })
      }
      const slot = hooks.slots.get(key)!
      return [
        slot.current,
        (next: unknown) => {
          slot.current = typeof next === 'function' ? (next as (prev: unknown) => unknown)(slot.current) : next
        }
      ]
    }
  }
})

type Props = Record<string, unknown>
type El = ReactElement<Props>

function expand(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map((child) => expand(child))
  if (!isValidElement(node)) return node
  const type = node.type as { prototype?: { isReactComponent?: boolean } } | string
  if (typeof type === 'function' && !type.prototype?.isReactComponent) {
    return expand((type as (props: Props) => ReactNode)((node as El).props))
  }
  return cloneElement(node, undefined, expand((node as El).props?.children) as ReactNode)
}

function collect(node: ReactNode, out: El[] = []): El[] {
  if (Array.isArray(node)) {
    node.forEach((child) => collect(child, out))
    return out
  }
  if (!isValidElement(node)) return out
  out.push(node as El)
  collect((node as El).props?.children, out)
  return out
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement(node)) return textOf((node as El).props?.children)
  return ''
}

function settings(enabled: boolean, conversationEnabled: boolean): PublicSettings {
  return {
    managedKeys: [],
    enterpriseLive: { managed: false, inferenceMode: 'legacy', summaryOnly: false },
    voiceActions: {
      ...DEFAULT_VOICE_ACTIONS_SETTINGS,
      enabled,
      conversation: { enabled: conversationEnabled }
    }
  } as unknown as PublicSettings
}

function stubWindow(start: () => Promise<{ ok: boolean; reason?: string }>): void {
  vi.stubGlobal('window', {
    toto: {
      voiceActions: {
        getState: async () => null,
        onState: () => () => undefined,
        setChordRecorderActive: async () => ({ ok: true })
      },
      conversation: { start },
      getPermissions: async () => ({ microphone: 'granted', screenRecording: 'granted' })
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    setInterval: () => 0,
    clearInterval: () => undefined
  })
  vi.stubGlobal('document', {
    visibilityState: 'hidden',
    addEventListener: () => undefined,
    removeEventListener: () => undefined
  })
}

beforeEach(() => {
  hooks.slots.clear()
  hooks.effects.clear()
  hooks.next = 0
  stubWindow(async () => ({ ok: true }))
})

function view(
  patch: (value: Partial<PublicSettings>) => Promise<unknown> | void,
  enabled: boolean,
  conversation = false
) {
  hooks.next = 0
  const tree = expand(
    createElement(VoiceActionsSection, { settings: settings(enabled, conversation), patch, windows: false })
  )
  return { html: renderToStaticMarkup(tree as ReactElement), all: collect(tree) }
}

function voiceSwitch(all: El[]): El {
  const found = all.find((el) => el.type === 'button' && el.props['aria-label'] === 'Use voice actions')
  if (!found) throw new Error('no Use voice actions switch')
  return found
}

describe('voice actions apply and recover', () => {
  it('flips Use voice actions before a slow patch finishes', () => {
    const patch = vi.fn(() => new Promise(() => undefined))
    const first = view(patch, false)
    expect(voiceSwitch(first.all).props['aria-checked']).toBe(false)

    voiceSwitch(first.all).props.onClick({ stopPropagation() {} })
    const next = view(patch, false)

    expect(voiceSwitch(next.all).props['aria-checked']).toBe(true)
    expect(patch).toHaveBeenCalledTimes(1)
  })

  it('rolls the switch back and says how to try again when the patch fails', async () => {
    const failure = Promise.reject(new Error('offline'))
    failure.catch(() => undefined)
    const patch = vi.fn(() => failure)
    const first = view(patch, false)

    voiceSwitch(first.all).props.onClick({ stopPropagation() {} })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const next = view(patch, false)

    expect(voiceSwitch(next.all).props['aria-checked']).toBe(false)
    expect(next.html).toContain('Could not update Use voice actions. Try again.')
  })

  it('shows the start failure instead of leaving the button looking dead', async () => {
    const start = vi.fn(async () => ({ ok: false, reason: 'signed_out' }))
    stubWindow(start)
    const first = view(() => undefined, true, true)
    const button = first.all.find((el) => el.props['data-metis-conversation-start'] !== undefined)
    if (!button) throw new Error('no start button')

    button.props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const next = view(() => undefined, true, true)

    expect(start).toHaveBeenCalledTimes(1)
    expect(next.html).toContain('Sign in to Métis to start a conversation.')
  })

  it('keeps a newer switch position when an older patch fails', async () => {
    let rejectFirst: (error: Error) => void = () => undefined
    const first = new Promise<unknown>((_resolve, reject) => {
      rejectFirst = reject
    })
    first.catch(() => undefined)
    const patch = vi
      .fn()
      .mockImplementationOnce(() => first)
      .mockImplementationOnce(() => new Promise(() => undefined))
    const opened = view(patch, false)

    voiceSwitch(opened.all).props.onClick({ stopPropagation() {} })
    const mid = view(patch, false)
    voiceSwitch(mid.all).props.onClick({ stopPropagation() {} })
    rejectFirst(new Error('offline'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    const next = view(patch, false)

    expect(patch).toHaveBeenCalledTimes(2)
    expect(next.html).not.toContain('Could not update Use voice actions. Try again.')
    expect(voiceSwitch(next.all).props['aria-checked']).toBe(false)
  })

  it('does not send a second start while the first request is open', () => {
    let release: () => void = () => undefined
    const gate = new Promise<{ ok: true }>((resolve) => {
      release = () => resolve({ ok: true })
    })
    const start = vi.fn(() => gate)
    stubWindow(start)
    const first = view(() => undefined, true, true)
    const button = first.all.find((el) => el.props['data-metis-conversation-start'] !== undefined)
    if (!button) throw new Error('no start button')

    button.props.onClick()
    button.props.onClick()

    expect(start).toHaveBeenCalledTimes(1)
    release()
  })
})

import { cloneElement, createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, PublicSettingsSchema, type PublicSettings } from '@shared/ipc'
import { AudioTab } from './AudioTab'

const hooks = vi.hoisted(() => ({
  slots: new Map<number, { current: unknown }>(),
  effects: new Map<number, () => void | (() => void)>(),
  cleanups: [] as Array<() => void>,
  next: 0
}))

vi.mock('thinking-orbs', () => ({ ThinkingOrb: () => null }))

vi.mock('../../components/CaptureRightRow', () => ({
  useAudioDeviceCounts: () => ({ input: 1, output: 1 })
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

const ipc = {
  setSoniox: vi.fn(async () => ({ hasKeys: { soniox: true } })),
  clearSoniox: vi.fn(async () => ({ hasKeys: { soniox: false } })),
  getInputSessionContext: vi.fn(async () => {
    throw new Error('denied')
  })
}

function totoStub() {
  const subscribe = () => () => undefined
  return {
    cloudSttSetSonioxKey: ipc.setSoniox,
    cloudSttClearSonioxKey: ipc.clearSoniox,
    getPermissions: async () => null,
    getInputSessionContext: ipc.getInputSessionContext,
    onInputSessionRevoked: subscribe,
    onInputSessionEnded: subscribe,
    startInputSession: async () => ({ ok: false, reason: 'denied' }),
    asrBundled: async () => true,
    parakeetStatus: async () => ({ addonError: null }),
    speechPackState: async () => null,
    componentOffloadPreview: async () => ({ ok: false, reason: 'unavailable' }),
    componentOffloadConfirm: async () => ({ ok: false, reason: 'unavailable' }),
    componentOffloadReceipts: async () => [],
    onSpeechPackProgress: subscribe,
    speechPackAction: async () => ({ ok: false, reason: 'unavailable' }),
    voiceActions: { onState: subscribe, getState: async () => null, setChordRecorderActive: async () => undefined },
    dictationStatus: { onState: subscribe, getState: async () => null },
    spokenReplies: {
      onState: subscribe,
      getState: async () => null,
      voices: async () => [],
      preview: async () => ({ ok: true }),
      stop: async () => ({ ok: true })
    }
  }
}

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

function settings(overrides: Partial<PublicSettings> = {}): PublicSettings {
  return PublicSettingsSchema.parse({
    ...DEFAULT_SETTINGS,
    hasApiKey: false,
    providerReady: false,
    visionReady: false,
    hasKeys: {},
    hasEncryption: true,
    resolvedMeetingsFolder: '',
    ...overrides
  })
}

function mount(overrides: Partial<PublicSettings> = {}) {
  hooks.slots.clear()
  hooks.effects.clear()
  hooks.cleanups = []
  const refreshSettings = vi.fn(async () => undefined)
  const value = settings(overrides)
  const view = () => {
    hooks.next = 0
    const tree = expand(
      createElement(AudioTab, { settings: value, patch: async () => value, refreshSettings })
    )
    const all = collect(tree)
    return { all, html: renderToStaticMarkup(tree as ReactElement), refreshSettings }
  }
  return { view, refreshSettings }
}

async function runEffects(): Promise<void> {
  for (const fn of hooks.effects.values()) {
    try {
      const cleanup = fn()
      if (typeof cleanup === 'function') hooks.cleanups.push(cleanup)
    } catch {
      /* one settings effect must not hide the microphone control */
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function labelled(all: El[], label: string, type: string | undefined = 'button'): El {
  const found = all.find((el) => (type === undefined || el.type === type) && textOf(el) === label)
  if (!found) throw new Error(`no ${String(type)} labelled ${label}`)
  return found
}

beforeEach(() => {
  hooks.slots.clear()
  hooks.effects.clear()
  hooks.cleanups = []
  hooks.next = 0
  ipc.setSoniox.mockReset().mockResolvedValue({ hasKeys: { soniox: false } })
  ipc.clearSoniox.mockReset().mockResolvedValue({ hasKeys: { soniox: true } })
  ipc.getInputSessionContext.mockReset().mockRejectedValue(new Error('denied'))
  vi.stubGlobal('window', {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    toto: totoStub()
  })
  vi.stubGlobal('document', {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    visibilityState: 'visible'
  })
  vi.stubGlobal('navigator', {
    platform: 'MacIntel',
    mediaDevices: {
      enumerateDevices: async () => [{ kind: 'audioinput', deviceId: 'built-in', label: '', groupId: 'g' }],
      addEventListener: () => undefined,
      removeEventListener: () => undefined
    }
  })
})

afterEach(() => {
  for (const cleanup of hooks.cleanups) cleanup()
  vi.unstubAllGlobals()
})

const cloudSoniox = {
  enterpriseLive: { managed: true, inferenceMode: 'cloud-only' as const, summaryOnly: false },
  cloudSttProvider: 'soniox' as const
}

describe('Speech settings feedback for Soniox, microphones, and locked audio', () => {
  it('keeps a refused Soniox key on screen and does not refresh settings', async () => {
    const { view } = mount({ ...cloudSoniox, hasKeys: { soniox: false } })
    const first = view()
    const input = first.all.find((el) => el.type === 'input' && el.props['aria-label'] === 'Soniox API key')
    if (!input) throw new Error('no Soniox key field')
    input.props.onChange({ target: { value: 'sx-test-key' } })
    const typed = view()
    const save = labelled(typed.all, 'Save Soniox key')
    save.props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const after = view()
    const field = after.all.find((el) => el.type === 'input' && el.props['aria-label'] === 'Soniox API key')
    const status = after.all.find((el) => el.props.role === 'status' && textOf(el).includes('Could not save'))

    expect(textOf(status)).toContain('Could not save Soniox key. Sign in first and try again.')
    expect(field?.props.value).toBe('sx-test-key')
    expect(after.refreshSettings).not.toHaveBeenCalled()
  })

  it('does not treat a missing Soniox save result as saved', async () => {
    ipc.setSoniox.mockResolvedValue(undefined as never)
    const { view } = mount({ ...cloudSoniox, hasKeys: { soniox: false } })
    const first = view()
    const input = first.all.find((el) => el.type === 'input' && el.props['aria-label'] === 'Soniox API key')
    if (!input) throw new Error('no Soniox key field')
    input.props.onChange({ target: { value: 'sx-test-key' } })
    labelled(view().all, 'Save Soniox key').props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const after = view()
    const field = after.all.find((el) => el.type === 'input' && el.props['aria-label'] === 'Soniox API key')

    const status = after.all.find((el) => el.props.role === 'status' && textOf(el).includes('Could not save'))
    expect(textOf(status)).toContain('Could not save Soniox key. Sign in first and try again.')
    expect(field?.props.value).toBe('sx-test-key')
    expect(after.refreshSettings).not.toHaveBeenCalled()
  })

  it('reports a refused Soniox removal and does not refresh settings', async () => {
    const { view } = mount({ ...cloudSoniox, hasKeys: { soniox: true } })
    const first = view()
    labelled(first.all, 'Remove').props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const after = view()
    const status = after.all.find((el) => el.props.role === 'status' && textOf(el).includes('Could not remove'))

    expect(textOf(status)).toContain('Could not remove Soniox key. Sign in first and try again.')
    expect(after.refreshSettings).not.toHaveBeenCalled()
  })

  it('does not treat a Soniox removal result without an explicit false as removed', async () => {
    ipc.clearSoniox.mockResolvedValue({ hasKeys: {} })
    const { view } = mount({ ...cloudSoniox, hasKeys: { soniox: true } })
    labelled(view().all, 'Remove').props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const after = view()

    const status = after.all.find(
      (el) => el.props.role === 'status' && textOf(el).includes('Could not remove')
    )
    expect(textOf(status)).toContain('Could not remove Soniox key. Sign in first and try again.')
    expect(after.refreshSettings).not.toHaveBeenCalled()
  })

  it('explains a denied microphone probe instead of leaving Show device names silent', async () => {
    const { view } = mount()
    view()
    await runEffects()
    const opened = view()
    const show = labelled(opened.all, 'Show device names')
    show.props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const after = view()
    const status = after.all.find(
      (el) => el.props.role === 'status' && textOf(el).includes('Microphone access is needed')
    )

    expect(textOf(status)).toContain(
      'Microphone access is needed to list device names. Allow it in Privacy settings.'
    )
  })

  it('says it is checking microphone access as soon as Show device names is clicked', async () => {
    ipc.getInputSessionContext.mockImplementation(() => new Promise(() => undefined))
    const { view } = mount()
    view()
    await runEffects()
    const opened = view()
    labelled(opened.all, 'Show device names').props.onClick()
    const pending = view()

    expect(pending.html).toContain('Checking microphone access...')
  })

  it('explains why Both, Them, and You are locked by the organization', () => {
    const { view } = mount({ managedKeys: ['audioSource'] })
    const { all, html } = view()
    const both = all.find((el) => el.type === 'button' && textOf(el).startsWith('BothYou + them'))
    if (!both) throw new Error('no Both choice')

    const reason = all.find((el) => el.props.id === 'audio-source-lock-reason')
    expect(textOf(reason)).toBe(
      "Your organization chooses whose audio is transcribed. You can't change it here."
    )
    expect(both.props.disabled).toBe(true)
    expect(both.props['aria-describedby']).toBe('audio-source-lock-reason')
  })
})

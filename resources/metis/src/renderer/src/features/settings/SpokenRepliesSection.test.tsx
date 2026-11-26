import { cloneElement, createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { SpokenRepliesSection } from './SpokenRepliesSection'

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

const spokenBridge = {
  onState: () => () => undefined,
  getState: vi.fn(async () => null as null | {
    revision: number
    available: boolean
    playback: 'idle' | 'reply' | 'preview'
    muted: null
    generation: number
  }),
  voices: async () => [],
  preview: vi.fn(async () => ({ ok: true })),
  stop: vi.fn(async () => ({ ok: true }))
}

beforeEach(() => {
  hooks.slots.clear()
  hooks.effects.clear()
  hooks.next = 0
  spokenBridge.getState.mockReset().mockResolvedValue(null)
  spokenBridge.preview.mockReset().mockImplementation(() => new Promise(() => undefined))
  spokenBridge.stop.mockReset().mockResolvedValue({ ok: true })
  vi.stubGlobal('window', { toto: { spokenReplies: spokenBridge } })
})

function render(managedKeys: string[] = []) {
  hooks.slots.clear()
  hooks.effects.clear()
  hooks.next = 0
  const patch = vi.fn()
  const settings = {
    spokenReplies: { speakReplies: false, voiceId: null, rate: 1 },
    managedKeys
  } as unknown as PublicSettings
  const html = renderToStaticMarkup(createElement(SpokenRepliesSection, { settings, patch }))
  return { html, patch }
}

function mount(patch: (value: Partial<PublicSettings>) => Promise<unknown> | void) {
  hooks.slots.clear()
  hooks.effects.clear()
  const settings = {
    spokenReplies: { speakReplies: false, voiceId: null, rate: 1 },
    managedKeys: [] as string[]
  } as unknown as PublicSettings
  const view = () => {
    hooks.next = 0
    const tree = expand(createElement(SpokenRepliesSection, { settings, patch }))
    return { tree, html: renderToStaticMarkup(tree as ReactElement), all: collect(tree) }
  }
  return { view }
}

async function flushEffects(): Promise<void> {
  for (const fn of [...hooks.effects.values()]) fn()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function buttonLabelled(all: El[], label: string): El {
  const found = all.find((el) => el.type === 'button' && textOf(el) === label)
  if (!found) throw new Error(`no button labelled ${label}`)
  return found
}

function readAloud(all: El[]): El {
  const found = all.find((el) => el.type === 'button' && el.props['aria-label'] === 'Read answers aloud')
  if (!found) throw new Error('no Read answers aloud switch')
  return found
}

describe('spoken replies preview settings (G27)', () => {
  it('renders the shorter privacy promise under the title', () => {
    const { html } = render()
    expect(html).toContain('Nothing is copied or sent anywhere.')
    expect(html).not.toContain('Métis can read its answers aloud')
    expect(html).not.toContain('Asking a new question, holding the voice shortcut')
  })

  it('keeps the fixed preview available while automatic replies are off without enabling the saved setting', () => {
    const { html, patch } = render()
    const preview = html.match(/<button\b[^>]*>Preview voice<\/button>/)?.[0]

    expect(html).toContain('Automatic replies are off. The fixed preview remains available')
    expect(preview).toBeDefined()
    expect(preview).not.toMatch(/\sdisabled(?:=|>)/)
    expect(html).toContain('data-spoken-sub-rows="enabled"')
    expect(patch).not.toHaveBeenCalled()
  })

  it('keeps Preview disabled when the voice setting is managed', () => {
    const { html } = render(['spokenReplies'])
    const preview = html.match(/<button\b[^>]*>Preview voice<\/button>/)?.[0]

    expect(preview).toMatch(/\sdisabled(?:=|>)/)
    expect(html).toContain('Your organization sets this. You can&#x27;t change it here.')
  })
})

describe('spoken replies respond before the slow round trip', () => {
  it('flips Read answers aloud before a slow patch finishes', () => {
    const patch = vi.fn(() => new Promise(() => undefined))
    const { view } = mount(patch)
    const first = view()
    expect(readAloud(first.all).props['aria-checked']).toBe(false)

    readAloud(first.all).props.onClick({ stopPropagation() {} })
    const next = view()

    expect(readAloud(next.all).props['aria-checked']).toBe(true)
    expect(next.html).toContain('data-pending="true"')
    expect(patch).toHaveBeenCalledTimes(1)
  })

  it('shows starting preview immediately and ignores a second click while that start is pending', () => {
    const { view } = mount(() => undefined)
    const first = view()
    const preview = buttonLabelled(first.all, 'Preview voice')

    preview.props.onClick()
    preview.props.onClick()
    const next = view()

    expect(spokenBridge.preview).toHaveBeenCalledTimes(1)
    expect(next.html).toContain('Starting preview...')
    expect(next.html).toContain('aria-busy="true"')
  })

  it('rolls Read answers aloud back when the setting patch fails', async () => {
    const failure = Promise.reject(new Error('offline'))
    failure.catch(() => undefined)
    const patch = vi.fn(() => failure)
    const { view } = mount(patch)
    const first = view()

    readAloud(first.all).props.onClick({ stopPropagation() {} })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const next = view()

    expect(next.html).toContain('Could not update Read answers aloud. Try again.')
    expect(readAloud(next.all).props['aria-checked']).toBe(false)
    expect(next.html).not.toContain('data-pending="true"')
  })

  it('keeps a newer Read answers aloud position when an older patch fails', async () => {
    let rejectFirst: (error: Error) => void = () => undefined
    const first = new Promise<unknown>((_resolve, reject) => {
      rejectFirst = reject
    })
    first.catch(() => undefined)
    const patch = vi
      .fn()
      .mockImplementationOnce(() => first)
      .mockImplementationOnce(() => new Promise(() => undefined))
    const { view } = mount(patch)
    const opened = view()

    readAloud(opened.all).props.onClick({ stopPropagation() {} })
    const mid = view()
    readAloud(mid.all).props.onClick({ stopPropagation() {} })
    rejectFirst(new Error('offline'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    const next = view()

    expect(patch).toHaveBeenCalledTimes(2)
    expect(next.html).not.toContain('Could not update Read answers aloud. Try again.')
    expect(readAloud(next.all).props['aria-checked']).toBe(false)
  })

  it('puts a failed preview in a status message', async () => {
    spokenBridge.preview.mockResolvedValue({ ok: false })
    const { view } = mount(() => undefined)
    const opened = view()
    buttonLabelled(opened.all, 'Preview voice').props.onClick()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const next = view()
    const status = next.all.find(
      (el) => el.props.role === 'status' && textOf(el).includes('play the preview')
    )

    expect(status).toBeTruthy()
  })

  it('shows Stopping... before stop resolves and ignores a second click', async () => {
    spokenBridge.getState.mockResolvedValue({
      revision: 1,
      available: true,
      playback: 'preview',
      muted: null,
      generation: 1
    })
    spokenBridge.stop.mockImplementation(() => new Promise(() => undefined))
    const { view } = mount(() => undefined)
    view()
    await flushEffects()
    const opened = view()
    const stop = buttonLabelled(opened.all, 'Stop preview')

    stop.props.onClick()
    stop.props.onClick()
    const next = view()

    expect(spokenBridge.stop).toHaveBeenCalledTimes(1)
    expect(spokenBridge.preview).not.toHaveBeenCalled()
    expect(next.html).toContain('Stopping...')
    expect(next.html).toContain('aria-busy="true"')
  })

  it('drops the pending Read answers aloud flag once the saved setting matches', async () => {
    const settings = {
      spokenReplies: { speakReplies: false, voiceId: null, rate: 1 },
      managedKeys: [] as string[]
    } as unknown as PublicSettings
    const patch = vi.fn(() => new Promise(() => undefined))
    hooks.slots.clear()
    hooks.effects.clear()
    const view = () => {
      hooks.next = 0
      const tree = expand(createElement(SpokenRepliesSection, { settings, patch }))
      return { html: renderToStaticMarkup(tree as ReactElement), all: collect(tree) }
    }

    readAloud(view().all).props.onClick({ stopPropagation() {} })
    expect(view().html).toContain('data-pending="true"')
    settings.spokenReplies.speakReplies = true
    view()
    await flushEffects()
    const settled = view()

    expect(settled.html).not.toContain('data-pending="true"')
    expect(readAloud(settled.all).props['aria-checked']).toBe(true)
    expect(settled.html).not.toContain('Could not update Read answers aloud')
  })
})

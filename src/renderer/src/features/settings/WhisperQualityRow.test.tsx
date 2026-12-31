import { cloneElement, createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { AsrModelRow, asrImportModelDescription } from './WhisperQualityRow'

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
const idle = { status: 'idle', progress: 0, ready: false, bytes: 1_610_000_000, available: true }
const installed = { ...idle, status: 'ready', ready: true, progress: 1 }

const asr = {
  state: vi.fn(async () => idle),
  fetch: vi.fn(async () => ({ ok: true as const })),
  remove: vi.fn(async () => ({ ok: true as const }))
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

async function flush(): Promise<void> {
  const fns = [...hooks.effects.values()]
  for (const fn of fns) {
    try {
      fn()
    } catch {
      /* sibling effects are outside this row */
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function view(engine: PublicSettings['asrEngine'] = 'whisper') {
  hooks.next = 0
  const tree = expand(createElement(AsrModelRow, { engine }))
  const all = collect(tree)
  return { html: tree ? renderToStaticMarkup(tree as ReactElement) : '', all }
}

function actionButton(all: El[]): El {
  const found = all.find((el) => el.type === 'button' && /Download|Remove|Working/.test(textOf(el)))
  if (!found) throw new Error('no Whisper model button')
  return found
}

beforeEach(() => {
  hooks.slots.clear()
  hooks.effects.clear()
  hooks.next = 0
  asr.state.mockReset().mockResolvedValue(idle)
  asr.fetch.mockReset().mockResolvedValue({ ok: true })
  asr.remove.mockReset().mockResolvedValue({ ok: true })
  vi.stubGlobal('window', {
    toto: {
      asrModelState: asr.state,
      asrModelFetch: asr.fetch,
      asrModelRemove: asr.remove
    }
  })
})

async function openRow(): Promise<ReturnType<typeof view>> {
  view()
  await flush()
  return view()
}

describe('Whisper import model row', () => {
  // Without this the button shrinks in step with the long text beside it: "Download 1.61 GB" was drawn as "Dow…".
  it('lets the long text give way, so the button keeps its whole label', async () => {
    const { all } = await openRow()
    const text = all.find((el) => el.type === 'span' && textOf(el).startsWith('Optional Whisper'))

    expect(textOf(actionButton(all))).toBe('Download 1.61 GB')
    expect(String(text?.props.className).split(' ')).toContain('flex-1')
  })
})

describe('Whisper model download and removal errors (BTN-04)', () => {
  it('shows the fetch error and re-enables the button when the download is refused', async () => {
    asr.fetch.mockResolvedValue({ ok: false, error: 'Sign in required' })
    const opened = await openRow()
    await actionButton(opened.all).props.onClick()
    await flush()
    const after = view()
    const button = actionButton(after.all)
    const status = after.all.find((el) => el.props.role === 'status')

    expect(textOf(status)).toContain('Sign in required')
    expect(button.props.disabled).toBeFalsy()
  })

  it('shows a visible error when the download request throws', async () => {
    asr.fetch.mockRejectedValue(new Error('network down'))
    const opened = await openRow()
    await Promise.resolve(actionButton(opened.all).props.onClick()).catch(() => undefined)
    await flush()
    const after = view()

    expect(textOf(after.all.find((el) => el.props.role === 'status'))).toMatch(/network down|Could not start Whisper/)
    expect(actionButton(after.all).props.disabled).toBeFalsy()
  })

  it('shows a visible error when removal is refused or throws', async () => {
    asr.state.mockResolvedValue(installed)
    asr.remove.mockResolvedValue({ ok: false })
    const opened = await openRow()
    await Promise.resolve(actionButton(opened.all).props.onClick()).catch(() => undefined)
    await flush()
    expect(textOf(view().all.find((el) => el.props.role === 'status'))).toContain('Could not remove Whisper model.')

    hooks.slots.clear()
    asr.remove.mockRejectedValue(new Error('disk busy'))
    const again = await openRow()
    await Promise.resolve(actionButton(again.all).props.onClick()).catch(() => undefined)
    await flush()
    expect(textOf(view().all.find((el) => el.props.role === 'status'))).toMatch(/disk busy|Could not remove Whisper/)
  })

  it('does not start a second download while the first request is still pending', async () => {
    asr.fetch.mockImplementation(() => new Promise(() => undefined))
    const opened = await openRow()
    const button = actionButton(opened.all)
    void button.props.onClick()
    void button.props.onClick()
    await flush()

    expect(asr.fetch).toHaveBeenCalledTimes(1)
  })

  it('uses the download fallback when a refusal has no message', async () => {
    asr.fetch.mockResolvedValue({ ok: false, error: '   ' })
    const opened = await openRow()
    await actionButton(opened.all).props.onClick()
    await flush()

    expect(textOf(view().all.find((el) => el.props.role === 'status'))).toContain('Could not start Whisper download.')
  })

  it('clears a download error once the model status becomes downloading', async () => {
    asr.fetch.mockResolvedValue({ ok: false, error: 'Sign in required' })
    const opened = await openRow()
    await actionButton(opened.all).props.onClick()
    await flush()
    expect(textOf(view().all.find((el) => el.props.role === 'status'))).toContain('Sign in required')

    asr.state.mockResolvedValue({ ...idle, status: 'downloading', progress: 0.2 })
    view()
    await flush()
    view()
    const cleanups: Array<() => void> = []
    for (const fn of [...hooks.effects.values()]) {
      const cleanup = fn()
      if (typeof cleanup === 'function') cleanups.push(cleanup)
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
    for (const cleanup of cleanups) cleanup()

    expect(view().html).not.toContain('Sign in required')
  })

  it('does not offer the download on a computer with too little memory, and keeps Remove', async () => {
    asr.state.mockResolvedValue({ ...idle, enoughMemory: false } as typeof idle)
    const small = await openRow()
    expect(small.html).toContain('too little memory')
    expect(small.html).toContain('compact base model')
    expect(small.all.some((el) => el.type === 'button' && /Download/.test(textOf(el)))).toBe(false)

    hooks.slots.clear()
    asr.state.mockResolvedValue({ ...installed, enoughMemory: false } as typeof idle)
    expect(textOf(actionButton((await openRow()).all))).toBe('Remove')
  })

  it('states that imports use Cohere Transcribe 2 when Cohere is selected', () => {
    const copy = asrImportModelDescription(
      { status: 'ready', ready: true, progress: 1, bytes: 1_610_000_000 },
      'cohere'
    )
    expect(copy).toContain('Cohere Transcribe 2 is selected, so imports use Cohere Transcribe 2 when installed.')
    expect(copy).toContain('does not upgrade live transcription')
  })
})

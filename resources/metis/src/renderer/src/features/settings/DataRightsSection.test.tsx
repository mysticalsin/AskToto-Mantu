/**
 * Behaviour test for the erase flow in Settings. The suite runs in a node environment with no DOM, so the component
 * is driven through a tiny hook harness: useState keeps its slot between renders, effects never run, and the
 * returned element tree is searched for the button a person would press.
 */
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DataRightsSection } from './DataRightsSection'
import { refusalText } from './data-rights-copy'

const hooks = vi.hoisted(() => ({
  slots: new Map<number, { current: unknown }>(),
  next: 0,
  confirm: (async () => true) as (input: { title: string; message: string; confirmLabel: string }) => Promise<boolean>
}))

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  return {
    ...react,
    useEffect: () => {},
    useContext: () => hooks.confirm,
    useState: (init: unknown) => {
      const key = hooks.next++
      if (!hooks.slots.has(key)) hooks.slots.set(key, { current: init })
      const slot = hooks.slots.get(key) as { current: unknown }
      return [
        slot.current,
        (next: unknown) => {
          slot.current = typeof next === 'function' ? (next as (prev: unknown) => unknown)(slot.current) : next
        }
      ]
    }
  }
})

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type El = ReactElement<Record<string, any>>

function elements(node: ReactNode, out: El[] = []): El[] {
  if (Array.isArray(node)) node.forEach((n) => elements(n, out))
  else if (isValidElement(node)) {
    out.push(node as El)
    elements((node as El).props.children, out)
  }
  return out
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement(node)) return textOf((node as El).props.children)
  return ''
}

function mount() {
  hooks.slots.clear()
  const view = (): { all: El[]; text: string } => {
    hooks.next = 0
    const tree = DataRightsSection()
    return { all: elements(tree), text: textOf(tree) }
  }
  return {
    view,
    pressErase: (): void => {
      const button = view().all.find((e) => e.type === 'button' && /^\s*Erase$/.test(textOf(e.props.children)))
      if (!button) throw new Error('no Erase button')
      button.props.onClick()
    }
  }
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

type Toto = {
  dataRights: { preview: ReturnType<typeof vi.fn>; confirm: ReturnType<typeof vi.fn> }
  signIn: ReturnType<typeof vi.fn>
}
let toto: Toto

beforeEach(() => {
  toto = {
    dataRights: {
      preview: vi.fn(async () => ({ ok: false, reason: 'signed-out' })),
      confirm: vi.fn(async () => ({ ok: false, reason: 'signed-out' }))
    },
    signIn: vi.fn(async () => ({ ok: true }))
  }
  vi.stubGlobal('window', { toto })
  hooks.confirm = async () => false
})
afterEach(() => vi.unstubAllGlobals())

describe('DataRightsSection', () => {
  it('signed out erase shows the sheet with the reason', async () => {
    const asked: Array<{ title: string; message: string; confirmLabel: string }> = []
    hooks.confirm = async (input) => (asked.push(input), false)
    const section = mount()
    section.pressErase()
    await flush()
    expect(asked).toHaveLength(1)
    expect(asked[0].message).toBe(refusalText('signed-out'))
    expect(asked[0].confirmLabel).toBe('Sign in')
    expect(toto.dataRights.confirm).not.toHaveBeenCalled()
    expect(toto.signIn).not.toHaveBeenCalled()
  })

  it('choosing Sign in on that sheet starts sign-in and erases nothing', async () => {
    hooks.confirm = async () => true
    const section = mount()
    section.pressErase()
    await flush()
    expect(toto.signIn).toHaveBeenCalledTimes(1)
    expect(toto.dataRights.confirm).not.toHaveBeenCalled()
  })

  it('any other refusal stays a plain message with no sheet', async () => {
    toto.dataRights.preview.mockResolvedValue({ ok: false, reason: 'busy' })
    const asked: unknown[] = []
    hooks.confirm = async (input) => (asked.push(input), false)
    const section = mount()
    section.pressErase()
    await flush()
    expect(asked).toEqual([])
    expect(section.view().text).toContain(refusalText('busy'))
  })
})

/**
 * "Forget this person" after a partial erasure: main keeps the entity on purpose when the erasure could not finish
 * (`found: true, complete: false`) so it can be run again, and the dialog must offer that run instead of ending.
 *
 * There is no DOM harness in this repo (vitest runs the `node` environment), so the component is called as a plain
 * function under a minimal slot-backed `useState` (the host lib/listen.compile-once.test.ts uses) and its element tree
 * is walked for the buttons it offers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ForgetPersonViewResult } from '@shared/brain-governance-ipc'
import { ForgetPerson } from './ForgetPerson'
import { TextButton } from './ui'

type Slot = { current: unknown }

const host = vi.hoisted(() => {
  let slots: Slot[] = []
  let cursor = 0
  const slot = <T>(initial: T): { current: T } => {
    const i = cursor++
    if (!slots[i]) slots[i] = { current: initial }
    return slots[i] as { current: T }
  }
  return {
    useState<T>(initial: T): [T, (v: unknown) => void] {
      const s = slot(initial)
      return [
        s.current,
        (v: unknown) => {
          s.current = typeof v === 'function' ? (v as (p: T) => T)(s.current) : (v as T)
        }
      ]
    },
    beginRender(): void {
      cursor = 0
    },
    reset(): void {
      slots = []
      cursor = 0
    }
  }
})

vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), useState: host.useState }))

type El = { type: unknown; props: Record<string, unknown> }

const isEl = (node: unknown): node is El => typeof node === 'object' && node !== null && 'props' in node
const childrenOf = (node: unknown): El[] => (Array.isArray(node) ? node.flatMap(childrenOf) : isEl(node) ? [node] : [])
const all = (el: El): El[] => [el, ...childrenOf(el.props.children).flatMap(all)]
const buttons = (el: El): El[] => all(el).filter((e) => e.type === TextButton)
const buttonLabelled = (el: El, re: RegExp): El | undefined =>
  buttons(el).find((b) => re.test(String(b.props.children)))
const textOf = (node: unknown): string =>
  typeof node === 'string' || typeof node === 'number'
    ? String(node)
    : Array.isArray(node)
      ? node.map(textOf).join('')
      : isEl(node)
        ? textOf(node.props.children)
        : ''
const click = (el: El | undefined): void => (el?.props.onClick as (() => void) | undefined)?.()

const found = (complete: boolean): ForgetPersonViewResult => ({
  ok: true,
  found: true,
  complete,
  idHash: 'h',
  counts: { extractions: 1, items: 2, entities: 1, journal: 0, marks: 0, copies: 0, graph: 0, wiki_pages: 0 }
})

const brainForgetPerson = vi.fn<(id: string) => Promise<ForgetPersonViewResult>>()
const onDone = vi.fn(async () => undefined)
const onError = vi.fn<(msg: string | null) => void>()

const render = (): El => {
  host.beginRender()
  return ForgetPerson({ id: 'quentin-vale', name: 'Quentin Vale', onTold: vi.fn(), onDone, onError }) as unknown as El
}

/** Opens the dialog and confirms it once. */
const forgetPermanently = (): void => {
  click(buttonLabelled(render(), /Forget this person/))
  click(buttonLabelled(render(), /Forget permanently/))
}

beforeEach(() => {
  host.reset()
  brainForgetPerson.mockReset()
  onDone.mockClear()
  onError.mockClear()
  vi.stubGlobal('window', { toto: { brainForgetPerson } })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ForgetPerson after a partial erasure', () => {
  it('a partial erasure offers to try again, and the retry runs the erasure once more', async () => {
    brainForgetPerson.mockResolvedValueOnce(found(false)).mockResolvedValueOnce(found(true))
    forgetPermanently()
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
    const again = buttonLabelled(render(), /Try again/)
    expect(again).toBeDefined()
    click(again)
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(2))
    expect(brainForgetPerson).toHaveBeenNthCalledWith(2, 'quentin-vale')
    const tree = render()
    expect(buttons(tree)).toEqual([])
    expect(textOf(tree)).toContain('Forgotten.')
  })

  it('a partial erasure stays partial when the refresh rejects', async () => {
    brainForgetPerson.mockResolvedValueOnce(found(false))
    onDone.mockRejectedValueOnce(new Error('refresh failed'))
    forgetPermanently()
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
    await Promise.resolve()
    const tree = render()
    expect(buttonLabelled(tree, /Try again/)).toBeDefined()
    expect(buttonLabelled(tree, /Forget permanently/)).toBeUndefined()
    expect(textOf(tree)).toContain('Part of the erasure could not finish')
    expect(onError).toHaveBeenLastCalledWith(null)
  })

  it('says what it could not check instead of claiming everything went', async () => {
    const base = found(true)
    const left = { unverifiable: 2 }
    if (base.ok && base.found) brainForgetPerson.mockResolvedValueOnce({ ...base, counts: { ...base.counts, ...left } })
    forgetPermanently()
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
    expect(textOf(render())).toContain('2 saved copies could not be read and may still mention them.')
  })

  it('a complete erasure is final', async () => {
    brainForgetPerson.mockResolvedValueOnce(found(true))
    forgetPermanently()
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
    expect(buttons(render())).toEqual([])
    expect(brainForgetPerson).toHaveBeenCalledTimes(1)
  })

  it('nothing to forget is final', async () => {
    brainForgetPerson.mockResolvedValueOnce({ ok: true, found: false })
    forgetPermanently()
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
    expect(buttons(render())).toEqual([])
    expect(brainForgetPerson).toHaveBeenCalledTimes(1)
  })

  it('a refusal returns to the dialog', async () => {
    brainForgetPerson.mockResolvedValueOnce({ ok: false, error: 'Locked' })
    forgetPermanently()
    await vi.waitFor(() => expect(onError).toHaveBeenLastCalledWith('Locked'))
    expect(onDone).not.toHaveBeenCalled()
    const confirm = buttonLabelled(render(), /Forget permanently/)
    expect(confirm).toBeDefined()
    expect(confirm?.props.disabled).toBe(false)
  })
})

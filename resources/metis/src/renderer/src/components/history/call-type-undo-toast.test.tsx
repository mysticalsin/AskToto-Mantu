/**
 * The active "Restore previous type" toast after a meeting is marked Personal (S4).
 *
 * This repo has no DOM environment (vitest runs in `node`, and no jsdom, happy-dom or @testing-library is installed or
 * addable), and react-dom/server cannot render a portal. So this drives the REAL CallTypeUndoToast and the REAL call-type
 * store with two stand-ins that change nothing about the component's own logic: createPortal returns its children (the
 * portal target is the only thing a DOM would add), and useEffect/useSyncExternalStore are the minimum a hooks host owes
 * the component. The returned element tree is then rendered to markup and its button's onClick is invoked, which is what
 * a click does.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactElement, ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallTypeListResult } from '@shared/call-type-ipc'

const effects = vi.hoisted(() => [] as Array<() => void | (() => void)>)

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    default: actual,
    useEffect: (fn: () => void | (() => void)) => {
      effects.push(fn)
    },
    useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot()
  }
})
vi.mock('react-dom', () => ({ createPortal: (children: ReactNode) => children }))

import { CallTypeUndoToast } from './CallTypeControl'
import { changeCallType, getCallTypes, resetCallTypes } from './call-type-store'

const MAP: CallTypeListResult = { 'a.md': { category: 'sales', subtype: 'negotiation', source: 'calendar' } }
const set = vi.fn()
const list = vi.fn()

/** Depth-first search of an element tree for the element satisfying `match`. */
function find(node: ReactNode, match: (el: ReactElement) => boolean): ReactElement | null {
  if (!node || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = find(child, match)
      if (hit) return hit
    }
    return null
  }
  const el = node as ReactElement<{ children?: ReactNode }>
  if (match(el)) return el
  return find(el.props?.children, match)
}
const textOf = (node: ReactNode): string =>
  typeof node === 'string' || typeof node === 'number'
    ? String(node)
    : Array.isArray(node)
      ? node.map(textOf).join('')
      : node && typeof node === 'object'
        ? textOf((node as ReactElement<{ children?: ReactNode }>).props?.children)
        : ''
const buttonLabelled = (tree: ReactNode, label: string): ReactElement | null =>
  find(tree, (el) => el.type === 'button' && textOf(el) === label)

beforeEach(() => {
  effects.length = 0
  set.mockReset().mockResolvedValue({ ok: true, changed: true })
  list.mockReset().mockResolvedValue(MAP)
  ;(globalThis as { document?: unknown }).document = { body: {} }
  ;(globalThis as { window?: unknown }).window = { toto: { callTypeSet: set, callTypeList: list } }
  resetCallTypes({ map: MAP, busy: new Set(), errors: {}, notes: {} })
})
afterEach(() => {
  delete (globalThis as { window?: unknown }).window
  delete (globalThis as { document?: unknown }).document
  resetCallTypes()
  vi.useRealTimers()
})

describe('active undo toast', () => {
  it('renders the status text and the Restore button once a meeting is marked Personal', async () => {
    await changeCallType('a.md', 'personal')
    const tree = CallTypeUndoToast({ file: 'a.md' }) as ReactElement
    const html = renderToStaticMarkup(tree)
    expect(html).toContain('role="status"')
    expect(html).toContain('Marked as Personal. Nothing from this meeting is kept.')
    expect(html).toContain('Restore previous type')
    expect(buttonLabelled(tree, 'Restore previous type')).not.toBeNull()
  })

  it('shows nothing for a different meeting', async () => {
    await changeCallType('a.md', 'personal')
    expect(CallTypeUndoToast({ file: 'b.md' })).toBeNull()
  })

  it('clicking Restore previous type sends the previous type back and clears the offer', async () => {
    await changeCallType('a.md', 'personal')
    set.mockClear()
    const tree = CallTypeUndoToast({ file: 'a.md' }) as ReactElement
    const button = buttonLabelled(tree, 'Restore previous type')!
    ;(button.props as { onClick: () => void }).onClick()
    await vi.waitFor(() => expect(getCallTypes().undo ?? null).toBeNull())
    expect(set).toHaveBeenCalledWith('a.md', 'sales/negotiation')
    expect(CallTypeUndoToast({ file: 'a.md' })).toBeNull()
  })

  it('the Dismiss button clears the offer without restoring', async () => {
    await changeCallType('a.md', 'personal')
    set.mockClear()
    const tree = CallTypeUndoToast({ file: 'a.md' }) as ReactElement
    const dismiss = find(
      tree,
      (el) => el.type === 'button' && (el.props as { 'aria-label'?: string })['aria-label'] === 'Dismiss'
    )!
    ;(dismiss.props as { onClick: () => void }).onClick()
    expect(getCallTypes().undo).toBeNull()
    expect(set).not.toHaveBeenCalled()
  })

  it('withdraws the offer by itself after the visible window', async () => {
    vi.useFakeTimers()
    await changeCallType('a.md', 'personal')
    CallTypeUndoToast({ file: 'a.md' })
    expect(effects).toHaveLength(1)
    const cleanup = effects[0]()
    vi.advanceTimersByTime(11_999)
    expect(getCallTypes().undo).not.toBeNull()
    vi.advanceTimersByTime(1)
    expect(getCallTypes().undo).toBeNull()
    if (typeof cleanup === 'function') cleanup()
  })
})

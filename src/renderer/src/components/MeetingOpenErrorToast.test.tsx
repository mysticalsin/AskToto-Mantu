/**
 * Meeting-open failures. The suite runs in node (no jsdom), so this drives the real component with the
 * same stand-in the undo toast uses: useEffect is recorded, useRef is a plain box, and the button's
 * onClick is what a keyboard activates on a native button (Enter and Space).
 */
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactElement, ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const effects = vi.hoisted(() => [] as Array<() => void | (() => void)>)

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useEffect: (fn: () => void | (() => void)): void => {
      effects.push(fn)
    },
    useRef: <T,>(initial: T): { current: T } => ({ current: initial })
  }
})

import { MeetingOpenErrorToast } from './MeetingOpenErrorToast'

const LONG = `${'A'.repeat(240)} missing transcript`
const WIN_PATH = `C:/Meetings/${'sample-folder/'.repeat(16)}notes.md is unreadable`
const MAC_PATH = `/Users/example/Meetings/${'sample-folder/'.repeat(16)}notes.md is unreadable`
const MARKUP = 'missing <notes>.md & "quotes"'
const MULTILINE = 'line one\r\nline two\nline three'

type ButtonProps = {
  type?: string
  className?: string
  disabled?: boolean
  tabIndex?: number
  title?: string
  'aria-label'?: string
  'aria-hidden'?: boolean | 'true' | 'false'
  onClick?: () => void
}

type BoxProps = {
  className?: string
  role?: string
  title?: string
  children?: ReactNode
  'aria-hidden'?: boolean | 'true' | 'false'
}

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

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node && typeof node === 'object') {
    return textOf((node as ReactElement<{ children?: ReactNode }>).props?.children)
  }
  return ''
}

function classes(el: ReactElement | null): string {
  if (!el) return ''
  const value = (el.props as { className?: string }).className
  return typeof value === 'string' ? value : ''
}

function hasToken(className: string, token: string): boolean {
  return className.split(/\s+/).includes(token)
}

function show(message: string | null, onDismiss: () => void = vi.fn()) {
  effects.length = 0
  const tree = MeetingOpenErrorToast({ message, onDismiss }) as ReactElement | null
  const html = tree == null ? '' : renderToStaticMarkup(tree)
  return { tree, html, onDismiss }
}

function messageBox(tree: ReactNode, message: string): ReactElement<BoxProps> | null {
  return find(
    tree,
    (el) => el.type === 'div' && (el.props as BoxProps).children === message
  ) as ReactElement<BoxProps> | null
}

function dismissButton(tree: ReactNode): ReactElement<ButtonProps> | null {
  return find(tree, (el) => el.type === 'button' && textOf(el) === 'Dismiss') as ReactElement<ButtonProps> | null
}

function expectWrapped(message: string): { html: string; onDismiss: ReturnType<typeof vi.fn> } {
  const onDismiss = vi.fn()
  const { tree, html } = show(message, onDismiss)
  expect(tree).not.toBeNull()
  const alert = find(tree, (el) => (el.props as BoxProps).role === 'alert')
  expect(alert).not.toBeNull()
  expect(textOf(alert)).toContain(message)
  expect(html).toContain(message.includes('<') ? 'missing &lt;notes&gt;.md' : message)

  const box = messageBox(tree, message)
  expect(box).not.toBeNull()
  const boxClass = classes(box)
  expect(hasToken(boxClass, 'truncate')).toBe(false)
  expect(hasToken(boxClass, 'break-words')).toBe(true)
  expect(boxClass).toContain('[overflow-wrap:anywhere]')
  expect(box?.props.title).toBeUndefined()
  expect(box?.props['aria-hidden']).toBeUndefined()

  expect(html).not.toMatch(/class="[^"]*\btruncate\b/)
  const button = dismissButton(tree)
  expect(button).not.toBeNull()
  expect(button?.props.type).toBe('button')
  expect(button?.props.disabled).not.toBe(true)
  expect(button?.props.tabIndex ?? 0).toBe(0)
  expect(button?.props['aria-label']).toBe('Dismiss')
  expect(button?.props['aria-hidden']).toBeUndefined()
  expect(hasToken(classes(button), 'focus-ring')).toBe(true)
  expect(hasToken(classes(button), 'no-drag')).toBe(true)
  const buttons = countButtons(tree)
  expect(buttons).toBe(1)
  button?.props.onClick?.()
  expect(onDismiss).toHaveBeenCalledTimes(1)
  return { html, onDismiss }
}

function countButtons(node: ReactNode): number {
  if (!node || typeof node !== 'object') return 0
  if (Array.isArray(node)) return node.reduce((sum, child) => sum + countButtons(child), 0)
  const el = node as ReactElement<{ children?: ReactNode }>
  return (el.type === 'button' ? 1 : 0) + countButtons(el.props?.children)
}

afterEach(() => {
  effects.length = 0
  vi.useRealTimers()
})

describe('MeetingOpenErrorToast', () => {
  it('keeps a long failure in the alert and dismisses it from the keyboard', () => {
    const { html } = expectWrapped(LONG)
    expect(html).toContain('Couldn’t open this meeting')
    expect(html).toContain('role="alert"')
    expect(html).toContain('aria-live="assertive"')
    expect(html).not.toContain('title=')
  })

  it('wraps a Windows path and a macOS path instead of cutting them', () => {
    expectWrapped(WIN_PATH)
    expectWrapped(MAC_PATH)
  })

  it('keeps markup-like and multiline reasons intact, escaped, and dismissible', () => {
    const marked = expectWrapped(MARKUP)
    expect(marked.html).toContain('&amp;')
    expect(marked.html).not.toContain('<notes>')
    expectWrapped(MULTILINE)
  })

  it('keeps a whitespace-only reason and still offers Dismiss', () => {
    expectWrapped('   ')
  })

  it('renders nothing for null or an empty reason', () => {
    expect(show(null).tree).toBeNull()
    expect(show(null).html).toBe('')
    expect(show('').tree).toBeNull()
    expect(show('').html).toBe('')
  })

  it('does not dismiss while rendering, and a second click asks again', () => {
    const onDismiss = vi.fn()
    const { tree } = show(LONG, onDismiss)
    expect(onDismiss).not.toHaveBeenCalled()
    const button = dismissButton(tree)
    button?.props.onClick?.()
    button?.props.onClick?.()
    expect(onDismiss).toHaveBeenCalledTimes(2)
  })

  it('withdraws on its own at 4.2s and not a millisecond earlier', () => {
    vi.useFakeTimers()
    const onDismiss = vi.fn()
    show('missing file', onDismiss)
    expect(effects).toHaveLength(1)
    const cleanup = effects[0]()
    vi.advanceTimersByTime(4199)
    expect(onDismiss).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onDismiss).toHaveBeenCalledTimes(1)
    if (typeof cleanup === 'function') cleanup()
  })

  it('cancels the pending auto-dismiss when the toast closes', () => {
    vi.useFakeTimers()
    const onDismiss = vi.fn()
    show('missing file', onDismiss)
    const cleanup = effects[0]()
    expect(typeof cleanup).toBe('function')
    if (typeof cleanup === 'function') cleanup()
    vi.advanceTimersByTime(5000)
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('does not let an older reason dismiss a newer one', () => {
    vi.useFakeTimers()
    const first = vi.fn()
    const second = vi.fn()
    show('first failure', first)
    const stopFirst = effects[0]()
    show('second failure', second)
    const stopSecond = effects[0]()
    if (typeof stopFirst === 'function') stopFirst()
    vi.advanceTimersByTime(4200)
    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
    if (typeof stopSecond === 'function') stopSecond()
  })

  it('schedules no dismiss timer for an empty reason', () => {
    vi.useFakeTimers()
    const onDismiss = vi.fn()
    show(null, onDismiss)
    expect(effects).toHaveLength(1)
    effects[0]()
    vi.advanceTimersByTime(5000)
    expect(onDismiss).not.toHaveBeenCalled()
    show('', onDismiss)
    effects[0]()
    vi.advanceTimersByTime(5000)
    expect(onDismiss).not.toHaveBeenCalled()
  })
})

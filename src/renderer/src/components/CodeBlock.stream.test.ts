/**
 * A code block while its answer streams. Highlighting waits for the block to close, and highlighted HTML is
 * shown only for the exact code it was made from (it used to stay on screen while newer lines were hidden).
 * No DOM here (node environment): React's three hooks are stood in for, and the real Block is driven by hand.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement, ReactNode } from 'react'

const host = vi.hoisted(() => {
  const slots: unknown[] = []
  let at = 0
  return {
    incomplete: false,
    highlighted: [] as string[],
    broken: false,
    render<T>(fn: () => T): T {
      at = 0
      return fn()
    },
    reset() {
      slots.length = 0
      this.highlighted.length = 0
      this.incomplete = false
      this.broken = false
    },
    useState<T>(initial: T): [T, (next: T) => void] {
      const i = at++
      if (!(i in slots)) slots[i] = initial
      return [slots[i] as T, (next: T) => void (slots[i] = next)]
    },
    useRef<T>(initial: T): { current: T } {
      const i = at++
      if (!(i in slots)) slots[i] = { current: initial }
      return slots[i] as { current: T }
    },
    useEffect(effect: () => void | (() => void), deps: unknown[]): void {
      const i = at++
      const slot = slots[i] as { deps: unknown[]; cleanup?: () => void } | undefined
      if (slot && slot.deps.every((d, n) => Object.is(d, deps[n]))) return
      slot?.cleanup?.()
      slots[i] = { deps, cleanup: effect() || undefined }
    }
  }
})

vi.mock('react', () => ({ useState: host.useState, useRef: host.useRef, useEffect: host.useEffect }))
vi.mock('streamdown', () => ({ useIsCodeFenceIncomplete: () => host.incomplete }))
vi.mock('../lib/shiki-client', () => ({
  highlightInWorker: async (code: string) => {
    host.highlighted.push(code)
    if (host.broken) throw new Error('worker gone')
    return `<pre class="shiki"><code>${code}</code></pre>`
  }
}))

import { CodeBlock } from './CodeBlock'

type Props = { children?: ReactNode; dangerouslySetInnerHTML?: { __html: string } }

/** What the block shows: highlighted html, or the plain code. */
function shown(code: string): string {
  const element = CodeBlock({ 'data-block': true, className: 'language-ts', children: code }) as ReactElement<{
    code: string
    lang: string
  }>
  const Block = element.type as (props: { code: string; lang: string }) => ReactElement<Props>
  const tree = host.render(() => Block(element.props))
  const found: string[] = []
  const walk = (node: ReactNode): void => {
    if (Array.isArray(node)) return node.forEach(walk)
    if (!node || typeof node !== 'object') return
    const { type, props } = node as ReactElement<Props>
    if (props.dangerouslySetInnerHTML) found.push(props.dangerouslySetInnerHTML.__html)
    else if (type === 'code') found.push(String(props.children))
    else walk(props.children)
  }
  walk(tree)
  return found.join('')
}

beforeEach(() => {
  vi.useFakeTimers()
  host.reset()
})
afterEach(() => vi.useRealTimers())

describe('CodeBlock while streaming', () => {
  it('never shows highlighted html that is older than the code', async () => {
    shown('const a = 1')
    await vi.advanceTimersByTimeAsync(100)
    expect(shown('const a = 1')).toContain('class="shiki"')
    expect(shown('const a = 1\nconst b = 2')).toContain('const b = 2')
  })

  it('does not highlight a block that is still open', async () => {
    host.incomplete = true
    shown('const a = 1')
    await vi.advanceTimersByTimeAsync(5000)
    expect(host.highlighted).toEqual([])
    expect(shown('const a = 1')).toBe('const a = 1')
  })

  it('highlights once the block closes', async () => {
    host.incomplete = true
    shown('const a = 1')
    host.incomplete = false
    shown('const a = 1')
    await vi.advanceTimersByTimeAsync(100)
    expect(shown('const a = 1')).toContain('class="shiki"')
  })

  it('shows the plain code when the highlighter fails', async () => {
    host.broken = true
    shown('const a = 1')
    await vi.advanceTimersByTimeAsync(100)
    expect(host.highlighted).toEqual(['const a = 1'])
    expect(shown('const a = 1')).toBe('const a = 1')
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { isAskTypingField } from '@shared/overlay-ask-typing'
import {
  ASK_KEY_WINDOW_MS,
  askTypingElement,
  bindAskKeyWindow,
  fieldOnScreen,
  type AskFieldNode
} from './ask-key-window'

interface Doc {
  activeElement: unknown
  addEventListener(type: string, listener: (event: { target: unknown }) => void, capture?: boolean): void
  removeEventListener(type: string, listener: (event: { target: unknown }) => void, capture?: boolean): void
  dispatch(type: string, target: unknown): void
  listening(type: string): boolean
}

function documentStub(): Doc {
  const listeners = new Map<string, Set<(event: { target: unknown }) => void>>()
  return {
    activeElement: null,
    addEventListener(type, listener, capture) {
      if (capture !== true) throw new Error(`expected capture for ${type}`)
      const set = listeners.get(type) ?? new Set()
      set.add(listener)
      listeners.set(type, set)
    },
    removeEventListener(type, listener, capture) {
      if (capture !== true) throw new Error(`expected capture for ${type}`)
      listeners.get(type)?.delete(listener)
    },
    dispatch(type, target) {
      for (const listener of [...(listeners.get(type) ?? [])]) listener({ target })
    },
    listening(type) {
      return (listeners.get(type)?.size ?? 0) > 0
    }
  }
}

function field(patch: Partial<AskFieldNode> = {}): AskFieldNode & { focus: ReturnType<typeof vi.fn> } {
  const node: AskFieldNode & { focus: ReturnType<typeof vi.fn> } = {
    tagName: 'INPUT',
    type: 'text',
    disabled: false,
    readOnly: false,
    clientRects: 1,
    getClientRects: () => [{}],
    focus: vi.fn(),
    closest() {
      return node
    }
  }
  return Object.assign(node, patch)
}

describe('isAskTypingField', () => {
  const base = { tagName: 'INPUT', type: 'text', disabled: false, readOnly: false, clientRects: 1 }

  it('accepts a visible writable text field and a textarea', () => {
    expect(isAskTypingField(base)).toBe(true)
    expect(isAskTypingField({ ...base, type: undefined })).toBe(true)
    expect(isAskTypingField({ ...base, type: 'SEARCH' })).toBe(true)
    expect(isAskTypingField({ ...base, type: 'number' })).toBe(true)
    expect(isAskTypingField({ ...base, tagName: 'textarea', type: undefined })).toBe(true)
  })

  it('rejects controls that are not a place to type, and malformed fields', () => {
    expect(isAskTypingField(null)).toBe(false)
    expect(isAskTypingField(undefined)).toBe(false)
    expect(isAskTypingField({ ...base, tagName: '' })).toBe(false)
    expect(isAskTypingField({ ...base, disabled: true })).toBe(false)
    expect(isAskTypingField({ ...base, readOnly: true })).toBe(false)
    expect(isAskTypingField({ ...base, clientRects: 0 })).toBe(false)
    expect(isAskTypingField({ ...base, clientRects: Number.NaN })).toBe(false)
    for (const type of ['checkbox', 'button', 'file', 'range', 'hidden', 'submit']) {
      expect(isAskTypingField({ ...base, type }), type).toBe(false)
    }
    expect(isAskTypingField({ ...base, tagName: 'BUTTON' })).toBe(false)
  })
})

describe('fieldOnScreen', () => {
  const open = { width: 880, height: 120 }
  const parked = { width: 8, height: 2 }

  it('sees a field in the open bar and ignores one outside a parked hairline', () => {
    const ask = { width: 420, height: 28, top: 16, bottom: 44, left: 20, right: 440 }
    const clipped = { width: 420, height: 28, top: 0, bottom: 28, left: 0, right: 420 }
    expect(fieldOnScreen(ask, open)).toBe(true)
    expect(fieldOnScreen(ask, parked)).toBe(false)
    expect(fieldOnScreen(clipped, parked)).toBe(false)
    expect(fieldOnScreen(clipped, { width: 880, height: 44 })).toBe(true)
    expect(fieldOnScreen({ width: 0, height: 28, top: 0, bottom: 28, left: 0, right: 0 }, open)).toBe(false)
    expect(fieldOnScreen(undefined, open)).toBe(false)
    expect(fieldOnScreen({}, parked)).toBe(false)
    expect(fieldOnScreen({}, open)).toBe(true)
  })
})

describe('bindAskKeyWindow', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('a click asks for the key window once, and a later focus-in does not', async () => {
    const doc = documentStub()
    const input = field()
    const focusWindow = vi.fn(() => Promise.resolve())
    bindAskKeyWindow(doc, focusWindow)
    doc.dispatch('pointerdown', input)
    await Promise.resolve()
    expect(focusWindow).toHaveBeenCalledTimes(1)
    expect(input.focus).toHaveBeenCalledTimes(1)
    doc.activeElement = input
    doc.dispatch('focusin', input)
    await Promise.resolve()
    expect(focusWindow).toHaveBeenCalledTimes(1)
    expect(input.focus).toHaveBeenCalledTimes(1)
  })

  it('a focus-in with no pointer-down does not ask for the key window', () => {
    const doc = documentStub()
    const input = field()
    const focusWindow = vi.fn()
    bindAskKeyWindow(doc, focusWindow)
    doc.activeElement = input
    doc.dispatch('focusin', input)
    expect(focusWindow).not.toHaveBeenCalled()
    expect(doc.listening('focusin')).toBe(false)
  })

  it('a child of the field counts, and non-fields do not steal the key window', () => {
    const doc = documentStub()
    const input = field()
    const span = { closest: () => input }
    const focusWindow = vi.fn()
    bindAskKeyWindow(doc, focusWindow)
    doc.dispatch('pointerdown', span)
    expect(focusWindow).toHaveBeenCalledTimes(1)
    for (const target of [
      null,
      { closest: () => null },
      field({ type: 'checkbox' }),
      field({ type: 'file' }),
      field({ disabled: true }),
      field({ readOnly: true }),
      field({ getClientRects: () => [] }),
      field({ getClientRects: () => { throw new Error('detached') } }),
      { tagName: 'DIV' }
    ]) {
      doc.dispatch('pointerdown', target)
    }
    expect(focusWindow).toHaveBeenCalledTimes(1)
    expect(askTypingElement(span)).toBe(input)
    expect(askTypingElement(null)).toBeNull()
    const parked = { width: 8, height: 2 }
    const offscreen = field({
      getClientRects: () => [{ width: 420, height: 28, top: 16, bottom: 44, left: 20, right: 440 }]
    })
    expect(askTypingElement(offscreen, parked)).toBeNull()
    expect(askTypingElement(offscreen, { width: 880, height: 120 })).toBe(offscreen)
  })

  it('a missing bridge, a thrown request, and a rejected request stay usable', async () => {
    const quiet = documentStub()
    const input = field()
    const stopMissing = bindAskKeyWindow(quiet, undefined)
    quiet.dispatch('pointerdown', input)
    expect(input.focus).not.toHaveBeenCalled()
    stopMissing()

    const thrown = documentStub()
    const thrownField = field()
    const stopThrow = bindAskKeyWindow(thrown, () => {
      throw new Error('bridge down')
    })
    thrown.dispatch('pointerdown', thrownField)
    expect(thrownField.focus).toHaveBeenCalledTimes(1)
    thrown.dispatch('pointerdown', thrownField)
    expect(thrownField.focus).toHaveBeenCalledTimes(2)
    stopThrow()

    const rejected = documentStub()
    const rejectedField = field()
    let calls = 0
    bindAskKeyWindow(rejected, () => {
      calls += 1
      return Promise.reject(new Error('ipc'))
    })
    rejected.dispatch('pointerdown', rejectedField)
    await Promise.resolve()
    expect(calls).toBe(1)
    expect(rejectedField.focus).toHaveBeenCalledTimes(1)
    rejected.dispatch('pointerdown', rejectedField)
    await Promise.resolve()
    expect(calls).toBe(2)
  })

  it('a request that never settles unlocks the next gesture after the timeout', () => {
    vi.useFakeTimers()
    const doc = documentStub()
    const input = field()
    const focusWindow = vi.fn(() => new Promise<void>(() => undefined))
    const stop = bindAskKeyWindow(doc, focusWindow)
    doc.dispatch('pointerdown', input)
    doc.dispatch('pointerdown', input)
    expect(focusWindow).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(ASK_KEY_WINDOW_MS)
    doc.dispatch('pointerdown', input)
    expect(focusWindow).toHaveBeenCalledTimes(2)
    stop()
    expect(doc.listening('pointerdown')).toBe(false)
    expect(doc.listening('focusin')).toBe(false)
    doc.dispatch('pointerdown', input)
    expect(focusWindow).toHaveBeenCalledTimes(2)
  })

  it('a late resolve after the timeout does not focus the field twice', async () => {
    vi.useFakeTimers()
    const doc = documentStub()
    const input = field({
      focus: vi.fn(() => {
        doc.activeElement = input
      })
    })
    let resolve = (): void => undefined
    const focusWindow = vi.fn(() => new Promise<void>((done) => { resolve = done }))
    bindAskKeyWindow(doc, focusWindow)
    doc.dispatch('pointerdown', input)
    vi.advanceTimersByTime(ASK_KEY_WINDOW_MS)
    expect(input.focus).toHaveBeenCalledTimes(1)
    resolve()
    await Promise.resolve()
    expect(input.focus).toHaveBeenCalledTimes(1)
  })
})

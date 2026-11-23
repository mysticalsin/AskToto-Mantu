import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallTypeListResult } from '@shared/call-type-ipc'
import { CallTypeControl, CallTypeUndoToast } from './CallTypeControl'
import { changeCallType, dismissCallTypeUndo, getCallTypes, resetCallTypes, undoCallType } from './call-type-store'

const MAP: CallTypeListResult = {
  'a.md': { category: 'sales', subtype: 'negotiation', source: 'calendar' },
  'b.md': { category: 'unknown', source: 'model', needsClassification: true },
  'c.md': { category: 'personal', source: 'user' }
}
const snap = () => ({ map: MAP, busy: new Set<string>(), errors: {}, notes: {} })

const set = vi.fn()
const list = vi.fn()
beforeEach(() => {
  set.mockReset().mockResolvedValue({ ok: true, changed: true })
  list.mockReset().mockResolvedValue(MAP)
  ;(globalThis as { window?: unknown }).window = { toto: { callTypeSet: set, callTypeList: list } }
  resetCallTypes(snap())
})
afterEach(() => {
  delete (globalThis as { window?: unknown }).window
  resetCallTypes()
})

describe('undo after marking a meeting Personal', () => {
  it('offers the previous type after a successful change to Personal', async () => {
    await changeCallType('a.md', 'personal')
    expect(getCallTypes().undo).toEqual({ file: 'a.md', previous: 'sales/negotiation' })
  })

  it('restoring sends the previous type back through the same checked path and clears the offer', async () => {
    await changeCallType('a.md', 'personal')
    set.mockClear()
    expect(await undoCallType()).toBeNull()
    expect(set).toHaveBeenCalledWith('a.md', 'sales/negotiation')
    expect(getCallTypes().undo).toBeNull()
  })

  it('offers nothing when there was no previous type, when the change failed, or for any other target', async () => {
    await changeCallType('b.md', 'personal') // unknown before: nothing to restore
    expect(getCallTypes().undo ?? null).toBeNull()
    set.mockResolvedValueOnce({ ok: false, error: 'Could not save the call type.' })
    await changeCallType('a.md', 'personal')
    expect(getCallTypes().undo ?? null).toBeNull()
    await changeCallType('a.md', 'recruiting/screening')
    expect(getCallTypes().undo ?? null).toBeNull()
    await changeCallType('c.md', 'personal') // already personal
    expect(getCallTypes().undo ?? null).toBeNull()
  })

  it('a later change to the same meeting withdraws the offer, and dismiss clears it', async () => {
    await changeCallType('a.md', 'personal')
    await changeCallType('a.md', 'sales')
    expect(getCallTypes().undo ?? null).toBeNull()
    await changeCallType('a.md', 'personal')
    dismissCallTypeUndo()
    expect(getCallTypes().undo).toBeNull()
    expect(await undoCallType()).toBeNull()
    expect(set).not.toHaveBeenLastCalledWith('a.md', 'sales/negotiation')
  })

  it('the offer and the Personal chip survive the re-read that no longer lists the meeting', async () => {
    const { 'a.md': _dropped, ...without } = MAP
    list.mockResolvedValue(without)
    await changeCallType('a.md', 'personal')
    expect(getCallTypes().undo).toEqual({ file: 'a.md', previous: 'sales/negotiation' })
    expect(getCallTypes().map['a.md']).toEqual({ category: 'personal', source: 'user' })
    expect(renderToStaticMarkup(<CallTypeControl file="b.md" />)).toContain('Needs a call type')
    set.mockClear()
    expect(await undoCallType()).toBeNull()
    expect(set).toHaveBeenCalledWith('a.md', 'sales/negotiation')
    expect(getCallTypes().map['a.md']).toEqual({ category: 'sales', subtype: 'negotiation', source: 'user' })
  })

  it('the toast renders nothing for a meeting without an offer', () => {
    expect(renderToStaticMarkup(<CallTypeUndoToast file="a.md" />)).toBe('')
  })
})

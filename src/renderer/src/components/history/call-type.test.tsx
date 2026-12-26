import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallTypeListResult } from '@shared/call-type-ipc'
import { CallTypeControl, callTypeChipText } from './CallTypeControl'
import { CallTypeFilterBar } from './call-type-filter'
import {
  applyNeedsFilter,
  currentValue,
  filesNeedingCallType,
  menuGroups,
  menuKey,
  needsFilterLabel
} from '@shared/call-type-menu'
import { changeCallType, getCallTypes, refreshCallTypes, resetCallTypes } from './call-type-store'

const MAP: CallTypeListResult = {
  'a.md': { category: 'sales', subtype: 'negotiation', source: 'calendar' },
  'b.md': { category: 'unknown', source: 'model', needsClassification: true, title: 'Intro call', date: '2026-10-02' },
  'c.md': { category: 'recruiting', source: 'user' }
}
const snap = (over: Partial<ReturnType<typeof getCallTypes>> = {}) => ({
  map: MAP,
  busy: new Set<string>(),
  errors: {},
  notes: {},
  ...over
})

afterEach(() => resetCallTypes())

describe('call type chip', () => {
  it('shows the category, subtype and source, with the full sentence as its name', () => {
    resetCallTypes(snap())
    const html = renderToStaticMarkup(<CallTypeControl file="a.md" />)
    expect(html).toContain('Sales · Negotiation')
    expect(html).toContain('from the title or invite')
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('aria-label="Call type: Sales · Negotiation (from the title or invite). Change call type"')
    expect(html).not.toContain('role="menu"')
  })

  it('an unclassified meeting reads as a call to action and says why', () => {
    resetCallTypes(snap())
    const html = renderToStaticMarkup(<CallTypeControl file="b.md" />)
    expect(html).toContain('Needs a call type')
    expect(html).toContain('Nothing is stored from this meeting until you choose a call type.')
    expect(html).not.toContain('from the title or invite')
  })

  it('renders nothing for a meeting the brain has not seen, and passes the roving tab index through', () => {
    resetCallTypes(snap())
    expect(renderToStaticMarkup(<CallTypeControl file="nope.md" />)).toBe('')
    expect(renderToStaticMarkup(<CallTypeControl file="a.md" tabIndex={-1} />)).toContain('tabindex="-1"')
  })

  it('shows progress and failure, and announces the failure', () => {
    resetCallTypes(snap({ busy: new Set(['a.md']) }))
    const busy = renderToStaticMarkup(<CallTypeControl file="a.md" />)
    expect(busy).toContain('Updating…')
    expect(busy).toContain('disabled=""')
    resetCallTypes(snap({ errors: { 'a.md': 'Could not save the call type.' } }))
    const failed = renderToStaticMarkup(<CallTypeControl file="a.md" />)
    expect(failed).toContain('Not saved')
    expect(failed).toContain('role="alert"')
    expect(callTypeChipText(MAP['a.md'], 'x').name).toContain('not saved')
  })
})

describe('call type menu logic', () => {
  it('groups every category with its subtypes, and marks the one in force', () => {
    const groups = menuGroups()
    expect(groups.map((g) => g.group)).toEqual(['Sales', 'Recruiting', 'Delivery', 'Internal', 'Personal'])
    expect(groups[0].choices.map((c) => c.value)).toContain('sales/negotiation')
    expect(currentValue(MAP['a.md'])).toBe('sales/negotiation')
    expect(currentValue(MAP['c.md'])).toBe('recruiting')
    expect(currentValue(MAP['b.md'])).toBeNull()
    expect(currentValue(undefined)).toBeNull()
  })

  it('moves with the arrow keys (wrapping), Home and End; Escape returns focus; Tab leaves', () => {
    expect(menuKey('ArrowDown', 2, 3)).toEqual({ kind: 'focus', index: 0 })
    expect(menuKey('ArrowUp', 0, 3)).toEqual({ kind: 'focus', index: 2 })
    expect(menuKey('ArrowDown', -1, 3)).toEqual({ kind: 'focus', index: 0 })
    expect(menuKey('Home', 2, 3)).toEqual({ kind: 'focus', index: 0 })
    expect(menuKey('End', 0, 3)).toEqual({ kind: 'focus', index: 2 })
    expect(menuKey('Escape', 1, 3)).toEqual({ kind: 'close', restoreFocus: true })
    expect(menuKey('Tab', 1, 3)).toEqual({ kind: 'close', restoreFocus: false })
    expect(menuKey('a', 1, 3)).toEqual({ kind: 'none' })
    expect(menuKey('ArrowDown', 0, 0)).toEqual({ kind: 'close', restoreFocus: true })
  })
})

describe('the "Needs a call type" filter', () => {
  const rows = [{ file: 'a.md' }, { file: 'b.md' }, { file: 'c.md' }]
  it('lists the meetings that need one and narrows the rows to them', () => {
    expect(filesNeedingCallType(MAP)).toEqual(['b.md'])
    expect(applyNeedsFilter(rows, MAP, true)).toEqual([{ file: 'b.md' }])
    expect(applyNeedsFilter(rows, MAP, false)).toEqual(rows)
    expect(needsFilterLabel(3)).toBe('Needs a call type (3)')
  })
  it('the bar appears only while there is something to classify, and is a labelled toggle', () => {
    const base = { shown: rows, only: false, setOnly: () => {} }
    expect(renderToStaticMarkup(<CallTypeFilterBar filter={{ ...base, needing: 0 }} />)).toBe('')
    const html = renderToStaticMarkup(<CallTypeFilterBar filter={{ ...base, needing: 2 }} />)
    expect(html).toContain('Needs a call type (2)')
    expect(html).toContain('aria-pressed="false"')
    expect(renderToStaticMarkup(<CallTypeFilterBar filter={{ ...base, needing: 2, only: true }} />)).toContain(
      'aria-pressed="true"'
    )
  })
})

describe('changing a call type from the renderer', () => {
  const set = vi.fn()
  const list = vi.fn()
  beforeEach(() => {
    set.mockReset()
    list.mockReset().mockResolvedValue(MAP)
    ;(globalThis as { window?: unknown }).window = { toto: { callTypeSet: set, callTypeList: list } }
    resetCallTypes(snap())
  })
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window
  })

  it('sends the file and the closed-vocabulary value, then re-reads the list', async () => {
    set.mockResolvedValue({ ok: true, changed: true })
    expect(await changeCallType('a.md', 'recruiting/screening')).toBeNull()
    expect(set).toHaveBeenCalledWith('a.md', 'recruiting/screening')
    expect(list).toHaveBeenCalledTimes(1)
    expect(getCallTypes().busy.size).toBe(0)
  })
  it('keeps the failure for the row and tells the user when re-extraction waits for a provider', async () => {
    set.mockResolvedValueOnce({ ok: false, error: 'Could not save the call type.' })
    expect(await changeCallType('a.md', 'personal')).toBe('Could not save the call type.')
    expect(getCallTypes().errors['a.md']).toBe('Could not save the call type.')
    set.mockResolvedValueOnce({ ok: true, changed: true, deferred: true })
    await changeCallType('a.md', 'sales')
    expect(getCallTypes().errors['a.md']).toBeUndefined()
    expect(getCallTypes().notes['a.md']).toContain('AI provider')
    set.mockRejectedValueOnce(new Error('boom'))
    expect(await changeCallType('a.md', 'sales')).toBe('Could not change the call type.')
  })

  it('keeps the chosen type on the row while the brain re-extracts it, then takes the list once it has the row', async () => {
    const { 'a.md': _dropped, ...without } = MAP
    list.mockResolvedValue(without)
    set.mockResolvedValue({ ok: true, changed: true })
    expect(await changeCallType('a.md', 'recruiting/screening')).toBeNull()
    expect(getCallTypes().map['a.md']).toEqual({ category: 'recruiting', subtype: 'screening', source: 'user' })
    expect(getCallTypes().map['b.md']).toEqual(MAP['b.md'])
    const html = renderToStaticMarkup(<CallTypeControl file="a.md" />)
    expect(html).toContain('Recruiting · Screening')
    expect(html).toContain('set by you')
    await refreshCallTypes()
    expect(getCallTypes().map['a.md']).toEqual({ category: 'recruiting', subtype: 'screening', source: 'user' })
    list.mockResolvedValue(MAP)
    await refreshCallTypes()
    expect(getCallTypes().map['a.md']).toEqual(MAP['a.md'])
    list.mockResolvedValue(without)
    await refreshCallTypes()
    expect(getCallTypes().map['a.md']).toBeUndefined()
  })

  it('a failed or unchanged change adds nothing; a deferred change keeps its note with the chip', async () => {
    const { 'a.md': _dropped, ...without } = MAP
    list.mockResolvedValue(without)
    set.mockResolvedValueOnce({ ok: false, error: 'Could not save the call type.' })
    await changeCallType('a.md', 'personal')
    expect(getCallTypes().map['a.md']).toBeUndefined()
    set.mockResolvedValueOnce({ ok: true, changed: false })
    await changeCallType('a.md', 'sales')
    expect(getCallTypes().map['a.md']).toBeUndefined()
    set.mockResolvedValueOnce({ ok: true, changed: true, deferred: true })
    await changeCallType('a.md', 'sales')
    const html = renderToStaticMarkup(<CallTypeControl file="a.md" />)
    expect(html).toContain('Sales')
    expect(html).toContain('AI provider')
  })
})

import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chipText } from './CallTypeMenu'
import { CallTypeMenu } from './CallTypeMenu'
import { NeedsCallType } from './NeedsCallType'
import { setCallType } from '../lib/callTypes'

afterEach(() => {
  delete (globalThis as { window?: unknown }).window
})

describe('Intelligence call type chip', () => {
  it('words: source on a classified meeting, a call to action on an unclassified one', () => {
    expect(chipText({ category: 'sales', subtype: 'negotiation', source: 'calendar' }).name).toBe(
      'Call type: Sales · Negotiation (from the title or invite). Change call type'
    )
    expect(chipText({ category: 'unknown', source: 'model', needsClassification: true }).label).toBe('Needs a call type')
    expect(chipText({ category: 'sales', source: 'user' }, 'oops').label).toBe('Not saved')
  })

  it('is a menu button inside Métis, and a plain label in a static data file', () => {
    const item = { category: 'recruiting', source: 'mode' } as const
    expect(renderToStaticMarkup(<CallTypeMenu file="a.md" item={item} />)).not.toContain('aria-haspopup')
    ;(globalThis as { window?: unknown }).window = { intelligence: { setCallType: vi.fn() } }
    const html = renderToStaticMarkup(<CallTypeMenu file="a.md" item={item} />)
    expect(html).toContain('aria-haspopup="menu"')
    expect(html).toContain('Recruiting')
    expect(html).toContain('from the mode')
  })
})

describe('Intelligence call type chip width', () => {
  it('has no width cap, so the word is never cut to make room for where it came from', () => {
    ;(globalThis as { window?: unknown }).window = { intelligence: { setCallType: vi.fn() } }
    const html = renderToStaticMarkup(<CallTypeMenu file="a.md" item={{ category: 'internal', source: 'calendar' }} />)
    expect(html).toContain('>Internal<')
    expect(html).toContain('from the title or invite')
    expect(html).not.toContain('max-w-')
  })
})

describe('Needs a call type panel', () => {
  const map = { 'b.md': { category: 'unknown', source: 'model', needsClassification: true, title: 'Intro call', date: '2026-10-02' } } as const
  it('shows the meetings waiting, why, and a pressed-state filter toggle', () => {
    ;(globalThis as { window?: unknown }).window = { intelligence: { setCallType: vi.fn() } }
    const html = renderToStaticMarkup(<NeedsCallType callTypes={map} onlyNeeding={true} onToggle={() => {}} onChanged={() => {}} />)
    expect(html).toContain('1 meeting needs a call type')
    expect(html).toContain('Intro call')
    expect(html).toContain('Nothing is stored from these meetings until you choose')
    expect(html).toContain('aria-pressed="true"')
  })
  it('renders nothing when every meeting has a type', () => {
    expect(renderToStaticMarkup(<NeedsCallType callTypes={{}} onlyNeeding={false} onToggle={() => {}} onChanged={() => {}} />)).toBe('')
  })
})

describe('setCallType bridge', () => {
  it('sends file and label, returns the error or the provider note', async () => {
    const fn = vi.fn()
    ;(globalThis as { window?: unknown }).window = { intelligence: { setCallType: fn } }
    fn.mockResolvedValueOnce({ ok: true, changed: true })
    expect(await setCallType('a.md', 'sales/demo')).toEqual({ error: null })
    expect(fn).toHaveBeenCalledWith('a.md', 'sales/demo')
    fn.mockResolvedValueOnce({ ok: true, changed: true, deferred: true })
    expect((await setCallType('a.md', 'sales')).note).toContain('AI provider')
    fn.mockResolvedValueOnce({ ok: false, error: 'Could not save the call type.' })
    expect(await setCallType('a.md', 'sales')).toEqual({ error: 'Could not save the call type.' })
    fn.mockRejectedValueOnce(new Error('x'))
    expect((await setCallType('a.md', 'sales')).error).toBe('Could not change the call type.')
    delete (globalThis as { window?: unknown }).window
    expect((await setCallType('a.md', 'sales')).error).toContain('inside Métis')
  })
})

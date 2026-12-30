import { afterEach, describe, expect, it, vi } from 'vitest'
import { deferred } from '../../test-helpers/hook-runtime'
import { setRecapActionDone, updateRecapTagsInMarkdown } from '../recap-section-parser'
import { applyInlineRecapChange, type EditedRecap } from './review-recap'

const BASE = '## Action items\n- [ ] Send it\n- [ ] Book it'
const ONE = '## Action items\n- [x] Send it\n- [ ] Book it'
const BOTH = '## Action items\n- [x] Send it\n- [x] Book it'

function host() {
  const writes: { text: string; result: ReturnType<typeof deferred<{ ok: boolean; error?: string }>> }[] = []
  const state = { edited: null as EditedRecap | null, error: null as string | null }
  const savedPathRef = { current: '/meetings/a.md' }
  const onRecapSaved = vi.fn()
  const onUpdateRecap = vi.fn((_file: string, text: string) => {
    const result = deferred<{ ok: boolean; error?: string }>()
    writes.push({ text, result })
    return result.promise
  })
  const change = (change: (text: string) => string): void =>
    applyInlineRecapChange({
      savedPath: '/meetings/a.md',
      savedPathRef,
      recapSaving: false,
      recapText: state.edited?.text ?? BASE,
      recapBase: BASE,
      prevEdited: state.edited,
      change,
      setEditedRecap: (next) => {
        state.edited = next
      },
      setRecapEditError: (error) => {
        state.error = error
      },
      onUpdateRecap,
      onRecapSaved
    })
  const tick = (index: number): void => change((text) => setRecapActionDone(text, index, true))
  // The file is read before a write, so a write starts a moment after its change.
  const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))
  const answer = async (n: number, result: { ok: boolean; error?: string }): Promise<void> => {
    await flush()
    writes[n]!.result.resolve(result)
    await flush()
  }
  return { writes, state, onRecapSaved, change, tick, flush, answer }
}

describe('saving ticks', () => {
  it('saves two quick ticks one after the other, the second holding both', async () => {
    const h = host()
    h.tick(0)
    h.tick(1)
    await h.flush()
    expect(h.writes.map((w) => w.text)).toEqual([ONE])
    await h.answer(0, { ok: true })
    expect(h.writes.map((w) => w.text)).toEqual([ONE, BOTH])
    await h.answer(1, { ok: true })
    expect(h.state).toEqual({ edited: { base: BASE, text: BOTH }, error: null })
    expect(h.onRecapSaved.mock.calls).toEqual([[BOTH]])
  })

  it('takes a tick back and says why when its save fails', async () => {
    const h = host()
    h.tick(0)
    await h.answer(0, { ok: false, error: 'Disk is full.' })
    expect(h.state).toEqual({ edited: null, error: 'Disk is full.' })
    expect(h.onRecapSaved).not.toHaveBeenCalled()
  })

  it('goes back only to what was saved when the second of two ticks fails', async () => {
    const h = host()
    h.tick(0)
    h.tick(1)
    await h.answer(0, { ok: true })
    await h.answer(1, { ok: false, error: 'Disk is full.' })
    expect(h.state).toEqual({ edited: { base: BASE, text: ONE }, error: 'Disk is full.' })
    expect(h.onRecapSaved.mock.calls).toEqual([[ONE]])
  })
})

describe('a small change on a screen without the marked moments', () => {
  const marks = '## Marked moments\n\n- 10:00: keep this'
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it.each([
    ['a tag', (text: string) => updateRecapTagsInMarkdown(text, ['beta'])],
    ['a tick', (text: string) => setRecapActionDone(text, 0, true)]
  ])('keeps them in the file after %s', async (_what, change) => {
    vi.stubGlobal('window', { toto: { recallRead: async () => ({ ok: true, recap: `${BASE}\n\n${marks}` }) } })
    const h = host()
    h.change(change)
    await h.flush()
    expect(h.writes.map((w) => w.text)).toEqual([`${change(BASE)}\n\n${marks}`])
    expect(h.state.edited?.text).toBe(change(BASE))
  })
})

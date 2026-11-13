/**
 * The suggestion carousel's edit and accept flows when the owner acts again before main has answered: closing the
 * editor mid-save, saving twice, editing another card, accepting twice, and a rejecting adjust call.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CardView } from '@shared/suggestions'
import { deferred, mountComponent, type Deferred, type Mounted } from '../../test-helpers/hook-runtime'
import { SuggestionCarousel, SuggestionCarouselView } from './SuggestionCarousel'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const NOW = Date.now()
const card = (n: number): CardView => ({
  id: String(n).padStart(24, '0'),
  revision: 1,
  nonce: 'f'.repeat(32),
  title: `Card ${n}`,
  evidence: [{ sourceKind: 'calendar', label: 'Budget review', eventAt: NOW, retrievedAt: NOW }],
  createdAt: NOW,
  expiresAt: NOW + 3_600_000
})
const A = card(1)
const B = card(2)
const anchor = { isConnected: true } as unknown as HTMLElement

type AdjustCall = { action: string; id: string }
let adjustCalls: AdjustCall[]
let gates: Partial<Record<string, Deferred<unknown>>>
let adjust: ReturnType<typeof vi.fn>
let accept: ReturnType<typeof vi.fn>
let mounted: Array<Mounted<never>>

beforeEach(() => {
  adjustCalls = []
  gates = {}
  adjust = vi.fn((req: AdjustCall) => {
    adjustCalls.push({ action: req.action, id: req.id })
    return (
      (gates[`${req.action}:${req.id}`] ?? gates[req.action])?.promise ?? Promise.resolve({ ok: true, revision: 2 })
    )
  })
  accept = vi.fn(async () => ({ ok: true, sources: [] }))
  mounted = []
  vi.stubGlobal('document', {
    visibilityState: 'hidden',
    addEventListener: () => {},
    removeEventListener: () => {}
  })
  vi.stubGlobal('window', {
    toto: {
      quietOutputOffer: vi.fn(async () => {}),
      suggestions: { adjust, accept, shown: vi.fn(async () => ({ ok: true })), list: vi.fn(), dismiss: vi.fn() }
    }
  })
})
afterEach(() => {
  for (const m of mounted) m.unmount()
  vi.unstubAllGlobals()
})

async function openCarousel() {
  const refetch = vi.fn(async () => {})
  const m = mountComponent(
    SuggestionCarousel as never,
    {
      mode: 'settings',
      source: { list: { ok: true, cards: [A, B], lastShownId: null }, refetch }
    } as never
  ) as Mounted<never>
  mounted.push(m)
  await m.settle()
  const view = () => m.byType(SuggestionCarouselView)[0]!.props
  return { m, view, refetch }
}
const countOf = (action: string, id?: string): number =>
  adjustCalls.filter((c) => c.action === action && (id === undefined || c.id === id)).length

describe('suggestion edit flow', () => {
  it('does not commit an edit that was closed while its draft was still being made', async () => {
    const draft = deferred<unknown>()
    gates.draft = draft
    const { m, view } = await openCarousel()
    view().onEdit(A, anchor)
    await m.settle()
    view().onEditChange('A better title')
    await m.settle()
    view().onEditSave()
    await m.settle()
    view().onEditCancel()
    await m.settle()

    draft.resolve({ ok: true, revision: 2 })
    await m.settle()

    expect(countOf('commit')).toBe(0)
    expect(countOf('cancel', A.id)).toBe(1)
    expect(view().editing).toBeNull()
  })

  it('drafts and commits once when Save is pressed twice', async () => {
    const draft = deferred<unknown>()
    gates.draft = draft
    const { m, view } = await openCarousel()
    view().onEdit(A, anchor)
    await m.settle()
    view().onEditChange('A better title')
    await m.settle()
    view().onEditSave()
    view().onEditSave()
    await m.settle()
    draft.resolve({ ok: true, revision: 2 })
    await m.settle()

    expect(countOf('draft')).toBe(1)
    expect(countOf('commit')).toBe(1)
  })

  it('cancels the drafted session of card A when the owner starts editing card B', async () => {
    const draft = deferred<unknown>()
    gates.draft = draft
    const { m, view } = await openCarousel()
    view().onEdit(A, anchor)
    await m.settle()
    view().onEditChange('A better title')
    await m.settle()
    view().onEditSave()
    await m.settle()

    view().onEdit(B, anchor)
    await m.settle()
    draft.resolve({ ok: true, revision: 2 })
    await m.settle()

    expect(countOf('commit', A.id)).toBe(0)
    expect(countOf('cancel', A.id)).toBe(1)
    // A's late answer must not close the editor that now belongs to card B.
    expect(view().editing?.id).toBe(B.id)
  })

  it('closes the editor with a message when adjust rejects', async () => {
    const draft = deferred<unknown>()
    gates.draft = draft
    const { m, view } = await openCarousel()
    view().onEdit(A, anchor)
    await m.settle()
    view().onEditChange('A better title')
    await m.settle()
    view().onEditSave()
    await m.settle()
    draft.reject(new Error('ipc closed'))
    await m.settle()

    expect(view().editing).toBeNull()
    expect(view().announcement).not.toBe('')
    expect(view().announcement).not.toBe('Saved.')
  })
})

describe('suggestion edit when the carousel unmounts', () => {
  it('does not commit a save whose draft lands after the owner left, and discards the draft', async () => {
    const draft = deferred<unknown>()
    gates.draft = draft
    const { m, view } = await openCarousel()
    view().onEdit(A, anchor)
    await m.settle()
    view().onEditChange('A better title')
    await m.settle()
    view().onEditSave()
    await m.settle()

    m.unmount()
    draft.resolve({ ok: true, revision: 2 })
    await m.settle()

    expect(countOf('commit')).toBe(0)
    expect(countOf('cancel', A.id)).toBe(1)
  })

  it('leaves a commit that is already in flight alone', async () => {
    const commit = deferred<unknown>()
    gates.commit = commit
    const { m, view } = await openCarousel()
    view().onEdit(A, anchor)
    await m.settle()
    view().onEditChange('A better title')
    await m.settle()
    view().onEditSave()
    await m.settle()
    expect(countOf('commit')).toBe(1)

    m.unmount()
    commit.resolve({ ok: true, revision: 2 })
    await m.settle()

    expect(countOf('cancel')).toBe(0)
  })
})

describe('suggestion edit closed or replaced while its commit is in flight', () => {
  async function saveUntilCommitting() {
    const commit = deferred<unknown>()
    gates.commit = commit
    const carousel = await openCarousel()
    carousel.view().onEdit(A, anchor)
    await carousel.m.settle()
    carousel.view().onEditChange('A better title')
    await carousel.m.settle()
    carousel.view().onEditSave()
    await carousel.m.settle()
    expect(countOf('commit')).toBe(1)
    return { ...carousel, commit }
  }

  it('Cancel does not send a cancel that races the commit', async () => {
    const { m, view, commit } = await saveUntilCommitting()
    view().onEditCancel()
    await m.settle()
    commit.resolve({ ok: true, revision: 2 })
    await m.settle()

    expect(countOf('cancel')).toBe(0)
  })

  it('editing another card does not send a cancel that races the commit', async () => {
    const { m, view, commit } = await saveUntilCommitting()
    view().onEdit(B, anchor)
    await m.settle()
    commit.resolve({ ok: true, revision: 2 })
    await m.settle()

    expect(countOf('cancel')).toBe(0)
    expect(view().editing?.id).toBe(B.id)
  })
})

describe('suggestion commits of two edits overlapping', () => {
  it("A finishing its commit does not clear the in-flight mark of B's commit", async () => {
    const commitA = deferred<unknown>()
    const commitB = deferred<unknown>()
    gates[`commit:${A.id}`] = commitA
    gates[`commit:${B.id}`] = commitB
    const { m, view } = await openCarousel()
    view().onEdit(A, anchor)
    await m.settle()
    view().onEditChange('A better title')
    await m.settle()
    view().onEditSave()
    await m.settle()
    view().onEdit(B, anchor)
    await m.settle()
    view().onEditChange('B better title')
    await m.settle()
    view().onEditSave()
    await m.settle()
    expect(countOf('commit', B.id)).toBe(1)

    commitA.resolve({ ok: true, revision: 2 })
    await m.settle()
    view().onEditCancel()
    await m.settle()
    commitB.resolve({ ok: true, revision: 2 })
    await m.settle()

    expect(countOf('cancel')).toBe(0)
  })
})

describe('suggestion save result reporting', () => {
  async function startSaveWithCommitPending() {
    const commit = deferred<unknown>()
    gates.commit = commit
    const carousel = await openCarousel()
    carousel.view().onEdit(A, anchor)
    await carousel.m.settle()
    carousel.view().onEditChange('A better title')
    await carousel.m.settle()
    carousel.view().onEditSave()
    await carousel.m.settle()
    return { ...carousel, commit }
  }

  it('still announces Saved when Cancel was pressed while the commit was in flight', async () => {
    const { m, view, commit } = await startSaveWithCommitPending()
    view().onEditCancel()
    await m.settle()
    commit.resolve({ ok: true, revision: 2 })
    await m.settle()

    expect(view().announcement).toBe('Saved.')
  })

  it('reports a failed list refresh after a good commit as a refresh problem, not a failed save', async () => {
    const { m, view, refetch, commit } = await startSaveWithCommitPending()
    refetch.mockRejectedValueOnce(new Error('list failed'))
    commit.resolve({ ok: true, revision: 2 })
    await m.settle()

    expect(view().announcement).toMatch(/^Saved/)
    expect(view().announcement).not.toContain('Could not save')
  })

  // Cancel while the commit is in flight, then the list refresh fails. HEAD fails at toBe('Saved.'): the refresh
  // problem is announced for an edit the owner already closed.
  it('does not report a failed refresh for an edit that was closed while its commit was in flight', async () => {
    const { m, view, refetch, commit } = await startSaveWithCommitPending()
    view().onEditCancel()
    await m.settle()
    refetch.mockRejectedValueOnce(new Error('list failed'))
    commit.resolve({ ok: true, revision: 2 })
    await m.settle()

    expect(view().announcement).toBe('Saved.')
  })
})

describe('suggestion accept', () => {
  it('sends one accept when the control is pressed twice before main answers', async () => {
    const answer = deferred<{ ok: true; sources: string[] }>()
    accept.mockReturnValueOnce(answer.promise)
    const { m, view } = await openCarousel()
    view().onAccept(A, anchor)
    view().onAccept(A, anchor)
    await m.settle()
    answer.resolve({ ok: true, sources: [] })
    await m.settle()

    expect(accept).toHaveBeenCalledTimes(1)
  })
})

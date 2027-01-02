import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrainRead, BrainStatus } from '@shared/brain'
import { INTELLIGENCE_STATUS_UNAVAILABLE } from '@shared/intelligence-pass'
import { mountComponent, textOf } from '../test-helpers/hook-runtime'
import { BrainView } from './BrainView'
import { DealRow } from './BrainDealRow'
import { BrainIndexErrorBanner } from './brain/BrainIndexErrorBanner'
import { IntelligenceUpdateButton } from './IntelligenceUpdateButton'

vi.mock('react', async (original) =>
  (await import('../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

function createFakeDocument(initiallyHidden: boolean) {
  let hidden = initiallyHidden
  const listeners = new Map<string, Set<() => void>>()
  const doc = {
    get hidden() {
      return hidden
    },
    addEventListener(event: string, fn: () => void) {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event)?.add(fn)
    },
    removeEventListener(event: string, fn: () => void) {
      listeners.get(event)?.delete(fn)
    }
  }
  const setHidden = (next: boolean): void => {
    hidden = next
    for (const fn of listeners.get('visibilitychange') ?? []) fn()
  }
  return { doc, setHidden }
}

function sampleBrainRead(): BrainRead {
  return {
    meetings: [],
    people: [],
    accounts: [],
    deals: [
      {
        id: 'deal-1',
        name: 'Acme Renewal',
        account: 'Acme',
        outcome: 'open',
        meetings: ['m1.md'],
        commitments: [
          {
            meeting: 'm1.md',
            date: 'TBD-unparseable-date',
            by: 'you',
            text: 'Send revised quote',
            status: 'open'
          }
        ]
      }
    ],
    decisions: {},
    graph: { nodes: [], edges: [] },
    index: { revision: 1, ingested: {}, warnings: [] }
  } as unknown as BrainRead
}

function sampleBrainStatus(): BrainStatus {
  return {
    meetings: 1,
    ingestedFiles: ['m1.md'],
    people: 1,
    accounts: 1,
    deals: 1,
    nodes: 1,
    edges: 0,
    warnings: 0,
    revision: 1
  } as unknown as BrainStatus
}

/** More promise rounds than the page's first reads take, so no test depends on their exact number. */
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 50; i++) await Promise.resolve()
}

describe('BrainView hardening (NaN commitment age, hidden-tab poll pause, signed-out dashboard error)', () => {
  let mounted: Array<{ unmount: () => void }> = []

  beforeEach(() => {
    mounted = []
  })

  afterEach(() => {
    for (const view of mounted) view.unmount()
    mounted = []
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function mountBrainView(initiallyHidden: boolean, recallList = (): Promise<unknown[]> => Promise.resolve([])) {
    const { doc, setHidden } = createFakeDocument(initiallyHidden)
    const brainStatus = vi.fn(() => Promise.resolve(sampleBrainStatus()))
    const brainOpenDashboard = vi.fn(() =>
      Promise.reject(new Error("Error invoking remote method 'brain:openDashboard': Error: Not signed in."))
    )
    vi.stubGlobal('document', doc)
    vi.stubGlobal('window', {
      toto: {
        brainRead: vi.fn(() => Promise.resolve(sampleBrainRead())),
        brainStatus,
        recallList,
        brainAttention: vi.fn(() => Promise.resolve({ items: [] })),
        getSettings: vi.fn(() =>
          Promise.resolve({
            providerReady: true,
            localFallbackReady: false,
            localSummaryReady: false,
            usageStats: { meetingsSummarized: 0, conversationMinutes: 0, firstMeetingAt: 0 },
            timeSaved: { writeupRatio: 0.25, floorMin: 5, capMin: 45 }
          })
        ),
        brainOpenDashboard
      }
    })
    const view = mountComponent(BrainView, { onBack: () => undefined })
    mounted.push(view)
    return { view, brainStatus, brainOpenDashboard, setHidden }
  }

  it('dates a deal by its latest meeting, also when an older one was read after it', () => {
    const ref = (file: string, date: string) => ({ file, date, title: file })
    const view = mountComponent(DealRow, {
      deal: {
        id: 'deal-1',
        name: 'Harbor Upgrade',
        account: '',
        stage: '',
        outcome: 'open',
        win_likelihood_band: null,
        band_evidence: '',
        velocity: { signal: 'no-hard-date-found', evidence: '' },
        meetings: [ref('new.md', '2026-12-29T12:00:00'), ref('old.md', '2026-12-10T12:00:00')]
      } as never,
      decision: undefined,
      onSetOutcome: () => undefined,
      onSaveDecision: () => Promise.resolve(null),
      onOpenRecord: () => undefined,
      accountIdByName: new Map<string, string>()
    })
    mounted.push(view)
    expect(textOf(view.tree())).toContain(new Date('2026-12-29T12:00:00').toLocaleDateString())
  })

  it('never renders NaNd for a commitment with an unparseable date', async () => {
    const { view } = mountBrainView(false)
    await view.settle()
    const rendered = textOf(view.tree())
    expect(rendered).toContain('Send revised quote')
    expect(rendered).not.toContain('NaNd')
  })

  it('shows what was learned although the meetings folder does not answer', async () => {
    const { view } = mountBrainView(false, () => Promise.reject(new Error('History could not be read.')))
    await view.settle()
    const rendered = textOf(view.tree())
    expect(rendered).toContain('Send revised quote')
    expect(rendered).not.toContain('History could not be read.')
  })

  it('never says there are no meetings while the list is unread, and asks again until it arrives', async () => {
    vi.useFakeTimers()
    let away = true
    const recallList = vi.fn(
      (): Promise<unknown[]> => (away ? Promise.reject(new Error('History could not be read.')) : Promise.resolve([]))
    )
    const { view, setHidden } = mountBrainView(false, recallList)
    const tick = async (ms: number): Promise<void> => {
      await vi.advanceTimersByTimeAsync(ms)
      await flushMicrotasks()
    }
    await tick(0)
    expect(textOf(view.tree())).toContain('Your saved meetings could not be read.')

    setHidden(true)
    const atHide = recallList.mock.calls.length
    await tick(20_000)
    expect(recallList).toHaveBeenCalledTimes(atHide)

    away = false
    setHidden(false)
    await tick(2_000)
    expect(recallList).toHaveBeenCalledTimes(atHide + 1)
    expect(textOf(view.tree())).not.toContain('could not be read')

    await tick(20_000)
    expect(recallList).toHaveBeenCalledTimes(atHide + 1)
  })

  it('keeps the empty brain from claiming anything about meetings it could not read', async () => {
    const { view } = mountBrainView(false, () => Promise.reject(new Error('History could not be read.')))
    vi.mocked(window.toto.brainStatus).mockResolvedValue({ ...sampleBrainStatus(), meetings: 0 })
    await view.settle()
    const rendered = textOf(view.tree())
    expect(rendered).toContain('Your saved meetings could not be read. Métis tries again by itself.')
    expect(rendered).not.toContain('Save a meeting')
    expect(
      view.all().find((el) => el.type === IntelligenceUpdateButton && el.props.variant === 'accent')?.props
    ).toMatchObject({ disabled: true })
  })

  it('offers to rebuild an index under another key, although the read of everything fails', async () => {
    vi.useFakeTimers()
    const reason = "The index can't be read: it was encrypted with a key this device doesn't have."
    const { view } = mountBrainView(false)
    vi.mocked(window.toto.brainRead).mockRejectedValue(new Error('no index'))
    vi.mocked(window.toto.brainStatus).mockResolvedValue({ ...sampleBrainStatus(), error: reason })
    for (const ms of [0, 2_000]) {
      await vi.advanceTimersByTimeAsync(ms)
      await flushMicrotasks()
    }
    const rendered = textOf(view.tree())
    expect(rendered).toContain(reason)
    expect(rendered).not.toContain(INTELLIGENCE_STATUS_UNAVAILABLE)
    expect(view.all().find((el) => el.type === BrainIndexErrorBanner)?.props).toMatchObject({ error: reason })
  })

  it('pauses brainStatus polling while document.hidden is true and refreshes when visible', async () => {
    vi.useFakeTimers()
    const { brainStatus, setHidden } = mountBrainView(true)
    await flushMicrotasks()

    const callsWhileHidden = brainStatus.mock.calls.length
    vi.advanceTimersByTime(10_000)
    await flushMicrotasks()
    expect(brainStatus.mock.calls.length).toBe(callsWhileHidden)

    setHidden(false)
    await flushMicrotasks()
    expect(brainStatus.mock.calls.length).toBeGreaterThan(callsWhileHidden)
  })

  it('maps signed-out brainOpenDashboard IPC rejection to clean sign-in guidance', async () => {
    const { view, brainOpenDashboard } = mountBrainView(false)
    await view.settle()
    const openBtn = view
      .all()
      .find((el) => el.type === 'button' && textOf(el).includes('Open the full Mantu Intelligence dashboard'))
    expect(openBtn).toBeDefined()
    openBtn?.props.onClick()
    await view.settle()
    expect(brainOpenDashboard).toHaveBeenCalledTimes(1)
    expect(textOf(view.tree())).toContain('Sign in with your Mantu account first.')
    expect(textOf(view.tree())).not.toContain('Error invoking remote method')
  })

  it('says on the overview that what the damaged corrections file holds is not applied again', async () => {
    const { view, brainStatus } = mountBrainView(false)
    brainStatus.mockResolvedValue({ ...sampleBrainStatus(), corruptionBlocked: true })
    await view.settle()

    expect(textOf(view.tree())).toContain('A copy of it is kept, and what it holds is not applied again.')
    expect(textOf(view.tree())).toContain('Reset corrections lock')
  })
})

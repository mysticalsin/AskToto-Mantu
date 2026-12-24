import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrainRead, BrainStatus } from '@shared/brain'
import { mountComponent, textOf } from '../test-helpers/hook-runtime'
import { BrainView } from './BrainView'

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

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 12; i++) await Promise.resolve()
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
})

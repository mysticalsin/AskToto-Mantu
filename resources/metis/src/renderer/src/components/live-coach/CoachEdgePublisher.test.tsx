import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IntelBrief } from '@shared/live-coach/company-intel'
import { initialCoachState } from '@shared/live-coach/engine'
import type { LiveCoachApi } from '../../lib/live-coach/use-live-coach'
import { deferred, mountComponent, type Mounted } from '../../test-helpers/hook-runtime'
import { CoachEdgeLivePublisher } from './CoachEdgePublisher'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const SAMPLE: IntelBrief = {
  company: 'Acme',
  generatedAtMs: 1_700_000_000_000,
  bullets: [
    {
      text: 'Acme opens a Lyon office',
      tip: '',
      sourceId: 'gdelt-news',
      sourceName: 'Reuters',
      date: '2026-11-12',
      url: 'https://www.reuters.com/a'
    }
  ]
}

const coach = {
  state: initialCoachState(),
  done: vi.fn(),
  notUseful: vi.fn(),
  togglePause: vi.fn(),
  userPaused: false,
  consentNeeded: false,
  answerConsent: vi.fn(),
  enabled: true,
  aiReady: null
} as LiveCoachApi

describe('CoachEdgePublisher', () => {
  let mounted: Mounted<{ listening: boolean }> | null = null
  afterEach(() => {
    mounted?.unmount()
    mounted = null
    vi.unstubAllGlobals()
  })

  it('publishes again when company intel arrives after the brief, with the same brief result', async () => {
    const intel = deferred<IntelBrief | null>()
    const publish = vi.fn(async () => undefined)
    let due: (() => void) | null = null
    vi.stubGlobal('window', {
      toto: {
        coachEdge: { publish, onAct: () => () => undefined },
        liveCoach: {
          briefGet: vi.fn(async () => ({ kind: 'empty' })),
          intelBrief: vi.fn(() => intel.promise),
          onBriefDue: (listener: () => void) => {
            due = listener
            return () => undefined
          }
        }
      }
    })
    const Harness = ({ listening }: { listening: boolean }): null => {
      CoachEdgeLivePublisher({
        coach,
        listening,
        stopping: false,
        contentProtection: true,
        onHideIt: vi.fn()
      })
      return null
    }
    mounted = mountComponent(Harness, { listening: false })
    await mounted.settle()
    expect(due).not.toBeNull()
    due!()
    await mounted.settle()
    const settled = publish.mock.calls.length
    expect(settled).toBeGreaterThan(0)
    const beforeIntel = publish.mock.calls[settled - 1][0]
    expect(beforeIntel.brief.result).toEqual({ kind: 'empty' })
    expect(beforeIntel.brief.intel ?? null).toBeNull()
    intel.resolve(SAMPLE)
    await mounted.settle()
    expect(publish.mock.calls.length).toBeGreaterThan(settled)
    const after = publish.mock.calls[publish.mock.calls.length - 1][0]
    expect(after.brief.intel).toEqual(SAMPLE)
    expect(after.brief.result).toEqual({ kind: 'empty' })
  })
})

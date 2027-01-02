import { readFileSync } from 'node:fs'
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

  it('hands the edge window the sources a prep lookup could not reach', async () => {
    const publish = vi.fn(async () => undefined)
    let act: ((action: unknown) => void) | null = null
    vi.stubGlobal('window', {
      toto: {
        coachEdge: {
          publish,
          onAct: (listener: (action: unknown) => void) => {
            act = listener
            return () => undefined
          }
        },
        liveCoach: {
          briefGet: vi.fn(async () => ({ kind: 'empty' })),
          onBriefDue: () => () => undefined,
          intelTest: vi.fn(async () => ({ kind: 'empty', brief: null, failed: ['Wikipedia'], unasked: true }))
        }
      }
    })
    const Harness = ({ listening }: { listening: boolean }): null => {
      CoachEdgeLivePublisher({ coach, listening, stopping: false, contentProtection: true, onHideIt: vi.fn() })
      return null
    }
    mounted = mountComponent(Harness, { listening: false })
    await mounted.settle()
    act!({ type: 'prep-company', company: 'Contoso', seq: 1 })
    await mounted.settle()
    expect((publish.mock.calls.at(-1) as unknown[])[0]).toMatchObject({
      prep: { phase: 'empty', failed: ['Wikipedia'], unasked: true }
    })
  })

  it('publishes the account context the overlay asked for', async () => {
    const northwind = {
      kind: 'ready' as const,
      company: 'Northwind Example',
      accountId: 'northwind-example',
      people: [{ name: 'Avery Quinn', role: 'Operations Lead' }],
      deals: [],
      meetings: [],
      wins: [],
      news: [],
      newsGap: 'no-cached-news' as const
    }
    const publish = vi.fn(async () => undefined)
    const contextGet = vi.fn(async () => northwind)
    vi.stubGlobal('window', {
      toto: {
        coachEdge: { publish, onAct: () => () => undefined },
        liveCoach: { contextGet }
      }
    })
    const Harness = (): null => {
      CoachEdgeLivePublisher({
        coach,
        listening: false,
        stopping: false,
        contentProtection: true,
        onHideIt: vi.fn()
      })
      return null
    }
    mounted = mountComponent(Harness, {})
    await mounted.settle()
    expect(contextGet).toHaveBeenCalled()
    const sent = publish.mock.calls.map((call) => call[0])
    expect(sent.some((view) => view.context?.company === 'Northwind Example')).toBe(true)
  })

  it('pins once when listening stops, and not when it never started', async () => {
    const contextPin = vi.fn(async () => undefined)
    const publish = vi.fn(async () => undefined)
    vi.stubGlobal('window', {
      toto: {
        coachEdge: { publish, onAct: () => () => undefined },
        liveCoach: { contextPin }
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
    expect(contextPin).not.toHaveBeenCalled()
    mounted.unmount()
    mounted = mountComponent(Harness, { listening: true })
    await mounted.settle()
    expect(contextPin).not.toHaveBeenCalled()
    mounted.update({ listening: false })
    await mounted.settle()
    expect(contextPin).toHaveBeenCalledTimes(1)
    mounted.update({ listening: false })
    await mounted.settle()
    expect(contextPin).toHaveBeenCalledTimes(1)
  })

  it('calls coach.nudgeNow when the edge window sends nudge-now', async () => {
    let onActCb: ((action: unknown) => void) | null = null
    const nudgeNow = vi.fn()
    const publish = vi.fn(async () => undefined)
    vi.stubGlobal('window', {
      toto: {
        coachEdge: {
          publish,
          onAct: (cb: (action: unknown) => void) => {
            onActCb = cb
            return () => undefined
          }
        },
        liveCoach: {}
      }
    })
    const Harness = (): null => {
      CoachEdgeLivePublisher({
        coach: { ...coach, nudgeNow },
        listening: true,
        stopping: false,
        contentProtection: true,
        onHideIt: vi.fn()
      })
      return null
    }
    mounted = mountComponent(Harness, {})
    await mounted.settle()
    expect(onActCb).not.toBeNull()
    onActCb!('nudge-now')
    expect(nudgeNow).toHaveBeenCalledOnce()
  })

  it('dedupes publish IPC calls when re-rendered with an identical coach view', async () => {
    const publish = vi.fn(async () => undefined)
    vi.stubGlobal('window', {
      toto: {
        coachEdge: { publish, onAct: () => () => undefined },
        liveCoach: {}
      }
    })
    const Harness = ({ listening }: { listening: boolean }): null => {
      CoachEdgeLivePublisher({
        coach: { ...coach },
        listening,
        stopping: false,
        contentProtection: true,
        onHideIt: vi.fn()
      })
      return null
    }
    mounted = mountComponent(Harness, { listening: false })
    await mounted.settle()
    const initialCalls = publish.mock.calls.length
    expect(initialCalls).toBe(1)

    mounted.update({ listening: false })
    await mounted.settle()
    expect(publish.mock.calls.length).toBe(1)

    mounted.update({ listening: true })
    await mounted.settle()
    expect(publish.mock.calls.length).toBe(2)
  })

  it('swallows owner-session-refused publish/contextPin rejections without unhandled rejections', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => void unhandled.push(reason)
    process.on('unhandledRejection', onUnhandled)
    try {
      const publish = vi.fn(() => Promise.reject(new Error('owner-session-refused')))
      const contextPin = vi.fn(() => Promise.reject(new Error('owner-session-refused')))
      vi.stubGlobal('window', {
        toto: {
          coachEdge: { publish, onAct: () => () => undefined },
          liveCoach: { contextPin }
        }
      })
      const Harness = ({ listening }: { listening: boolean }): null => {
        CoachEdgeLivePublisher({
          coach: { ...coach },
          listening,
          stopping: false,
          contentProtection: true,
          onHideIt: vi.fn()
        })
        return null
      }
      mounted = mountComponent(Harness, { listening: true })
      await mounted.settle()
      mounted.update({ listening: false })
      await mounted.settle()
      await new Promise((r) => setTimeout(r, 10))
      expect(publish).toHaveBeenCalled()
      expect(contextPin).toHaveBeenCalled()
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('clears the dedupe cache after a failed publish so a retry sends the live view again', async () => {
    let failNext = true
    const publish = vi.fn(() => (failNext ? Promise.reject(new Error('owner-session-refused')) : Promise.resolve()))
    vi.stubGlobal('window', {
      toto: {
        coachEdge: { publish, onAct: () => () => undefined },
        liveCoach: {}
      }
    })
    const Harness = ({ listening }: { listening: boolean }): null => {
      CoachEdgeLivePublisher({
        coach: { ...coach, consentNeeded: listening },
        listening,
        stopping: false,
        contentProtection: true,
        onHideIt: vi.fn()
      })
      return null
    }
    mounted = mountComponent(Harness, { listening: true })
    await mounted.settle()
    await new Promise((r) => setTimeout(r, 5))
    expect(publish).toHaveBeenCalledTimes(1)
    failNext = false
    mounted.update({ listening: true })
    await mounted.settle()
    expect(publish).toHaveBeenCalledTimes(2)
  })
})

const TSX = String.fromCharCode(46, 116, 115, 120)
const TS = String.fromCharCode(46, 116, 115)

describe('coach context is asked in the overlay and drawn on the edge', () => {
  it('keeps the ask out of the edge window and its preload', () => {
    const edge = readFileSync(new URL(`../../coach/CoachEdge${TSX}`, import.meta.url), 'utf8')
    const publisher = readFileSync(new URL(`./CoachEdgePublisher${TSX}`, import.meta.url), 'utf8')
    const preload = readFileSync(new URL(`../../../../../src/preload/coach${TS}`, import.meta.url), 'utf8')
    expect(edge).not.toContain('useCoachContext')
    expect(edge).not.toContain('contextGet')
    expect(publisher).toContain('useCoachContext')
    expect(preload).not.toContain('liveCoach')
    expect(preload).not.toContain('contextGet')
  })
})

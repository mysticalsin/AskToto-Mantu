import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { COACH_EDGE_QUIET, isCoachEdgeLive } from '@shared/coach-edge'
import { BaseSettingsSchema, DEFAULT_SETTINGS } from '@shared/ipc'
import type { TranscriptLine } from '@shared/transcript-line'
import { mountComponent, type Mounted } from '../../test-helpers/hook-runtime'
import { CoachEdgePublisher } from '../../components/live-coach/CoachEdgePublisher'
import { coachEnabled, useLiveCoach, type LiveCoachApi, type LiveCoachInput } from './use-live-coach'
import { useOrgCoachingOff } from './use-org-coaching'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

/** Fresh settings, as a first run writes them: the owner has not touched the coach switch. */
const FRESH = DEFAULT_SETTINGS
const SECOND = 1000

let latest: LiveCoachApi
const Harness = (input: LiveCoachInput): null => {
  latest = useLiveCoach(input)
  return null
}
let orgReads = 0
const OrgHarness = ({ active }: { active: boolean }): null => {
  useOrgCoachingOff(active)
  return null
}

const lines = (): TranscriptLine[] => [
  { speaker: 'you', text: 'So here is the first part of what I wanted to say', t: Date.now() - 100 * SECOND },
  { speaker: 'them', text: 'We need a price by Friday and a named owner', t: Date.now() - 60 * SECOND },
  { speaker: 'you', text: 'and then the second part, and the third part', t: Date.now() - 2 * SECOND }
]

const input = (settings: LiveCoachInput['settings']): LiveCoachInput => ({
  lines: lines(),
  listening: true,
  capturing: true,
  paused: false,
  error: null,
  meetingStartMs: Date.now() - 10 * 60 * SECOND,
  plannedEndMs: null,
  settings,
  orgCoachingOff: false
})

const api = {
  analyze: vi.fn(),
  consentGet: vi.fn(),
  consentSet: vi.fn(),
  modelReady: vi.fn(),
  briefGet: vi.fn(),
  briefRefresh: vi.fn(),
  briefInProgress: vi.fn(),
  orgCoachingOff: vi.fn(),
  onBriefDue: vi.fn(() => () => undefined)
}
const coachEdge = { publish: vi.fn(async () => undefined), onAct: vi.fn(() => () => undefined) }
const getQuietPolicy = vi.fn(async () => ({ coachCue: 'allow' }))
const quietOutputOffer = vi.fn(async () => ({}))
let mounted: Mounted<Record<string, never>> | Mounted<LiveCoachInput> | Mounted<{ active: boolean }> | null = null

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(new Date('2026-11-24T15:00:00Z'))
  for (const fn of Object.values(api)) if ('mockReset' in fn) fn.mockReset()
  api.consentGet.mockResolvedValue('unset')
  api.briefGet.mockResolvedValue({ kind: 'unavailable' })
  api.briefRefresh.mockResolvedValue({ kind: 'unavailable' })
  api.briefInProgress.mockResolvedValue(false)
  api.modelReady.mockResolvedValue(false)
  api.analyze.mockResolvedValue({ kind: 'unavailable' })
  api.orgCoachingOff.mockImplementation(async () => {
    orgReads += 1
    return false
  })
  api.onBriefDue.mockImplementation(() => () => undefined)
  coachEdge.publish.mockClear()
  orgReads = 0
  vi.stubGlobal('window', {
    toto: { liveCoach: api, coachEdge, getQuietPolicy, quietOutputOffer },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  })
})
afterEach(() => {
  mounted?.unmount()
  mounted = null
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const liveCalls = (): number =>
  Object.entries(api).reduce((n, [name, fn]) => (name === 'onBriefDue' ? n : n + fn.mock.calls.length), 0)

describe('the coach is OFF by default', () => {
  it('fresh settings have the switch off, and the engine reports it disabled', () => {
    expect(BaseSettingsSchema.shape.liveCoach.parse(undefined)).toBe(false)
    expect(FRESH.liveCoach).toBe(false)
    expect((DEFAULT_SETTINGS as Record<string, unknown>).liveCoach).toBe(false)
    expect(coachEnabled(FRESH, false)).toBe(false)
  })

  it('in a live call with fresh settings nothing runs: no ask, no consent read, no model, no listening', async () => {
    const m = mountComponent(Harness, input(FRESH))
    mounted = m
    await m.settle()
    await vi.advanceTimersByTimeAsync(90 * SECOND)
    await m.settle()
    expect(latest.enabled).toBe(false)
    expect(latest.consentNeeded).toBe(false)
    expect(latest.state.status).toBe('off')
    expect(latest.state.arbiter.visible).toBeNull()
    expect(liveCalls()).toBe(0)
    expect(getQuietPolicy).not.toHaveBeenCalled()
    expect(quietOutputOffer).not.toHaveBeenCalled()
  })

  it('does not even ask the organisation about coaching while the switch is off', async () => {
    const m = mountComponent(OrgHarness, { active: false })
    mounted = m
    await m.settle()
    expect(orgReads).toBe(0)
  })

  it('the overlay publishes the quiet panel, not a live view, while the switch stays off', async () => {
    const coach = { state: { status: 'off' }, enabled: false } as unknown as LiveCoachApi
    const m = mountComponent(CoachEdgePublisher, {
      coach,
      listening: true,
      stopping: false,
      contentProtection: true,
      onHideIt: () => undefined
    })
    mounted = m as unknown as Mounted<Record<string, never>>
    await m.settle()
    expect(coachEdge.publish).toHaveBeenCalledTimes(1)
    expect(coachEdge.publish).toHaveBeenCalledWith(COACH_EDGE_QUIET)
    expect(isCoachEdgeLive(COACH_EDGE_QUIET)).toBe(false)
    expect(coachEdge.onAct).not.toHaveBeenCalled()
    expect(api.briefGet).not.toHaveBeenCalled()
  })

  it('turning it on still goes through the consent gate: the gate shows and no check runs until a yes', async () => {
    const on = { liveCoach: true, liveCoachIntensity: 'standard' } as const
    const m = mountComponent(Harness, input(on))
    mounted = m
    await m.settle()
    await vi.advanceTimersByTimeAsync(60 * SECOND)
    await m.settle()
    expect(latest.enabled).toBe(true)
    expect(latest.consentNeeded).toBe(true)
    expect(api.consentGet).toHaveBeenCalled()
    expect(api.analyze).not.toHaveBeenCalled()
    expect(latest.state.arbiter.visible).toBeNull()
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QA_EVENT_SOURCE, type QaLine } from '@shared/live-coach/qa'
import { mountComponent, type Mounted } from '../../test-helpers/hook-runtime'
import { useLiveCoach, type LiveCoachApi, type LiveCoachInput } from './use-live-coach'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const SECOND = 1000
const NOT_RECORDING: LiveCoachInput = {
  lines: [],
  listening: false,
  capturing: false,
  paused: false,
  error: null,
  meetingStartMs: 0,
  plannedEndMs: null,
  settings: { liveCoach: true, liveCoachIntensity: 'standard' },
  orgCoachingOff: false
}

let latest: LiveCoachApi
const Harness = (input: LiveCoachInput): null => {
  latest = useLiveCoach(input)
  return null
}

let mounted: Mounted<LiveCoachInput> | null
let consentGet: ReturnType<typeof vi.fn>
let win: Record<string, unknown>
let listeners: Array<(e: unknown) => void>

/** What the preload bridge does: post a tagged message to the page. */
const post = (
  event: { type: 'start' | 'stop' } | { type: 'lines'; lines: readonly QaLine[] },
  source: unknown = win
): void => listeners.forEach((l) => l({ source, data: { source: QA_EVENT_SOURCE, ...event } }))
const monologue = (): QaLine[] =>
  [100, 70, 40, 2].map((ago, n) => ({
    speaker: 'you',
    text: `part number ${n} of the story`,
    t: Date.now() - ago * SECOND
  }))

async function run(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await mounted?.settle()
}
/** `qaFlag` is the value the preload exposes from the launch arguments. A page script can always set `window.totoQa`. */
async function mountWith(qaFlag: boolean, consent: string): Promise<void> {
  consentGet = vi.fn(async () => consent)
  listeners = []
  win = {
    toto: {
      getQuietPolicy: vi.fn(async () => ({ coachCue: 'allow' })),
      quietOutputOffer: vi.fn(async () => ({})),
      liveCoach: { qa: qaFlag, consentGet, consentSet: vi.fn(async (_k: string, s: string) => s) }
    },
    addEventListener: (_type: string, fn: (e: unknown) => void) => listeners.push(fn),
    removeEventListener: vi.fn(),
    totoQa: {}
  }
  vi.stubGlobal('window', win)
  mounted = mountComponent(Harness, NOT_RECORDING)
  await mounted.settle()
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(new Date('2026-11-19T15:00:00Z'))
  mounted = null
})
afterEach(() => {
  mounted?.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('coach QA harness meeting', () => {
  it('a harness start puts the coach into a live meeting that asks for consent like any other', async () => {
    await mountWith(true, 'unset')
    expect(latest.harness).toBeFalsy()
    post({ type: 'start' })
    await run(0)
    expect(latest.harness).toBe(true)
    expect(consentGet).toHaveBeenCalledWith(String(Date.now()))
    expect(latest.consentNeeded).toBe(true)
  })

  it('fed lines reach the real engine through the hook, so cues come from its rules', async () => {
    await mountWith(true, 'accepted')
    post({ type: 'start' })
    await run(0)
    post({ type: 'lines', lines: monologue() })
    await run(2 * SECOND)
    expect(latest.state.status).toBe('on')
    expect(latest.state.arbiter.visible?.type).toBe('pace')
  })

  it('fed lines do nothing while the meeting is refused', async () => {
    await mountWith(true, 'refused')
    post({ type: 'start' })
    await run(0)
    post({ type: 'lines', lines: monologue() })
    await run(2 * SECOND)
    expect(latest.state.status).toBe('off')
    expect(latest.state.arbiter.visible).toBeNull()
  })

  it('stop ends the harness meeting', async () => {
    await mountWith(true, 'accepted')
    post({ type: 'start' })
    await run(0)
    post({ type: 'stop' })
    await run(0)
    expect(latest.harness).toBe(false)
    expect(latest.state.status).toBe('off')
  })

  it('with the preload flag absent, a page that sets window.totoQa and posts a start does nothing', async () => {
    await mountWith(false, 'accepted')
    post({ type: 'start' })
    await run(0)
    expect(latest.harness).toBe(false)
    expect(latest.state.status).toBe('off')
    expect(consentGet).not.toHaveBeenCalled()
  })

  it('ignores a message from another window', async () => {
    await mountWith(true, 'accepted')
    post({ type: 'start' }, {})
    await run(0)
    expect(latest.harness).toBe(false)
  })
})

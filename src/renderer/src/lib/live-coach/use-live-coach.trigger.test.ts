/** When the model is asked at all: a reason, or a long stretch of new talk. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptLine } from '@shared/transcript-line'
import { mountComponent, type Mounted } from '../../test-helpers/hook-runtime'
import { useLiveCoach, type LiveCoachInput } from './use-live-coach'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const SECOND = 1000
const SETTINGS = { liveCoach: true, liveCoachIntensity: 'standard' } as const
const NOTES = 'we usually review the notes on Mondays'
const them = (text: string, ago: number): TranscriptLine => ({ speaker: 'them', text, t: Date.now() - ago })

const Harness = (input: LiveCoachInput): null => {
  useLiveCoach(input)
  return null
}

let analyze: ReturnType<typeof vi.fn>
let mounted: Mounted<LiveCoachInput> | null

async function start(lines: TranscriptLine[], settings: LiveCoachInput['settings'] = SETTINGS) {
  mounted = mountComponent(Harness, {
    lines,
    listening: true,
    capturing: true,
    paused: false,
    error: null,
    meetingStartMs: Date.now(),
    plannedEndMs: null,
    settings,
    orgCoachingOff: false
  })
  await mounted.settle()
  return mounted
}
async function run(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await mounted?.settle()
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(new Date('2026-11-18T15:00:00Z'))
  mounted = null
  analyze = vi.fn(async () => ({ kind: 'ok', output: { checklist: [], captures: [] } }))
  vi.stubGlobal('window', {
    toto: {
      getQuietPolicy: vi.fn(async () => ({ coachCue: 'allow' })),
      quietOutputOffer: vi.fn(async () => ({})),
      liveCoach: {
        analyze,
        consentGet: vi.fn(async () => 'accepted'),
        consentSet: vi.fn(async (_key: string, state: string) => state),
        modelReady: vi.fn(async () => true)
      }
    },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  })
})
afterEach(() => {
  mounted?.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('useLiveCoach: when the model is asked', () => {
  it('stays quiet through small talk until 60 seconds passed with enough new words', async () => {
    const lines = [them(NOTES, 2 * SECOND)]
    const m = await start(lines)
    for (let i = 0; i < 65; i++) {
      if (i === 55) expect(analyze).not.toHaveBeenCalled()
      lines.push(them(`and another thing number ${lines.length}`, 0))
      m.update({ lines: [...lines] })
      await run(SECOND)
    }
    expect(analyze).toHaveBeenCalledTimes(1)
  })

  it('asks at once on a question, and never twice within 4 seconds', async () => {
    const lines = [them('Can you send the plan?', SECOND)]
    const m = await start(lines)
    await run(2 * SECOND)
    expect(analyze).toHaveBeenCalledTimes(1)
    lines.push(them('And who signs it off on your side?', 0))
    m.update({ lines: [...lines] })
    await run(SECOND)
    expect(analyze).toHaveBeenCalledTimes(1)
    await run(3 * SECOND)
    expect(analyze).toHaveBeenCalledTimes(2)
  })

  it('tells the model the meeting type, with no checklist outside sales', async () => {
    const settings = { ...SETTINGS, ...{ mode: 'meeting' } }
    await start([them('What is your pricing?', SECOND)], settings)
    await run(2 * SECOND)
    expect(analyze.mock.calls[0][0]).toMatchObject({ mode: 'meeting', open: [] })
  })
})

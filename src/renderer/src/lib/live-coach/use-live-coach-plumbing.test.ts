import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { meetingKeyOf } from '@shared/live-coach/consent'
import { CHECKLIST_ITEMS } from '@shared/live-coach/types'
import type { TranscriptLine } from '@shared/transcript-line'
import { mountComponent, type Mounted } from '../../test-helpers/hook-runtime'
import { type LiveCoachApi, type LiveCoachInput, useLiveCoach } from './use-live-coach'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

const SECOND = 1000
const SETTINGS = { liveCoach: true, liveCoachIntensity: 'standard' as const }
const QUOTE = 'weekly reporting eats two days of my team, a real risk'

let latest: LiveCoachApi
const Harness = (input: LiveCoachInput): null => {
  latest = useLiveCoach(input)
  return null
}

let mounted: Mounted<LiveCoachInput> | null
let consentGet: ReturnType<typeof vi.fn>
let consentSet: ReturnType<typeof vi.fn>
let modelReady: ReturnType<typeof vi.fn>
let analyze: ReturnType<typeof vi.fn>
let briefInProgressDetail: ReturnType<typeof vi.fn>
let mcpPush: ReturnType<typeof vi.fn>
let sourcesList: ReturnType<typeof vi.fn>

function input(over: Partial<LiveCoachInput> = {}): LiveCoachInput {
  return {
    lines: [],
    listening: true,
    capturing: true,
    paused: false,
    error: null,
    meetingStartMs: Date.now() - 10 * 60 * SECOND,
    plannedEndMs: null,
    settings: SETTINGS,
    orgCoachingOff: false,
    ...over
  }
}

async function start(over: Partial<LiveCoachInput> = {}): Promise<Mounted<LiveCoachInput>> {
  mounted = mountComponent(Harness, input(over))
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
  consentGet = vi.fn(async () => 'accepted')
  consentSet = vi.fn(async (_key: string, state: string) => state)
  modelReady = vi.fn(async () => false)
  analyze = vi.fn(async () => ({ kind: 'ok', output: { checklist: [], captures: [] } }))
  briefInProgressDetail = vi.fn(async () => ({ inProgress: false, plannedEndMs: null }))
  mcpPush = vi.fn(async () => ({ ok: false }))
  sourcesList = vi.fn(async () => [])
  vi.stubGlobal('window', {
    toto: {
      getQuietPolicy: vi.fn(async () => ({ coachCue: 'allow' })),
      quietOutputOffer: vi.fn(async () => ({})),
      mcpPush,
      liveCoach: {
        analyze,
        consentGet,
        consentSet,
        modelReady,
        briefInProgressDetail,
        sourcesList,
        sourcesQuery: vi.fn(async () => [])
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

describe('useLiveCoach plumbing', () => {
  it('keeps asking the model after every checklist item is done', async () => {
    modelReady.mockResolvedValue(true)
    analyze.mockResolvedValue({
      kind: 'ok',
      output: {
        checklist: CHECKLIST_ITEMS.map((item) => ({ item, quote: QUOTE })),
        captures: []
      }
    })
    const first: TranscriptLine = { speaker: 'them', text: QUOTE, t: Date.now() - 5 * SECOND }
    const m = await start({ lines: [first] })
    await run(11 * SECOND)
    expect(analyze).toHaveBeenCalledTimes(1)
    expect(CHECKLIST_ITEMS.every((item) => latest.state.checklist[item] === 'done')).toBe(true)
    m.update({
      lines: [first, { speaker: 'them', text: 'and one more risk about the rollout plan', t: Date.now() }]
    })
    await run(11 * SECOND)
    expect(analyze).toHaveBeenCalledTimes(2)
    expect(analyze.mock.calls[1][0].open).toEqual([])
  })

  it('holds cues while the quiet policy is still pending, then speaks once it allows them', async () => {
    let release: (policy: { coachCue: string }) => void = () => undefined
    vi.stubGlobal('window', {
      toto: {
        getQuietPolicy: vi.fn(() => new Promise((resolve) => (release = resolve))),
        quietOutputOffer: vi.fn(async () => ({})),
        liveCoach: { analyze, consentGet, consentSet, modelReady, briefInProgressDetail }
      }
    })
    await start()
    await run(2 * SECOND)
    expect(latest.state.status).toBe('paused-quiet')
    release({ coachCue: 'allow' })
    await mounted?.settle()
    await run(SECOND)
    expect(latest.state.status).toBe('on')
  })

  it('holds cues when the quiet policy rejects, including after it had allowed them', async () => {
    let calls = 0
    vi.stubGlobal('window', {
      toto: {
        getQuietPolicy: vi.fn(async () => {
          calls += 1
          if (calls > 1) throw new Error('nope')
          return { coachCue: 'allow' }
        }),
        quietOutputOffer: vi.fn(async () => ({})),
        liveCoach: { analyze, consentGet, consentSet, modelReady, briefInProgressDetail }
      }
    })
    await start()
    await run(2 * SECOND)
    expect(latest.state.status).toBe('paused-quiet')
    expect(calls).toBeGreaterThan(1)
  })

  it('looks up consent again when the recording start arrives after Listen', async () => {
    consentGet.mockResolvedValue('unset')
    const m = await start({ meetingStartMs: 0 })
    await m.settle()
    const real = Date.parse('2026-11-18T14:00:07Z')
    m.update({ meetingStartMs: real })
    await m.settle()
    expect(consentGet.mock.calls.length).toBeGreaterThan(1)
    expect(consentGet).toHaveBeenLastCalledWith(meetingKeyOf(real))
  })

  it('sends one consent answer for a double click, and allows another after a rejection', async () => {
    consentSet.mockRejectedValueOnce(new Error('nope')).mockResolvedValue('accepted')
    await start()
    latest.answerConsent(true)
    latest.answerConsent(true)
    await mounted?.settle()
    expect(consentSet).toHaveBeenCalledTimes(1)
    latest.answerConsent(false)
    await mounted?.settle()
    expect(consentSet).toHaveBeenCalledTimes(2)
  })

  it('shows a failed action, blocks a second click while it is asking, and clears a success', async () => {
    sourcesList.mockResolvedValue([
      {
        id: 'bidstack',
        label: 'ClickUp',
        role: 'action',
        slot: false,
        connected: true,
        allowed: true,
        note: 'ready',
        pushTool: 'clickup_create_task'
      }
    ])
    let finish: (value: { ok: boolean }) => void = () => undefined
    mcpPush.mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    const line: TranscriptLine = { speaker: 'you', text: 'I will send the deck to the team', t: Date.now() - SECOND }
    await start({ lines: [line] })
    await run(3 * SECOND)
    if (latest.state.arbiter.visible) latest.done()
    await mounted?.settle()
    await run(12 * SECOND)
    expect(latest.state.arbiter.visible?.action).toBeDefined()
    latest.confirmAction?.()
    latest.confirmAction?.()
    await mounted?.settle()
    expect(latest.actionNotice).toBe('asking')
    expect(mcpPush).toHaveBeenCalledTimes(1)
    finish({ ok: false })
    await mounted?.settle()
    expect(latest.actionNotice).toBe('failed')
    await run(4 * SECOND)
    expect(latest.actionNotice).toBeNull()
    mcpPush.mockResolvedValue({ ok: true })
    latest.confirmAction?.()
    await mounted?.settle()
    expect(latest.actionNotice).toBeNull()
    expect(latest.state.arbiter.feedback.done).toBeGreaterThan(0)
  })

  it('drops an action notice when the cue changes, and ignores the old confirm', async () => {
    sourcesList.mockResolvedValue([
      {
        id: 'bidstack',
        label: 'ClickUp',
        role: 'action',
        slot: false,
        connected: true,
        allowed: true,
        note: 'ready',
        pushTool: 'clickup_create_task'
      }
    ])
    let finish: (value: { ok: boolean }) => void = () => undefined
    mcpPush.mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    const line: TranscriptLine = { speaker: 'you', text: 'I will send the deck to the team', t: Date.now() - SECOND }
    await start({ lines: [line] })
    await run(3 * SECOND)
    if (latest.state.arbiter.visible) latest.done()
    await mounted?.settle()
    await run(12 * SECOND)
    expect(latest.state.arbiter.visible?.action).toBeDefined()
    latest.confirmAction?.()
    await mounted?.settle()
    expect(latest.actionNotice).toBe('asking')
    latest.done()
    await mounted?.settle()
    expect(latest.actionNotice).toBeNull()
    finish({ ok: false })
    await mounted?.settle()
    expect(latest.actionNotice).toBeNull()
    expect(mcpPush).toHaveBeenCalledTimes(1)
  })

  it('uses the calendar end from briefInProgressDetail for the five-minute wrap-up', async () => {
    const startMs = Date.now() - 26 * 60 * SECOND
    const plannedEndMs = startMs + 30 * 60 * SECOND
    briefInProgressDetail.mockResolvedValue({ inProgress: true, plannedEndMs })
    await start({
      meetingStartMs: startMs,
      lines: [{ speaker: 'them', text: 'hello there from the call', t: Date.now() - SECOND }]
    })
    await run(2 * SECOND)
    expect(briefInProgressDetail).toHaveBeenCalled()
    expect(latest.state.arbiter.visible?.type).toBe('close')
    expect(latest.state.arbiter.visible?.say).toBe('Before we wrap up, who does what, and by when?')
  })

  it('does not time the wrap-up from another meeting when this Listen is not that meeting', async () => {
    const startMs = Date.now() - 26 * 60 * SECOND
    const plannedEndMs = startMs + 30 * 60 * SECOND
    briefInProgressDetail.mockResolvedValue({ inProgress: false, plannedEndMs })
    await start({
      meetingStartMs: startMs,
      lines: [{ speaker: 'them', text: 'hello there from the call', t: Date.now() - SECOND }]
    })
    await run(2 * SECOND)
    expect(briefInProgressDetail).toHaveBeenCalledWith(meetingKeyOf(startMs))
    expect(latest.state.arbiter.visible?.why).not.toBe('Five minutes left, no next step yet.')
  })

  it('does not time the wrap-up when the recording started at or after the calendar end', async () => {
    const plannedEndMs = Date.now() + 4 * 60 * SECOND
    const startMs = plannedEndMs + 60 * SECOND
    briefInProgressDetail.mockResolvedValue({ inProgress: true, plannedEndMs })
    await start({
      meetingStartMs: startMs,
      lines: [{ speaker: 'them', text: 'hello there from the call', t: Date.now() - SECOND }]
    })
    await run(2 * SECOND)
    expect(latest.state.arbiter.visible?.why).not.toBe('Five minutes left, no next step yet.')
  })

  it('holds a visible cue while setHold is on, then drops the hold when the call ends', async () => {
    const you = (text: string, ago: number): TranscriptLine => ({ speaker: 'you', text, t: Date.now() - ago })
    const m = await start()
    m.update({
      lines: [
        you('So here is the first part', 100 * SECOND),
        you('and then the second part', 70 * SECOND),
        you('and then the third part', 40 * SECOND),
        you('and finally the fourth part', 2 * SECOND)
      ]
    })
    await run(2 * SECOND)
    expect(latest.state.arbiter.visible).not.toBeNull()
    expect(typeof latest.setHold).toBe('function')
    const shownAt = latest.state.arbiter.shownAtMs
    latest.setHold?.(true)
    await m.settle()
    expect(latest.state.arbiter.pausedAtMs).not.toBeNull()
    await run(20 * SECOND)
    expect(latest.state.arbiter.visible).not.toBeNull()
    latest.setHold?.(false)
    await m.settle()
    expect(latest.state.arbiter.pausedAtMs).toBeNull()
    expect(latest.state.arbiter.shownAtMs).toBeGreaterThan(shownAt)
    m.update({ listening: false })
    await m.settle()
    expect(latest.state.arbiter.pausedAtMs).toBeNull()
  })
})

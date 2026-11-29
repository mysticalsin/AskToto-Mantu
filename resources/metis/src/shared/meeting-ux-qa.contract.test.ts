/**
 * QA rows QA-036, QA-065 and QA-091 (MF-106, MF-112, MF-113) match the product.
 * The live transcript stays behind its button. The 6px coach pill is the right-edge
 * window, not a control on the meeting bar. A short listen has no cue, so Used it
 * and Skip stay hidden. No provider is not required for a later local cue.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readModuleSource } from '../test-helpers/module-source'
import { coachEdgeRect, coachEdgeWantsOpen, type CoachEdgeView } from './coach-edge'
import { coachStep, initialCoachState, type CoachInput } from './live-coach/engine'
import { LIVE_COACH_COPY } from './live-coach/copy'
import { INTENSITY } from './live-coach/types'
import type { TranscriptLine } from './transcript-line'
import { DEFAULT_SETTINGS } from './ipc'
import { RIGHT_EDGE_HANDLE } from './right-edge-geometry'

const T0 = 1_700_000_000_000
const WORK = { x: 0, y: 25, width: 1440, height: 800 }
const hello = (t: number): TranscriptLine => ({ speaker: 'them', text: 'hello there', t })

function input(over: Partial<CoachInput> = {}): CoachInput {
  return {
    lines: [hello(T0 + 500)],
    nowMs: T0 + 1_000,
    meetingStartMs: T0,
    plannedEndMs: null,
    intensity: 'standard',
    enabled: true,
    quiet: false,
    userPaused: false,
    health: 'ok',
    farSideHeard: true,
    ...over
  }
}

function view(state: CoachEdgeView['state'], over: Partial<CoachEdgeView> = {}): CoachEdgeView {
  return {
    enabled: true,
    contentProtection: true,
    listening: true,
    stopping: false,
    state,
    userPaused: false,
    consentNeeded: false,
    aiReady: null,
    harness: false,
    brief: { shown: false, loading: false, result: null },
    context: null,
    ...over
  }
}

describe('MF-106 live transcript stays closed until the Transcript control', () => {
  it('defaults the live pane and the review transcript to off', () => {
    expect(DEFAULT_SETTINGS.showLiveTranscript).toBe(false)
    expect(DEFAULT_SETTINGS.showFullTranscriptInReview).toBe(false)
    expect(DEFAULT_SETTINGS.meetingAutoRecord).toBe(false)
    expect(DEFAULT_SETTINGS.teamsChatNotice).toBe(true)
    const app = readModuleSource(__dirname, '../renderer/src/App').text
    expect(app).toContain('setTranscriptShown(settings?.showLiveTranscript ?? false)')
    const copilot = readModuleSource(__dirname, '../renderer/src/components/Copilot').text
    expect(copilot).toContain('const showTx = showTranscript')
    expect(copilot).toContain('{showTx && (')
    const settings = readModuleSource(__dirname, '../renderer/src/features/settings/AudioTab').text
    expect(settings).toContain('off shows replies only')
    expect(settings).toContain('the transcript stays one click away')
    const bar = readModuleSource(__dirname, '../renderer/src/components/Bar').text
    expect(bar).toContain('aria-label="Stop meeting"')
    expect(bar).not.toContain('End meeting & get summary')
  })
})

describe('MF-112 the 6px pill is the coach edge, not the meeting bar', () => {
  it('rests a 6px pill in the 24px handle on the display edge', () => {
    const shut = coachEdgeRect(WORK, false)
    expect(shut.width).toBe(RIGHT_EDGE_HANDLE.width)
    expect(shut.height).toBe(RIGHT_EDGE_HANDLE.height)
    expect(RIGHT_EDGE_HANDLE.width).toBe(24)
    expect(shut.x + shut.width).toBe(WORK.x + WORK.width)
    const css = readFileSync(join(__dirname, '../renderer/src/styles/coach-edge.css'), 'utf8')
    expect(css).toMatch(/\.coach-edge__pill\s*\{[^}]*width:\s*6px/)
    const bar = readModuleSource(__dirname, '../renderer/src/components/Bar').text
    expect(bar).not.toContain('coach-edge__pill')
    expect(bar).not.toContain(LIVE_COACH_COPY.buttons.done)
    expect(bar).not.toContain(LIVE_COACH_COPY.buttons.notUseful)
    const edge = readModuleSource(__dirname, '../main/ipc/coach-edge-ipc').text
    expect(edge).toContain("const coachCpOn = (): boolean => !devEnv('ASKTOTO_DISABLE_CP')")
    expect(edge).toContain('contentProtection: coachCpOn()')
  })
})

describe('MF-113 a short listen shows no Used it or Skip', () => {
  it('has no cue at one second, and a later local cue needs no model', () => {
    const early = coachStep(initialCoachState(), input())
    expect(early.arbiter.visible).toBeNull()
    expect(early.modelAvailable).toBe(false)
    expect(early.modelAttempted).toBe(false)
    expect(coachEdgeWantsOpen(view(early), false)).toBe(false)
    expect(INTENSITY.standard.maxSilenceMs).toBe(30_000)
    expect(INTENSITY.standard.monologueMs).toBe(90_000)
    const due = coachStep(initialCoachState(), input({ nowMs: T0 + INTENSITY.standard.maxSilenceMs }))
    expect(due.arbiter.visible?.type).toBe('next')
    expect(due.modelAvailable).toBe(false)
    expect(coachEdgeWantsOpen(view(due), false)).toBe(true)
    expect(LIVE_COACH_COPY.buttons.done).toBe('Used it')
    expect(LIVE_COACH_COPY.buttons.notUseful).toBe('Skip')
    const you = (t: number): TranscriptLine => ({ speaker: 'you', text: 'one two three four five six', t })
    const pace = coachStep(
      initialCoachState(),
      input({
        lines: [you(T0), you(T0 + 30_000), you(T0 + 60_000), you(T0 + 95_000)],
        nowMs: T0 + 100_000
      })
    )
    expect(pace.arbiter.visible?.type).toBe('pace')
    expect(pace.modelAvailable).toBe(false)
  })
})

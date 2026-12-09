import { citationOf, type IntelBrief } from './company-intel'
import { detectLiveReflex, type LiveReflex } from './reflex'
import type { CoachCue } from './types'

export type SimulatorBeatId = 'reflex' | 'objection-cue' | 'intel-cue'

export interface SimulatorBeatMeta {
  readonly id: SimulatorBeatId
  readonly atMs: number
  readonly label: string
}

export const SIMULATOR_DURATION_MS = 10_000

export const SIMULATOR_BEATS: readonly SimulatorBeatMeta[] = [
  { id: 'reflex', atMs: 0, label: 'Instant reflex' },
  { id: 'objection-cue', atMs: 1_600, label: 'Counter objection' },
  { id: 'intel-cue', atMs: 5_500, label: 'Verified media intel' }
] as const

export const SIMULATOR_BUYER_LINE =
  'Your proposal is 25% above our Q3 budget, and we are already comparing another vendor.'

export interface SimulatorStep {
  readonly id: SimulatorBeatId
  readonly atMs: number
  readonly speaker: 'them'
  readonly transcriptLine: string
  readonly reflex: LiveReflex | null
  readonly cue: CoachCue | null
}

export type SimulatorPhase = 'idle' | 'running' | 'done'

export interface SimulatorState {
  readonly phase: SimulatorPhase
  readonly beatIndex: number
  readonly steps: readonly SimulatorStep[]
  readonly usedCount: number
  readonly skippedCount: number
}

export type SimulatorEvent =
  | { readonly type: 'start'; readonly intelBrief?: IntelBrief | null }
  | { readonly type: 'advance' }
  | { readonly type: 'done-cue' }
  | { readonly type: 'skip-cue' }
  | { readonly type: 'reset'; readonly intelBrief?: IntelBrief | null }

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

function buildIntelPreviewCue(intelBrief?: IntelBrief | null): CoachCue {
  const bullet = intelBrief?.bullets?.[0]
  if (bullet) {
    const citation = citationOf(bullet).slice(0, 56)
    const say = oneLine(bullet.text).slice(0, 110)
    const tip = oneLine(bullet.tip)
    const why = tip ? `${citation}: ${tip}` : `${citation}: Verified coverage for ${oneLine(intelBrief.company)}.`
    return {
      id: 'intel:preview',
      type: 'context',
      key: 'intel:preview',
      chip: 'Media Intel',
      say,
      why: why.slice(0, 140),
      citation,
      createdAtMs: SIMULATOR_BEATS[2].atMs,
      evidenceT: null,
      priority: 12
    }
  }

  return {
    id: 'intel:preview',
    type: 'context',
    key: 'intel:preview',
    chip: 'Media Intel',
    say: 'Tie rollout scope to their Q4 European expansion announced this week.',
    why: 'Reuters, 8 Dec: Expansion budget is approved while legacy IT spend stays capped.',
    citation: 'Reuters, 8 Dec',
    createdAtMs: SIMULATOR_BEATS[2].atMs,
    evidenceT: null,
    priority: 12
  }
}

/** Builds the deterministic 3-beat interactive Live Coach preview sequence. */
export function createSimulatorSteps(intelBrief?: IntelBrief | null): readonly SimulatorStep[] {
  const reflex = detectLiveReflex([{ speaker: 'them', text: SIMULATOR_BUYER_LINE, t: 0 }], 0, 0)

  const objectionCue: CoachCue = {
    id: 'sim:objection:pricing',
    type: 'objection',
    key: 'sim:objection:pricing',
    chip: 'Counter',
    say: 'Before we adjust price, which Q3 deliverable costs the most if it slips?',
    why: 'Anchors value to Q3 impact before discounting against a competing vendor.',
    citation: 'Live Coach',
    createdAtMs: SIMULATOR_BEATS[1].atMs,
    evidenceT: 0,
    priority: 52
  }

  const intelCue = buildIntelPreviewCue(intelBrief)

  return [
    {
      id: 'reflex',
      atMs: SIMULATOR_BEATS[0].atMs,
      speaker: 'them',
      transcriptLine: SIMULATOR_BUYER_LINE,
      reflex,
      cue: null
    },
    {
      id: 'objection-cue',
      atMs: SIMULATOR_BEATS[1].atMs,
      speaker: 'them',
      transcriptLine: SIMULATOR_BUYER_LINE,
      reflex: null,
      cue: objectionCue
    },
    {
      id: 'intel-cue',
      atMs: SIMULATOR_BEATS[2].atMs,
      speaker: 'them',
      transcriptLine: SIMULATOR_BUYER_LINE,
      reflex: null,
      cue: intelCue
    }
  ]
}

export function initialSimulatorState(intelBrief?: IntelBrief | null): SimulatorState {
  return {
    phase: 'idle',
    beatIndex: 0,
    steps: createSimulatorSteps(intelBrief),
    usedCount: 0,
    skippedCount: 0
  }
}

export function currentSimulatorStep(state: SimulatorState): SimulatorStep | null {
  if (state.phase !== 'running') return null
  return state.steps[state.beatIndex] ?? null
}

/** Milliseconds until the next automatic beat transition, or null when not running. */
export function nextBeatDelayMs(state: SimulatorState): number | null {
  if (state.phase !== 'running') return null
  const current = state.steps[state.beatIndex]
  if (!current) return null
  const next = state.steps[state.beatIndex + 1]
  if (next) return Math.max(0, next.atMs - current.atMs)
  return Math.max(0, SIMULATOR_DURATION_MS - current.atMs)
}

function advanceRunning(state: SimulatorState, usedDelta: number, skippedDelta: number): SimulatorState {
  const nextIndex = state.beatIndex + 1
  if (nextIndex < state.steps.length) {
    return {
      ...state,
      beatIndex: nextIndex,
      usedCount: state.usedCount + usedDelta,
      skippedCount: state.skippedCount + skippedDelta
    }
  }
  return {
    ...state,
    phase: 'done',
    usedCount: state.usedCount + usedDelta,
    skippedCount: state.skippedCount + skippedDelta
  }
}

/** Pure finite state machine reducer for the 10-second Live Coach interactive preview. */
export function reduceSimulator(state: SimulatorState, event: SimulatorEvent): SimulatorState {
  switch (event.type) {
    case 'start': {
      const steps = event.intelBrief !== undefined ? createSimulatorSteps(event.intelBrief) : state.steps
      return {
        phase: 'running',
        beatIndex: 0,
        steps: steps.length > 0 ? steps : createSimulatorSteps(null),
        usedCount: 0,
        skippedCount: 0
      }
    }
    case 'advance':
      if (state.phase !== 'running') return state
      return advanceRunning(state, 0, 0)
    case 'done-cue': {
      if (state.phase !== 'running') return state
      const step = state.steps[state.beatIndex]
      if (!step?.cue) return state
      return advanceRunning(state, 1, 0)
    }
    case 'skip-cue': {
      if (state.phase !== 'running') return state
      const step = state.steps[state.beatIndex]
      if (!step?.cue) return state
      return advanceRunning(state, 0, 1)
    }
    case 'reset': {
      const steps = event.intelBrief !== undefined ? createSimulatorSteps(event.intelBrief) : state.steps
      return {
        phase: 'idle',
        beatIndex: 0,
        steps: steps.length > 0 ? steps : createSimulatorSteps(null),
        usedCount: 0,
        skippedCount: 0
      }
    }
  }
}

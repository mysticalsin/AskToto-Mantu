import type { TranscriptLine } from '../transcript-line'
import { detectNoDecisionEnding } from '../wrapup'
import type { VerifiedAnalysis } from './analysis'
import { type ArbiterState, arbiterStep, initialArbiter } from './arbiter'
import type { CoachBrief } from './brief'
import { clarityTrigger } from './clarity'
import { LOCAL_ITEMS, findDatePhrase, localChecklist } from './checklist'
import { detectCommitment } from './commitments'
import { coachText, cueLine } from './copy'
import { saysWhen } from './grounded'
import { type CoachLang, meetingLang } from './language'
import { paceSignals, speechLines } from './pace'
import {
  CHECKLIST_ITEMS,
  type CaptureItem,
  type ChecklistItem,
  type ChecklistState,
  type CoachCue,
  type CoachIntensity,
  type CoachStatus,
  type CueLine,
  type CueType,
  INTENSITY,
  type TranscriptHealth
} from './types'

/** Higher is shown first. Grounded answers outrank the fixed checklist cues. */
export const CUE_PRIORITY: Record<CueType, number> = {
  answer: 55,
  objection: 52,
  close: 50,
  recap: 50,
  risk: 46,
  pace: 40,
  commitment: 35,
  clarity: 30,
  'next-move': 25,
  action: 22,
  reference: 15,
  context: 12,
  discovery: 10,
  next: 1
}
const PRIORITY = CUE_PRIORITY
const DEFAULT_PLANNED_MS = 30 * 60_000
const SHARE_MIN_AGE_MS = 300_000
const CLOSE_WINDOW_MS = 300_000

export interface CoachState {
  status: CoachStatus
  arbiter: ArbiterState
  checklist: Record<ChecklistItem, ChecklistState>
  captures: CaptureItem[]
  youShare: number | null
  monologueMs: number
  /** Lines before this index are final and already read. */
  processedCount: number
  modelAvailable: boolean
  /** A model check was tried, so "available" is known rather than just not yet asked. */
  modelAttempted: boolean
  /** The pre-call brief held for this call, set by the hook only after a recorded yes. It feeds the context line and question. */
  brief: CoachBrief | null
  /** The other side of the call is being captured. False means a mic-only call: no talk share and no pace cue. */
  farSideHeard: boolean
  /** The language being spoken, for every string on the card. */
  lang?: CoachLang
  /** False outside sales and cold calls: no checklist question is offered there. */
  scripted?: boolean
}

export interface CoachInput {
  lines: readonly TranscriptLine[]
  nowMs: number
  meetingStartMs: number
  /** Calendar end of the meeting, when known. */
  plannedEndMs: number | null
  intensity: CoachIntensity
  /** The meeting type the person picked. */
  mode?: string
  enabled: boolean
  quiet: boolean
  userPaused: boolean
  health: TranscriptHealth
  /** The other side of the call is being captured. When it is not, the talk share and the monologue say nothing true. */
  farSideHeard: boolean
  /** Cues from the connections the person allowed (a reference, a context line, a suggested action). Made once, held by the caller. */
  sourceCues?: readonly CoachCue[]
}

export function initialCoachState(): CoachState {
  const checklist = {} as Record<ChecklistItem, ChecklistState>
  for (const item of CHECKLIST_ITEMS) checklist[item] = LOCAL_ITEMS.includes(item) ? 'open' : 'unknown'
  return {
    status: 'on',
    arbiter: initialArbiter(),
    checklist,
    captures: [],
    youShare: null,
    monologueMs: 0,
    processedCount: 0,
    modelAvailable: false,
    modelAttempted: false,
    brief: null,
    farSideHeard: true
  }
}

function statusFor(input: CoachInput): CoachStatus {
  if (!input.enabled) return 'off'
  if (input.health === 'unavailable') return 'paused-transcript'
  if (input.userPaused) return 'paused-user'
  return input.quiet ? 'paused-quiet' : 'on'
}

function cue(
  type: CoachCue['type'],
  key: string,
  line: CueLine,
  createdAtMs: number,
  evidenceT: number | null,
  item?: ChecklistItem
): CoachCue {
  return { id: key, type, key, ...line, ...(item ? { item } : {}), createdAtMs, evidenceT, priority: PRIORITY[type] }
}

interface Ingested {
  checklist: Record<ChecklistItem, ChecklistState>
  captures: CaptureItem[]
  added: CaptureItem[]
  processedCount: number
}

/** Reads only the lines not read before. A provisional line stops the cursor so its final version is read later. */
function ingest(state: CoachState, lines: readonly TranscriptLine[]): Ingested {
  const fresh = lines.slice(state.processedCount)
  const checklist = { ...state.checklist }
  for (const item of Object.keys(localChecklist(fresh)) as ChecklistItem[]) checklist[item] = 'done'
  const captures = [...state.captures]
  const added: CaptureItem[] = []
  for (const line of speechLines(fresh)) {
    const found = detectCommitment(line)
    if (!found || captures.some((c) => c.kind === 'commitment' && c.t === found.t && c.text === found.text)) continue
    const item: CaptureItem = {
      kind: 'commitment',
      text: found.text,
      t: found.t,
      by: found.by,
      source: 'local',
      ...(saysWhen(line.text) ? { due: true } : {})
    }
    captures.push(item)
    added.push(item)
  }
  const provisional = lines.findIndex((l) => l.provisional)
  return { checklist, captures, added, processedCount: provisional === -1 ? lines.length : provisional }
}

function offersFor(
  input: CoachInput,
  speech: readonly TranscriptLine[],
  read: Ingested,
  state: CoachState,
  signals: { monologueMs: number; youShare: number | null }
): CoachCue[] {
  const cfg = INTENSITY[input.intensity]
  const { nowMs, meetingStartMs, plannedEndMs } = input
  const offers: CoachCue[] = []
  const lang = meetingLang(speech.map((l) => l.text))

  const newestT = speech.length > 0 ? speech[speech.length - 1].t : nowMs
  if (signals.monologueMs > cfg.monologueMs) {
    const minutes = Math.max(1, Math.round(signals.monologueMs / 60_000))
    const key = `pace:mono:${newestT - signals.monologueMs}`
    offers.push(cue('pace', key, cueLine('pace', { minutes, lang }), nowMs, null))
  }
  if (signals.youShare !== null && signals.youShare > cfg.shareMax) {
    const key = `pace:share:${Math.floor((nowMs - meetingStartMs) / SHARE_MIN_AGE_MS)}`
    offers.push(cue('pace', key, cueLine('pace', { lang }), nowMs, null))
  }

  const clarity = clarityTrigger(speech)
  if (clarity) {
    const line = cueLine('clarity', { clarity: clarity.kind, lang })
    offers.push(cue('clarity', `clarity:${clarity.t}`, line, clarity.t, clarity.t))
  }

  for (const item of read.added) {
    if (item.due) continue
    const line = cueLine('commitment', { by: item.by ?? 'you', text: item.text, lang })
    offers.push(cue('commitment', `commit:${item.t}`, line, item.t, item.t))
  }

  const planned = plannedEndMs === null ? DEFAULT_PLANNED_MS : plannedEndMs - meetingStartMs
  if (isScripted(input.mode) && planned > 0 && nowMs - meetingStartMs >= cfg.discoveryAt * planned) {
    const seen = state.arbiter.seenKeys
    const item = CHECKLIST_ITEMS.find((i) => read.checklist[i] === 'open' && !seen.includes(`discovery:${i}`))
    if (item)
      offers.push(cue('discovery', `discovery:${item}`, cueLine('discovery', { item, lang }), nowMs, null, item))
  }

  const timed = plannedEndMs !== null && plannedEndMs > nowMs && plannedEndMs - nowMs <= CLOSE_WINDOW_MS
  const untimed = plannedEndMs === null && detectNoDecisionEnding(speech.slice(), meetingStartMs, nowMs).honk
  if (read.checklist.nextStep !== 'done' && (timed || untimed)) {
    offers.push(cue('close', 'close', cueLine('close', { timed, lang }), nowMs, null, 'nextStep'))
  }
  if (timed || untimed) {
    const openPromises = read.captures.filter(
      (c) => c.kind === 'commitment' && !c.due && findDatePhrase(c.text) === null
    )
    const arb = state.arbiter
    const recapAlready =
      arb.lastShownByType.recap !== undefined ||
      arb.visible?.type === 'recap' ||
      arb.queue.some((c) => c.type === 'recap') ||
      arb.seenKeys.some((k) => k.startsWith('recap:') || k.startsWith('insight:recap:'))
    if (openPromises.length > 0 && !recapAlready) {
      const n = openPromises.length
      const table = coachText(lang)
      const say = n === 1 ? table.cue.recapUndatedOne : table.cue.recapUndatedMany.replace('{n}', String(n))
      const line = { chip: table.chips.recap, say: say.slice(0, 90), why: table.cue.recapUndatedWhy }
      offers.push(cue('recap', 'recap:undated', line, nowMs, null))
    }
  }

  offers.push(...(input.sourceCues ?? []))

  // Silence is never filled: with nothing to say there is no card.
  return offers.filter((c) => cfg.shownTypes.includes(c.type))
}

/** Ready-made checklist questions are a sales script: only a sales or cold call meeting gets them. */
const isScripted = (mode: string | undefined): boolean => mode === 'sales' || mode === 'cold-call'

export function coachStep(previous: CoachState, input: CoachInput): CoachState {
  const status = statusFor(input)
  if (status === 'off') {
    return {
      ...previous,
      status,
      arbiter: {
        ...previous.arbiter,
        visible: null,
        queue: [],
        pausedAtMs: null,
        lastShownByType: {},
        recentTokens: []
      }
    }
  }

  const state =
    input.lines.length < previous.processedCount ? { ...initialCoachState(), brief: previous.brief } : previous
  const read = ingest(state, input.lines)
  const speech = speechLines(input.lines)
  const pace = paceSignals(input.lines, input.nowMs)
  // With no far side heard, "you" is the only voice there is: neither a share nor a monologue means anything.
  const monologueMs = input.farSideHeard ? pace.monologueMs : 0
  const youShare = input.farSideHeard && input.nowMs - input.meetingStartMs >= SHARE_MIN_AGE_MS ? pace.youShare5m : null
  const offers = offersFor(input, speech, read, state, { monologueMs, youShare })
  const arbiter = arbiterStep(
    state.arbiter,
    { type: 'offer', cues: offers, nowMs: input.nowMs, quiet: input.quiet || status !== 'on' },
    INTENSITY[input.intensity]
  )
  return {
    status,
    arbiter,
    checklist: read.checklist,
    captures: read.captures,
    youShare,
    monologueMs,
    processedCount: read.processedCount,
    modelAvailable: state.modelAvailable,
    modelAttempted: state.modelAttempted,
    brief: state.brief,
    farSideHeard: input.farSideHeard,
    lang: meetingLang(speech.map((l) => l.text)),
    scripted: isScripted(input.mode)
  }
}

export function coachFeedback(
  state: CoachState,
  verdict: 'done' | 'not-useful',
  nowMs: number,
  intensity: CoachIntensity
): CoachState {
  return { ...state, arbiter: arbiterStep(state.arbiter, { type: 'feedback', verdict, nowMs }, INTENSITY[intensity]) }
}

/** Pause or resume the visible cue. Off, and every other non-live status, never starts a hold. */
export function coachHold(state: CoachState, held: boolean, nowMs: number, intensity: CoachIntensity): CoachState {
  if (state.status !== 'on') {
    if (state.arbiter.pausedAtMs === null) return state
    return { ...state, arbiter: { ...state.arbiter, pausedAtMs: null } }
  }
  return { ...state, arbiter: arbiterStep(state.arbiter, { type: 'hold', held, nowMs }, INTENSITY[intensity]) }
}

/** The items only a model can read. Until one answers they stay `unknown`, never cued. */
const MODEL_ONLY = CHECKLIST_ITEMS.filter((item) => !LOCAL_ITEMS.includes(item))

const sameWords = (text: string): string =>
  text
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[\s.!?,;:]+$/, '')
    .trim()

/** The same thing said twice: same kind and words, or a commitment already captured from the same line. */
function isDuplicate(held: CaptureItem, found: CaptureItem): boolean {
  if (held.kind !== found.kind) return false
  return sameWords(held.text) === sameWords(found.text) || (found.kind === 'commitment' && held.t === found.t)
}

/** Folds a locally verified model result into the state: ticks, captures, and the model items open for cues. */
export function applyAnalysis(
  state: CoachState,
  analysis: VerifiedAnalysis,
  nowMs: number,
  offer?: { intensity: CoachIntensity; quiet: boolean; insights?: readonly CoachCue[] }
): CoachState {
  const checklist = { ...state.checklist }
  if (state.scripted !== false) {
    for (const item of MODEL_ONLY) if (checklist[item] === 'unknown') checklist[item] = 'open'
  }
  for (const tick of analysis.checklist) checklist[tick.item] = 'done'
  const captures = [...state.captures]
  const added: CaptureItem[] = []
  for (const found of analysis.captures) {
    if (captures.some((held) => isDuplicate(held, found))) continue
    captures.push(found)
    added.push(found)
  }
  const next: CoachState = { ...state, checklist, captures, modelAvailable: true, modelAttempted: true }
  if (!offer) return next
  const cfg = INTENSITY[offer.intensity]
  const cues = [
    ...added.flatMap((found) => {
      if (found.kind !== 'commitment' || found.by === null || found.due || !cfg.shownTypes.includes('commitment'))
        return []
      const line = cueLine('commitment', { by: found.by, text: found.text, lang: state.lang })
      return [cue('commitment', `commit:${found.t}`, line, nowMs, found.t)]
    }),
    ...(offer.insights ?? [])
  ]
  if (cues.length === 0) return next
  return { ...next, arbiter: arbiterStep(next.arbiter, { type: 'offer', cues, nowMs, quiet: offer.quiet }, cfg) }
}

/** The model cannot be reached: the items only it could read go back to a dash. What it already ticked stays. */
export function markModelUnavailable(state: CoachState): CoachState {
  const checklist = { ...state.checklist }
  for (const item of MODEL_ONLY) if (checklist[item] !== 'done') checklist[item] = 'unknown'
  return { ...state, checklist, modelAvailable: false, modelAttempted: true }
}

import { isAnonymousSpeakerName } from '../speaker-screen-names'
import { talkStats } from '../talkstats'
import type { TranscriptLine } from '../transcript-line'
import { localChecklist } from './checklist'
import { whenPhrase } from './when'
import { detectCommitment } from './commitments'
import { LIVE_COACH_COPY } from './copy'
import type { CoachState } from './engine'
import { speechLines } from './pace'
import { CHECKLIST_ITEMS, SCORE_DIMENSIONS, type CaptureItem, type ScoreDimension, type ScoreLevel } from './types'

// Defined beside the other shared types so the copy table can name them without importing this module.
export { SCORE_DIMENSIONS, type ScoreDimension, type ScoreLevel }

export interface ScoreRow {
  id: ScoreDimension
  level: ScoreLevel
  note: string
  evidence: { quote: string; t: number } | null
}

export interface Scorecard {
  rows: ScoreRow[]
  tip: { dimension: ScoreDimension; text: string; evidence: { quote: string; t: number } } | null
  commitments: CaptureItem[]
}

type Evidence = { quote: string; t: number }
type CoachSnapshot = Pick<CoachState, 'checklist' | 'captures'>

const FRAMING_WINDOW_MS = 120_000
/** The first row here with level `work` and a line to point at becomes the one tip. */
const TIP_ORDER: readonly ScoreDimension[] = [
  'nextSteps',
  'listening',
  'impact',
  'discovery',
  'framing',
  'stakeholders'
]

const FRAMING_KINDS: readonly RegExp[] = [
  /\b(?:goal|purpose|objective|objectif)\b|\bbut de (?:cet|cette|la|ce)\b/i,
  /\b(?:agenda|ordre du jour|walk through|go through|run through)\b/i,
  /\b(?:\d+|fifteen|twenty|thirty|forty|forty-five|sixty|quinze|vingt|trente|quarante) ?(?:minutes?|mins?)\b|\b(?:half an hour|an hour|demi-heure)\b/i
]

const evidenceOf = (line: TranscriptLine): Evidence => ({ quote: line.text, t: line.t })
const earliest = (lines: readonly TranscriptLine[]): TranscriptLine | null =>
  lines.reduce<TranscriptLine | null>((best, l) => (best === null || l.t < best.t ? l : best), null)

function row(id: ScoreDimension, level: ScoreLevel, evidence: Evidence | null): ScoreRow {
  // A row with nothing to point at is never scored.
  const shown = evidence === null ? 'none' : level
  return { id, level: shown, note: LIVE_COACH_COPY.scorecard.notes[id][shown], evidence }
}

/** The first line of your longest unbroken stretch of talk. A stretch ends where the other side starts. */
function longestYouRun(speech: readonly TranscriptLine[]): TranscriptLine | null {
  let best: TranscriptLine | null = null
  let bestSpan = -1
  let start: TranscriptLine | null = null
  for (let i = 0; i < speech.length; i++) {
    const l = speech[i]
    if (l.speaker !== 'you') {
      start = null
      continue
    }
    start ??= l
    const next = speech[i + 1]
    const span = (next ? next.t : l.t) - start.t
    if (span > bestSpan) {
      best = start
      bestSpan = span
    }
  }
  return best
}

/** The lines that exist, in the order asked. `find` leaves a hole where nothing matched. */
const present = (lines: ReadonlyArray<TranscriptLine | undefined>): TranscriptLine[] =>
  lines.flatMap((l) => (l ? [l] : []))

function framingRow(speech: readonly TranscriptLine[], startMs: number): ScoreRow {
  const early = speech.filter((l) => l.speaker === 'you' && l.t - startMs <= FRAMING_WINDOW_MS)
  const hits = present(FRAMING_KINDS.map((re) => early.find((l) => re.test(l.text))))
  const first = earliest(hits)
  return row('framing', hits.length >= 2 ? 'strong' : 'ok', first && evidenceOf(first))
}

function impactRow(speech: readonly TranscriptLine[]): ScoreRow {
  const lines = speech.filter((l) => localChecklist([l]).impact !== undefined)
  return row('impact', lines.length >= 2 ? 'strong' : 'ok', lines[0] ? evidenceOf(lines[0]) : null)
}

function listeningRow(speech: TranscriptLine[]): ScoreRow {
  const stats = talkStats(speech)
  const run = longestYouRun(speech)
  // With no word from the far side, a talk share is not a listening score: it only says nobody else was heard.
  if (stats.youShare === null || stats.youWords === 0 || stats.themWords === 0 || run === null)
    return row('listening', 'none', null)
  const { youShare, longestMonologueSec } = stats
  const level =
    youShare > 0.6 || longestMonologueSec > 120 ? 'work' : youShare <= 0.5 && longestMonologueSec < 90 ? 'strong' : 'ok'
  return row('listening', level, evidenceOf(run))
}

function nextStepsRow(speech: readonly TranscriptLine[]): ScoreRow {
  const promised = speech.filter((l) => detectCommitment(l) !== null)
  const dated = promised.find((l) => whenPhrase(l.text) !== null)
  const line = dated ?? promised[0]
  return row('nextSteps', dated ? 'strong' : 'ok', line ? evidenceOf(line) : null)
}

/** Lines the checklist ticked: the local items from the words, the model items from the lines their captures point at. */
function tickLines(speech: readonly TranscriptLine[], coach: CoachSnapshot | undefined): TranscriptLine[] {
  const local = speech.filter((l) => Object.keys(localChecklist([l])).length > 0)
  if (!coach) return local
  const captured = coach.captures.filter((c) => c.kind !== 'commitment').map((c) => speech.find((l) => l.t === c.t))
  return [...local, ...present(captured)]
}

function discoveryRow(speech: readonly TranscriptLine[], coach: CoachSnapshot | undefined): ScoreRow {
  const first = earliest(tickLines(speech, coach))
  const evidence = first && evidenceOf(first)
  // Without the coach only three of the seven topics can be seen, so a short list is never called weak.
  // The same when no model read the call (a one-to-one, no AI): an unread topic is not a missing one.
  if (!coach || CHECKLIST_ITEMS.some((item) => coach.checklist[item] === 'unknown'))
    return row('discovery', 'ok', evidence)
  const done = CHECKLIST_ITEMS.filter((item) => coach.checklist[item] === 'done').length
  return row('discovery', done >= 5 ? 'strong' : done >= 3 ? 'ok' : 'work', evidence)
}

function stakeholdersRow(speech: readonly TranscriptLine[], coach: CoachSnapshot | undefined): ScoreRow {
  const people = coach ? coach.captures.filter((c) => c.kind === 'person') : []
  const first = earliest(present(people.map((c) => speech.find((l) => l.t === c.t))))
  return row('stakeholders', people.length >= 2 ? 'strong' : 'ok', first && evidenceOf(first))
}

function uniqueRemoteSpeakerName(speech: readonly TranscriptLine[]): string | undefined {
  const names = new Set<string>()
  for (const line of speech) {
    if (line.speaker !== 'them') continue
    const candidate = line.name?.trim()
    if (candidate && !isAnonymousSpeakerName(candidate)) names.add(candidate)
  }
  return names.size === 1 ? [...names][0] : undefined
}

function resolveCommitmentOwner(
  speech: readonly TranscriptLine[],
  by: CaptureItem['by'],
  t: number,
  explicit?: string
): string | undefined {
  if (explicit && !isAnonymousSpeakerName(explicit)) return explicit.trim()
  if (by !== 'them') return undefined
  const atTime = speech.find((l) => l.t === t && l.speaker === 'them')?.name?.trim()
  if (atTime && !isAnonymousSpeakerName(atTime)) return atTime
  return uniqueRemoteSpeakerName(speech)
}

function commitmentsOf(speech: readonly TranscriptLine[], coach: CoachSnapshot | undefined): CaptureItem[] {
  if (coach) {
    return coach.captures
      .filter((c) => c.kind === 'commitment')
      .map((c) => {
        const ownerName = resolveCommitmentOwner(speech, c.by, c.t, c.ownerName)
        return ownerName ? { ...c, ownerName } : c
      })
  }
  return speech.flatMap((l): CaptureItem[] => {
    const found = detectCommitment(l)
    if (!found) return []
    const ownerName = resolveCommitmentOwner(speech, found.by, found.t, found.ownerName)
    return [
      {
        kind: 'commitment',
        text: found.text,
        t: found.t,
        by: found.by,
        source: 'local',
        ...(ownerName ? { ownerName } : {})
      }
    ]
  })
}

/**
 * The call scorecard, computed only from the transcript lines (and the coach's own notes for a call just recorded).
 * Every scored row points at a line that was said; a row with nothing to point at says so. Deterministic.
 */
export function buildScorecard(i: {
  lines: readonly TranscriptLine[]
  meetingStartMs: number
  coach?: CoachSnapshot
}): Scorecard {
  const speech = speechLines(i.lines)
  const startMs = i.meetingStartMs > 0 ? i.meetingStartMs : (speech[0]?.t ?? 0)
  const byId: Record<ScoreDimension, ScoreRow> = {
    framing: framingRow(speech, startMs),
    discovery: discoveryRow(speech, i.coach),
    impact: impactRow(speech),
    listening: listeningRow(speech),
    stakeholders: stakeholdersRow(speech, i.coach),
    nextSteps: nextStepsRow(speech)
  }
  const rows = SCORE_DIMENSIONS.map((id) => byId[id])
  const needsWork = TIP_ORDER.map((id) => byId[id]).find((r) => r.level === 'work' && r.evidence !== null)
  return {
    rows,
    tip:
      needsWork && needsWork.evidence
        ? {
            dimension: needsWork.id,
            text: LIVE_COACH_COPY.scorecard.tips[needsWork.id],
            evidence: needsWork.evidence
          }
        : null,
    commitments: commitmentsOf(speech, i.coach)
  }
}

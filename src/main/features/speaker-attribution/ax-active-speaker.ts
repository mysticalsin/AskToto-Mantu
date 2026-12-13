/**
 * Zero-pixel Accessibility (AX) active-speaker parser and globally optimal speaker identity fusion.
 * Extracts clean speaker display labels from AX descriptors for Zoom, Microsoft Teams, Google Meet,
 * and Slack Huddle without capturing pixels or storing third-party voiceprints (GDPR compliant).
 */
import { canonicalRosterName } from '@shared/speaker-attribution/roster-names'
import { normalizeAttendeeDisplayName } from './active-meeting-state'
import { solveMaxWeightAssignment } from './hungarian-solver'

export type AxMeetingPlatform = 'zoom' | 'teams' | 'meet' | 'slack' | 'unknown'

export interface AxElementDescriptor {
  role?: string
  title?: string
  description?: string
  value?: string
  help?: string
  focused?: boolean
  speaking?: boolean
}

export interface AxSpeakerObservation {
  speakerName: string
  platform: AxMeetingPlatform
  confidence: number
  rawLabel: string
}

export interface DiarizationClusterSegment {
  startMs: number
  endMs: number
}

export interface DiarizationCluster {
  clusterId: string
  segments: readonly DiarizationClusterSegment[]
}

export interface AxActiveSpeakerWindow {
  startMs: number
  endMs: number
  speakerName: string
  platform?: AxMeetingPlatform
  confidence?: number
}

export interface FuseSpeakerIdentityInput {
  clusters: readonly DiarizationCluster[]
  axWindows: readonly AxActiveSpeakerWindow[]
  calendarAttendees: readonly string[]
  operatorName?: string | null
  minScore?: number
}

export interface FusedSpeakerAssignment {
  clusterId: string
  speakerName: string
  score: number
  overlapMs: number
  source: 'ax+calendar' | 'ax-only' | 'calendar-only'
}

export interface FuseSpeakerIdentityResult {
  assignments: Record<string, FusedSpeakerAssignment>
  unassignedClusterIds: string[]
  candidateNames: string[]
}

const DEFAULT_MIN_FUSION_SCORE = 0.15
const CALENDAR_CORROBORATION_BONUS = 0.15
const SINGLE_ATTENDEE_FALLBACK_SCORE = 0.5

const CHROME_LABEL_RE =
  /^(?:zoom(?:\s+meeting)?|microsoft\s+teams|teams|google\s+meet|meet|slack(?:\s+huddle)?|huddle|mute|unmute|leave|end\s+call|participants?|chat|reactions?|share\s+screen|recording|meeting\s+controls?|more\s+actions?|camera|microphone|video|audio|settings|view|gallery|speaker\s+view|active\s+speaker)$/i
const SPEAKING_PREFIX_RE = /^(?:active\s+speaker|currently\s+speaking|now\s+speaking|speaking|talking)\s*:\s*(.+)$/i
const SPEAKING_SUFFIX_RE =
  /^(.+?)\s*(?:[-|,:]\s*)?(?:\(\s*(?:(?:host|co-host|organizer|guest|external|presenter|you|unmuted)\s*,\s*)*(?:speaking|talking|active\s+speaker)\s*\)|(?:is\s+)?(?:currently\s+)?(?:speaking|talking)(?:\s+in\s+(?:the\s+)?huddle)?|\bactive\s+speaker\b)$/i
const TRAILING_STATUS_RE =
  /\s*(?:,\s*(?:unmuted|muted|host|co-host|organizer|presenter|guest|external|speaking|talking|camera\s+(?:on|off)|mic\s+(?:on|off)|video\s+(?:on|off)|in\s+huddle))+\s*$/i
const PAREN_ROLE_RE =
  /\s*\(\s*(?:host|co-host|organizer|guest|external|presenter|you|me|unmuted|muted|speaking|talking)\s*\)\s*$/gi

/** Identifies the call platform from an app bundle ID, process name, or window title. */
export function detectAxMeetingPlatform(appOrWindowTitle: string): AxMeetingPlatform {
  const lower = appOrWindowTitle.toLowerCase()
  if (lower.includes('zoom') || lower.includes('us.zoom.xos')) return 'zoom'
  if (lower.includes('microsoft teams') || lower.includes('com.microsoft.teams') || /\bteams\b/.test(lower))
    return 'teams'
  if (lower.includes('google meet') || lower.includes('meet.google.com')) return 'meet'
  if (lower.includes('slack') || lower.includes('huddle') || lower.includes('tinyspeck')) return 'slack'
  return 'unknown'
}

const stripHuddlePrefix = (text: string): string => text.replace(/^(?:slack\s+)?huddle\s*[-:]\s*/i, '').trim()

function cleanSpeakerCandidate(raw: string): string | null {
  let candidate = stripHuddlePrefix(
    raw
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  )
  candidate = candidate
    .replace(TRAILING_STATUS_RE, '')
    .replace(PAREN_ROLE_RE, '')
    .replace(/[,:|-]+$/, '')
    .trim()
  if (!candidate || CHROME_LABEL_RE.test(candidate)) return null
  const normalized = normalizeAttendeeDisplayName(candidate)
  return normalized && !CHROME_LABEL_RE.test(normalized) ? normalized : null
}

function parseSingleText(
  text: string,
  platform: AxMeetingPlatform,
  explicitSpeaking: boolean
): AxSpeakerObservation | null {
  const cleaned = text
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!cleaned) return null
  const body = platform === 'slack' ? stripHuddlePrefix(cleaned) : cleaned

  const prefix = SPEAKING_PREFIX_RE.exec(body)
  if (prefix?.[1]) {
    const speakerName = cleanSpeakerCandidate(prefix[1])
    if (speakerName) return { speakerName, platform, confidence: 0.95, rawLabel: cleaned }
  }

  const suffix = SPEAKING_SUFFIX_RE.exec(body)
  if (suffix?.[1]) {
    const speakerName = cleanSpeakerCandidate(suffix[1])
    if (speakerName) return { speakerName, platform, confidence: 0.92, rawLabel: cleaned }
  }

  if (/\b(?:speaking|talking)\b/i.test(body)) {
    const stripped = body.replace(
      /\b(?:is\s+)?(?:currently\s+)?(?:speaking|talking)(?:\s+in\s+(?:the\s+)?huddle)?\b/gi,
      ''
    )
    const speakerName = cleanSpeakerCandidate(stripped)
    if (speakerName) return { speakerName, platform, confidence: 0.85, rawLabel: cleaned }
  }

  if (explicitSpeaking) {
    const speakerName = cleanSpeakerCandidate(body)
    if (speakerName) return { speakerName, platform, confidence: 0.8, rawLabel: cleaned }
  }
  return null
}

/** Extracts a clean active-speaker label from a single AX descriptor or label string. */
export function parseAxActiveSpeaker(
  descriptor: AxElementDescriptor | string,
  platform: AxMeetingPlatform = 'unknown'
): AxSpeakerObservation | null {
  if (typeof descriptor === 'string') return parseSingleText(descriptor, platform, false)
  const fields = [descriptor.description, descriptor.title, descriptor.value, descriptor.help]
  for (const field of fields) {
    if (typeof field !== 'string' || !field.trim()) continue
    const explicit = parseSingleText(field, platform, false)
    if (explicit) return explicit
  }
  if (descriptor.speaking) {
    for (const field of fields) {
      if (typeof field !== 'string' || !field.trim()) continue
      const direct = parseSingleText(field, platform, true)
      if (direct) return direct
    }
  }
  return null
}

/** Scans a snapshot of AX element descriptors and returns deduplicated active-speaker observations. */
export function extractActiveSpeakersFromAxTree(
  elements: readonly AxElementDescriptor[],
  platform: AxMeetingPlatform
): AxSpeakerObservation[] {
  const bestByName = new Map<string, AxSpeakerObservation>()
  for (const element of elements) {
    const obs = parseAxActiveSpeaker(element, platform)
    if (!obs) continue
    const key = obs.speakerName.toLowerCase()
    const existing = bestByName.get(key)
    if (!existing || obs.confidence > existing.confidence) bestByName.set(key, obs)
  }
  return [...bestByName.values()]
}

function clampSegment(seg: { startMs: number; endMs: number }): { startMs: number; endMs: number } | null {
  if (!Number.isFinite(seg.startMs) || !Number.isFinite(seg.endMs) || seg.endMs <= seg.startMs) return null
  return { startMs: seg.startMs, endMs: seg.endMs }
}

function totalDurationMs(segments: readonly { startMs: number; endMs: number }[]): number {
  const sorted = segments
    .map(clampSegment)
    .filter((s): s is { startMs: number; endMs: number } => s !== null)
    .sort((a, b) => a.startMs - b.startMs)
  if (sorted.length === 0) return 0
  let total = 0
  let { startMs: curStart, endMs: curEnd } = sorted[0]
  for (let i = 1; i < sorted.length; i += 1) {
    const next = sorted[i]
    if (next.startMs <= curEnd) curEnd = Math.max(curEnd, next.endMs)
    else {
      total += curEnd - curStart
      curStart = next.startMs
      curEnd = next.endMs
    }
  }
  return total + (curEnd - curStart)
}

function overlapStats(
  clusterSegments: readonly DiarizationClusterSegment[],
  windows: readonly { startMs: number; endMs: number; confidence: number }[]
): { overlapMs: number; weightedOverlapMs: number } {
  let overlapMs = 0
  let weightedOverlapMs = 0
  for (const seg of clusterSegments) {
    const s = clampSegment(seg)
    if (!s) continue
    for (const win of windows) {
      const start = Math.max(s.startMs, win.startMs)
      const end = Math.min(s.endMs, win.endMs)
      if (end > start) {
        overlapMs += end - start
        weightedOverlapMs += (end - start) * win.confidence
      }
    }
  }
  return { overlapMs, weightedOverlapMs }
}

/**
 * Fuses diarization clusters, zero-pixel AX active-speaker windows, and calendar attendees
 * via globally optimal 1:1 Hungarian assignment. Never reads or stores third-party voiceprints.
 */
export function fuseSpeakerIdentity(input: FuseSpeakerIdentityInput): FuseSpeakerIdentityResult {
  const minScore = input.minScore ?? DEFAULT_MIN_FUSION_SCORE
  const operatorKey = input.operatorName?.trim().toLowerCase() ?? null
  const calendarSet = new Set<string>()
  const calendarRoster: string[] = []
  const seenKeys = new Set<string>()

  for (const rawAttendee of input.calendarAttendees) {
    const cleaned = normalizeAttendeeDisplayName(rawAttendee)
    if (!cleaned) continue
    const key = cleaned.toLowerCase()
    if ((operatorKey && key === operatorKey) || seenKeys.has(key)) continue
    seenKeys.add(key)
    calendarRoster.push(cleaned)
    calendarSet.add(key)
  }

  const candidateNames = [...calendarRoster]
  const windowsByCandidate = new Map<string, Array<{ startMs: number; endMs: number; confidence: number }>>()

  for (const win of input.axWindows) {
    const valid = clampSegment(win)
    if (!valid) continue
    const rawName = cleanSpeakerCandidate(win.speakerName) ?? normalizeAttendeeDisplayName(win.speakerName)
    if (!rawName) continue
    const canonical = canonicalRosterName(rawName, calendarRoster) ?? rawName
    const key = canonical.toLowerCase()
    if (operatorKey && key === operatorKey) continue
    if (!seenKeys.has(key)) {
      seenKeys.add(key)
      candidateNames.push(canonical)
    }
    const list = windowsByCandidate.get(key) ?? []
    const confidence = Number.isFinite(win.confidence) ? Math.max(0.1, Math.min(1, win.confidence as number)) : 1
    list.push({ startMs: valid.startMs, endMs: valid.endMs, confidence })
    windowsByCandidate.set(key, list)
  }

  const clusterCount = input.clusters.length
  const candidateCount = candidateNames.length
  if (clusterCount === 0 || candidateCount === 0) {
    return { assignments: {}, unassignedClusterIds: input.clusters.map((c) => c.clusterId), candidateNames }
  }

  const scoreMatrix: number[][] = Array.from({ length: clusterCount }, () => new Array<number>(candidateCount).fill(0))
  const overlapMatrix: number[][] = Array.from({ length: clusterCount }, () =>
    new Array<number>(candidateCount).fill(0)
  )
  const sourceMatrix: Array<Array<FusedSpeakerAssignment['source']>> = Array.from({ length: clusterCount }, () =>
    new Array<FusedSpeakerAssignment['source']>(candidateCount).fill('ax-only')
  )
  const hasAnyAxWindow = windowsByCandidate.size > 0

  for (let r = 0; r < clusterCount; r += 1) {
    const cluster = input.clusters[r]
    const clusterDur = totalDurationMs(cluster.segments)
    for (let c = 0; c < candidateCount; c += 1) {
      const key = candidateNames[c].toLowerCase()
      const inCalendar = calendarSet.has(key)
      const wins = windowsByCandidate.get(key) ?? []
      if (wins.length > 0 && clusterDur > 0) {
        const candidateDur = totalDurationMs(wins)
        const { overlapMs, weightedOverlapMs } = overlapStats(cluster.segments, wins)
        overlapMatrix[r][c] = overlapMs
        if (overlapMs > 0 && candidateDur > 0) {
          const base =
            0.65 * Math.min(1, weightedOverlapMs / clusterDur) + 0.35 * Math.min(1, weightedOverlapMs / candidateDur)
          scoreMatrix[r][c] = base + (inCalendar ? CALENDAR_CORROBORATION_BONUS : 0)
          sourceMatrix[r][c] = inCalendar ? 'ax+calendar' : 'ax-only'
        }
      } else if (!hasAnyAxWindow && clusterCount === 1 && calendarRoster.length === 1 && inCalendar) {
        scoreMatrix[r][c] = SINGLE_ATTENDEE_FALLBACK_SCORE
        sourceMatrix[r][c] = 'calendar-only'
      }
    }
  }

  const solved = solveMaxWeightAssignment(scoreMatrix, { minScore })
  const assignments: Record<string, FusedSpeakerAssignment> = {}
  const assignedIds = new Set<string>()
  for (const pair of solved.pairs) {
    const clusterId = input.clusters[pair.row].clusterId
    assignments[clusterId] = {
      clusterId,
      speakerName: candidateNames[pair.col],
      score: Number(pair.score.toFixed(4)),
      overlapMs: overlapMatrix[pair.row][pair.col],
      source: sourceMatrix[pair.row][pair.col]
    }
    assignedIds.add(clusterId)
  }

  return {
    assignments,
    unassignedClusterIds: input.clusters.map((c) => c.clusterId).filter((id) => !assignedIds.has(id)),
    candidateNames
  }
}

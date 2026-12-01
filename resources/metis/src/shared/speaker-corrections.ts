/** Canonical speaker correction service (Audio Engine 2.0 Phase 4A): pure immutable speaker edits. */
import type { TranscriptLine } from './ipc'
export const UNKNOWN_SPEAKER_NAME = 'Unknown speaker'
const OPERATOR_PROFILE_NAME = '__operator__'
const MATH_STARTS =
  '1d41a,1d44e,1d482,1d552,1d586,1d5ba,1d5ee,1d622,1d656,1d68a,1d400,1d434,1d468,1d5a0,1d5d4,1d608,1d63c,1d670'
    .split(',')
    .map((hex) => Number.parseInt(hex, 16))
const CONFUSABLE_PAIRS =
  '\u0251a\u0261g\u0280r\u0131i\u03b1a\u03bfo\u03c1p\u0430a\u0435e\u043eo\u0440p\u0441c\u0442t\u0443y\u0445x\u0455s' +
  '\u0456i\u0458j\u04bbh0o-_\u2010_\u2011_\u2012_\u2013_\u2014_\u2015_\u02cd_\u2212_\ufe58_\ufe63_\uff0d_'
const CONFUSABLE = new Map<string, string>()
for (let i = 0; i < CONFUSABLE_PAIRS.length; i += 2) CONFUSABLE.set(CONFUSABLE_PAIRS[i], CONFUSABLE_PAIRS[i + 1])

function foldMathLatin(cp: number): string | null {
  for (const start of MATH_STARTS) if (cp >= start && cp <= start + 25) return String.fromCharCode(97 + (cp - start))
  return null
}

function canonicalSpeakerName(name: string): string {
  const stripped = name
    .normalize('NFKD')
    .replace(/[\p{Cf}\p{Cc}\p{M}]/gu, '')
    .normalize('NFKC')
  let folded = ''
  for (const ch of stripped) {
    const math = foldMathLatin(ch.codePointAt(0) ?? 0)
    if (math) {
      folded += math
      continue
    }
    const lower = ch.toLowerCase()
    folded += CONFUSABLE.get(lower) ?? lower
  }
  return folded.replace(/\s+/g, '')
}

/** True when a display name folds to the reserved operator voiceprint key. */
export function isReservedSpeakerName(name: string): boolean {
  return canonicalSpeakerName(name) === OPERATOR_PROFILE_NAME
}

export type SpeakerCorrectionOp =
  | { readonly kind: 'rename'; readonly from: string; readonly to: string; readonly atMs: number }
  | { readonly kind: 'merge'; readonly sources: readonly string[]; readonly target: string; readonly atMs: number }
  | {
      readonly kind: 'split'
      readonly lineIds: readonly (string | number)[]
      readonly newName: string
      readonly atMs: number
    }
  | { readonly kind: 'reassign'; readonly lineId: string | number; readonly to: string; readonly atMs: number }
  | {
      readonly kind: 'mark-unknown'
      readonly target: { readonly speaker: string } | { readonly lineIds: readonly (string | number)[] }
      readonly atMs: number
    }

export interface SpeakerCorrectionAuditEntry {
  readonly op: SpeakerCorrectionOp
  readonly atMs: number
  readonly affectedLines: number
}

export interface SpeakerActionItem {
  readonly owner?: string
  readonly text: string
}

export interface SpeakerCorrectionState<
  L extends TranscriptLine = TranscriptLine,
  A extends SpeakerActionItem = SpeakerActionItem
> {
  readonly lines: readonly L[]
  readonly participants?: readonly string[]
  readonly recap?: string
  readonly summary?: string
  readonly actionItems?: readonly A[]
  readonly audit?: readonly SpeakerCorrectionAuditEntry[]
}

export type SpeakerCorrectionError = 'invalid-target' | 'reserved-speaker-name' | 'invalid-source' | 'invalid-timestamp'

export interface AppliedSpeakerCorrectionState<L extends TranscriptLine, A extends SpeakerActionItem> {
  lines: L[]
  participants: string[]
  recap: string
  summary: string
  actionItems: A[]
  audit: SpeakerCorrectionAuditEntry[]
}

export type SpeakerCorrectionResult<
  L extends TranscriptLine = TranscriptLine,
  A extends SpeakerActionItem = SpeakerActionItem
> = { ok: true; state: AppliedSpeakerCorrectionState<L, A> } | { ok: false; error: SpeakerCorrectionError }

function validTarget(raw: string): { ok: true; value: string } | { ok: false; error: SpeakerCorrectionError } {
  const value = raw.trim()
  if (!value) return { ok: false, error: 'invalid-target' }
  if (isReservedSpeakerName(value)) return { ok: false, error: 'reserved-speaker-name' }
  return { ok: true, value }
}

function matchesLineId(line: TranscriptLine, index: number, ids: ReadonlySet<string | number>): boolean {
  return ids.has(index) || Boolean(line.utteranceId && ids.has(line.utteranceId))
}

function rewriteMentions(text: string, sources: readonly string[], target: string): string {
  if (!text || sources.length === 0) return text
  const unique = [...new Set(sources.map((s) => s.trim()).filter((s) => s && s !== target))].sort(
    (a, b) => b.length - a.length
  )
  if (unique.length === 0) return text
  const pattern = unique.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  return text.replace(new RegExp(`(?<![\\p{L}\\p{N}_])(?:${pattern})(?![\\p{L}\\p{N}_])`, 'gu'), () => target)
}

function isExcludedParticipant(name: string): boolean {
  const clean = name.trim()
  if (!clean || isReservedSpeakerName(clean)) return true
  const lower = clean.toLowerCase()
  if (lower === UNKNOWN_SPEAKER_NAME.toLowerCase() || /^unknown speaker \d+$/i.test(clean)) return true
  if (lower === 'overlapping speakers') return true
  return clean === 'Speaker separation is warming up' || clean === 'Speaker separation unavailable'
}

function dedupeParticipants(names: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of names) {
    const clean = raw.trim()
    if (isExcludedParticipant(clean)) continue
    const key = clean.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      out.push(clean)
    }
  }
  return out
}

function cloneOp(op: SpeakerCorrectionOp): SpeakerCorrectionOp {
  if (op.kind === 'merge') return { ...op, sources: [...op.sources] }
  if (op.kind === 'split') return { ...op, lineIds: [...op.lineIds] }
  if (op.kind === 'mark-unknown') {
    const target = 'lineIds' in op.target ? { lineIds: [...op.target.lineIds] } : { speaker: op.target.speaker }
    return { ...op, target }
  }
  return { ...op }
}

export function applySpeakerCorrection<
  L extends TranscriptLine = TranscriptLine,
  A extends SpeakerActionItem = SpeakerActionItem
>(state: SpeakerCorrectionState<L, A>, op: SpeakerCorrectionOp): SpeakerCorrectionResult<L, A> {
  if (!Number.isFinite(op.atMs)) return { ok: false, error: 'invalid-timestamp' }
  let nextName = UNKNOWN_SPEAKER_NAME
  let globalSources: string[] = []
  let lineIds: Set<string | number> | null = null

  if (op.kind === 'rename') {
    const from = op.from.trim()
    if (!from) return { ok: false, error: 'invalid-source' }
    const check = validTarget(op.to)
    if (!check.ok) return check
    nextName = check.value
    globalSources = [from]
  } else if (op.kind === 'merge') {
    const sources = op.sources.map((s) => s.trim()).filter(Boolean)
    if (sources.length === 0) return { ok: false, error: 'invalid-source' }
    const check = validTarget(op.target)
    if (!check.ok) return check
    nextName = check.value
    globalSources = sources
  } else if (op.kind === 'split') {
    if (op.lineIds.length === 0) return { ok: false, error: 'invalid-source' }
    const check = validTarget(op.newName)
    if (!check.ok) return check
    nextName = check.value
    lineIds = new Set(op.lineIds)
  } else if (op.kind === 'reassign') {
    const check = validTarget(op.to)
    if (!check.ok) return check
    nextName = check.value
    lineIds = new Set([op.lineId])
  } else if ('speaker' in op.target) {
    const from = op.target.speaker.trim()
    if (!from) return { ok: false, error: 'invalid-source' }
    globalSources = [from]
  } else {
    if (op.target.lineIds.length === 0) return { ok: false, error: 'invalid-source' }
    lineIds = new Set(op.target.lineIds)
  }

  const sourceSet = new Set(globalSources)
  const touchedPrev = new Set<string>()
  let affectedLines = 0
  const lines = state.lines.map((line, index) => {
    if (line.provisional) return { ...line }
    const prev = line.name?.trim() ?? ''
    const hit = lineIds ? matchesLineId(line, index, lineIds) : prev !== '' && sourceSet.has(prev)
    if (!hit) return { ...line }
    if (prev) touchedPrev.add(prev)
    if (prev !== nextName || line.nameState !== 'corrected-by-user') affectedLines += 1
    return { ...line, name: nextName, nameState: 'corrected-by-user' as const }
  })

  const remainingNames = new Set(lines.filter((l) => !l.provisional).map((l) => l.name?.trim() ?? ''))
  const proseSources = lineIds ? [...touchedPrev].filter((n) => !remainingNames.has(n)) : globalSources
  const proseSet = new Set(proseSources)
  const baseParticipants = [...(state.participants ?? [])]
  const rawParticipants = lineIds
    ? baseParticipants.filter((p) => !proseSet.has(p.trim()))
    : baseParticipants.map((p) => (sourceSet.has(p.trim()) ? nextName : p))
  if (affectedLines > 0 && nextName !== UNKNOWN_SPEAKER_NAME) rawParticipants.push(nextName)

  const actionItems = (state.actionItems ?? []).map((item) => {
    const owner = item.owner?.trim()
    const nextOwner = owner && proseSet.has(owner) ? nextName : item.owner
    const text = rewriteMentions(item.text, proseSources, nextName)
    return { ...item, ...(nextOwner !== undefined ? { owner: nextOwner } : {}), text }
  })
  const auditEntry: SpeakerCorrectionAuditEntry = { op: cloneOp(op), atMs: op.atMs, affectedLines }

  return {
    ok: true,
    state: {
      lines,
      participants: dedupeParticipants(rawParticipants),
      recap: rewriteMentions(state.recap ?? '', proseSources, nextName),
      summary: rewriteMentions(state.summary ?? '', proseSources, nextName),
      actionItems,
      audit: [...(state.audit ?? []).map((entry) => ({ ...entry, op: cloneOp(entry.op) })), auditEntry]
    }
  }
}

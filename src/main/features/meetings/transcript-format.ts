import type { TranscriptLine } from '@shared/ipc'

const pad = (n: number, width = 2): string => String(n).padStart(width, '0')

/** Saved line clock. Always `HH:MM:SS`, which is the only form 514c24b9 can read. */
export function transcriptClock(t: number): string {
  const d = new Date(t)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export const speakerLabel = (speaker: TranscriptLine['speaker']): 'Them' | 'You' | 'Speaker' =>
  speaker === 'them' ? 'Them' : speaker === 'you' ? 'You' : 'Speaker'

/** A diarization cluster label ("Speaker 1"), as minted by speaker-cluster.ts. Shared with recall.ts's
 * parser via the same shape, so the writer and the reader cannot disagree about what one looks like. */
export const CLUSTER_LABEL_RE = /^Speaker \d+$/
const isClusterLabel = (name: string): boolean => CLUSTER_LABEL_RE.test(name)

/** At most `max` UTF-16 units, never ending on half of an emoji or other surrogate pair. */
export function cutText(text: string, max: number): string {
  const last = text.charCodeAt(max - 1)
  return text.slice(0, text.length > max && last >= 0xd800 && last <= 0xdbff ? max - 1 : max)
}

// Names can come from a third-party Teams VTT transcript. Keep the display-line delimiter intact,
// strip controls/newlines and cap length before rendering saved Markdown.
export function sanitizeSpeakerName(name: string | undefined): string {
  if (!name) return ''
  const oneLine = name
    .replace(/[\r\n\x00-\x08\x0b\x0c\x0e-\x1f\u0085\u2028\u2029]/g, ' ')
    .replace(/[()]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return cutText(oneLine, 80)
}

/**
 * Canonical speaker label shared by transcript lines and frontmatter `participants:`:
 * - Bare `Speaker 1` when a diarization cluster is attached to role `Speaker`
 * - `Them (Sarah Chen)` / `Speaker (Sarah Chen)` / `You (Tony)` when a name is attached
 * - Bare `You` / `Them` / `Speaker` when unnamed (preserves full legacy compatibility)
 */
export function transcriptSpeakerLabel(line: Pick<TranscriptLine, 'speaker' | 'name'>): string {
  const name = sanitizeSpeakerName(line.name)
  const role = speakerLabel(line.speaker)
  if (isClusterLabel(name) && role === 'Speaker') return name
  return name ? `${role} (${name})` : role
}

/**
 * Derive deduplicated frontmatter `participants:` labels from transcript lines.
 * Strips commas/brackets so YAML flow-list readers (`history-read.ts`) never split one person into two.
 */
export function participantsFromLines(lines: readonly Pick<TranscriptLine, 'speaker' | 'name'>[]): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const line of lines) {
    if (line.speaker === 'unknown' && line.name === 'Note') continue // the app's own note, not a person
    const label = transcriptSpeakerLabel(line)
      .replace(/[,[\]]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (!label || seen.has(label)) continue
    seen.add(label)
    out.push(label)
  }
  return out
}

/** Extract the saved `HH:MM:SS` clocks from `## Full transcript` so backfills preserve original local times. */
export function extractSavedTranscriptClocks(text: string): string[] {
  const match = text.match(/^## Full transcript[\r\n]+([\s\S]*)$/m)
  if (!match) return []
  const clocks: string[] = []
  const lineRe = /^\*\*\[(\d{2}:\d{2}:\d{2})(?:\.\d{1,3})?\] (?:Them|You|Speaker(?: \d+)?)(?: \([^)]*\))?:\*\* /gm
  let m: RegExpExecArray | null
  while ((m = lineRe.exec(match[1])) !== null) {
    clocks.push(m[1])
  }
  return clocks
}

/**
 * Derive unambiguous renames (`Speaker 1` -> `Sarah Chen`, or `Speaker 2` -> `Speaker 1` when two live voices were
 * one) when an existing saved transcript is upgraded by post-stop neural diarization or Teams backfill.
 * Only emits a rename when a `Speaker N` is on no line any more and all its lines went to a single name.
 */
export function deriveClusterRenames(
  oldLines: readonly (Pick<TranscriptLine, 'name' | 't'> & { speaker?: TranscriptLine['speaker'] })[],
  newLines: readonly (Pick<TranscriptLine, 'name' | 't'> & { speaker?: TranscriptLine['speaker'] })[]
): Map<string, string> {
  // Lines are paired by channel and clock time: a rewrite can add or merge lines, so positions do not line up. A
  // saved file keeps only the clock, so lines read back without the meeting's date carry another day and no ms.
  const key = (line: { speaker?: string; t: number }): string => `${line.speaker ?? ''}|${transcriptClock(line.t)}`
  const namesAt = (lines: typeof oldLines): Map<string, Set<string>> => {
    const map = new Map<string, Set<string>>()
    for (const line of lines) {
      const names = map.get(key(line)) ?? new Set<string>()
      names.add(sanitizeSpeakerName(line.name))
      map.set(key(line), names)
    }
    return map
  }
  const after = namesAt(newLines)
  const stillUsed = new Set(newLines.map((line) => sanitizeSpeakerName(line.name)))
  const votes = new Map<string, Set<string>>()
  for (const [at, names] of namesAt(oldLines)) {
    const [oldName] = names
    if (names.size !== 1 || !oldName || !isClusterLabel(oldName) || stillUsed.has(oldName)) continue
    for (const newName of after.get(at) ?? []) {
      if (!newName) continue
      const targets = votes.get(oldName) ?? new Set<string>()
      targets.add(newName)
      votes.set(oldName, targets)
    }
  }
  const renames = new Map<string, string>()
  for (const [cluster, targets] of votes) {
    if (targets.size === 1) {
      renames.set(cluster, [...targets][0])
    }
  }
  return renames
}

/**
 * Rewrite resolved anonymous cluster labels (`Speaker 1`, `Them (Speaker 1)`, `Speaker (Speaker 1)`)
 * inside the `## Notes & follow-ups` summary section ONLY, while strictly skipping `## Notable quotes`
 * so verbatim quotes are never altered and `Speaker 1` never collides with `Speaker 10`.
 */
export function syncRenamedClustersInRecap(text: string, renames: ReadonlyMap<string, string>): string {
  if (renames.size === 0) return text
  const notesMatch = text.match(/^## Notes & follow-ups[\r\n]+/m)
  if (!notesMatch) return text
  const notesStart = notesMatch.index! + notesMatch[0].length
  const afterNotes = text.slice(notesStart)
  const endMatch = afterNotes.match(/^## (?:Marked moments|Full transcript|Retention)\b/m)
  const notesEnd = endMatch ? notesStart + endMatch.index! : text.length
  const notesBody = text.slice(notesStart, notesEnd)

  // Sort longest cluster key first and guard with (?!\d) so "Speaker 1" never touches "Speaker 10"
  const ordered = [...renames.entries()]
    .filter(([from, to]) => isClusterLabel(from) && Boolean(sanitizeSpeakerName(to)))
    .sort((a, b) => b[0].length - a[0].length)
  if (ordered.length === 0) return text

  const byLabel = new Map(ordered.map(([from, to]) => [from, sanitizeSpeakerName(to)]))
  const labels = [...byLabel.keys()].map((from) => from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  // All labels in one pass, so a number that moved onto another is not renamed twice. Wrapped forms
  // ("Them (Speaker 1)") come first, then the bare whole token.
  const pattern = new RegExp(`\\b(?:Them|Speaker) \\((${labels})\\)|\\b(${labels})(?!\\d)`, 'g')
  const replaceClusters = (chunk: string): string =>
    chunk.replace(
      pattern,
      (_match, wrapped: string | undefined, bare: string) => byLabel.get(wrapped ?? bare) as string
    )

  // Split by markdown level-2 subheadings inside Notes & follow-ups so `## Notable quotes` stays verbatim.
  const sections = notesBody.split(/(?=^## )/m)
  const rewritten = sections.map((sec) => (/^## Notable quotes\b/i.test(sec) ? sec : replaceClusters(sec))).join('')

  if (rewritten === notesBody) return text
  return `${text.slice(0, notesStart)}${rewritten}${text.slice(notesEnd)}`
}

const LINE_BREAKS = /[\n\r\u2028\u2029]+/

/** A saved line is one paragraph: the reader stops at a line break, so each one becomes a space. */
export function oneLineText(text: string): string {
  if (!LINE_BREAKS.test(text)) return text
  return text
    .split(LINE_BREAKS)
    .map((part) => part.trim())
    .filter(Boolean)
    .join(' ')
}

/** The display-line shape recall.ts reads back, with an optional resolved speaker name. */
function formatTranscriptLine(l: TranscriptLine, clock?: string, asStored = false): string {
  const t = clock ?? transcriptClock(l.t)
  const label = transcriptSpeakerLabel(l)
  return `**[${t}] ${label}:** ${asStored ? l.text : oneLineText(l.text)}`
}

/** Shared display projection for final saves, autosaves and speaker-name rewrites. Language-switch
 * marker paragraphs deliberately do not match recall.ts's saved-line regex. */
export function formatTranscript(lines: TranscriptLine[]): string {
  return formatTranscriptWithClocks(lines)
}

/** Explicit saved clocks reproduce the original display across timezone and DST changes. `asStored` keeps line
 * breaks, only to check a speech frame written before they were removed. */
export function formatTranscriptWithClocks(
  lines: TranscriptLine[],
  clocks?: readonly string[],
  asStored?: boolean
): string {
  const parts: string[] = []
  let prevLang: string | undefined
  for (const [index, l] of lines.entries()) {
    if (l.lang && prevLang && l.lang !== prevLang) parts.push(`_[conversation switches to ${l.lang}]_`)
    if (l.lang) prevLang = l.lang
    parts.push(formatTranscriptLine(l, clocks?.[index], asStored))
  }
  return parts.join('\n\n')
}

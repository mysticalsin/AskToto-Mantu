import { detectLanguage } from '@shared/lang-id'
import type { TranscriptLine } from '@shared/transcript-line'
import { parse } from './meeting-document'

/** ASCII digits only. `Number()` would accept hex, exponents, signs, and empty segments. */
function digitsToInt(text: string): number {
  let value = 0
  for (const digit of text) value = value * 10 + (digit.charCodeAt(0) - 48)
  return value
}

/**
 * One segment of a full offset. `null` means the array is unusable (not 1..8 clean digits, apart from
 * a longer digit run). `undefined` is that one value over the 8-digit cap, and only that line falls back.
 */
function parseOffsetSegment(part: string): number | undefined | null {
  if (!/^\d+$/.test(part)) return null
  if (!/^\d{1,8}$/.test(part)) return undefined
  return digitsToInt(part)
}

/** One `offset_ms` array. A malformed segment drops the whole array. An over-cap segment is a hole. */
function offsetMs(text: string): Array<number | undefined> | undefined {
  try {
    const entries = parse(text)?.lines.filter((entry) => /^offset_ms:\s*/i.test(entry)) ?? []
    if (entries.length !== 1) return undefined
    const raw = entries[0].replace(/^offset_ms:\s*/i, '').trim()
    if (!raw.startsWith('[') || !raw.endsWith(']')) return undefined
    const body = raw.slice(1, -1)
    if (body.trim() === '') return []
    const values: Array<number | undefined> = []
    for (const [index, part] of body.split(',').entries()) {
      // 20c2cca0 wrote `, ` between values. Any other whitespace still rejects the array.
      const segment = index > 0 && part.startsWith(' ') ? part.slice(1) : part
      const parsed = parseOffsetSegment(segment)
      if (parsed === null) return undefined
      values.push(parsed)
    }
    return values
  } catch {
    return undefined
  }
}

/** The words said in a saved meeting. Its headings, recap, speaker labels and the app's own notes are not words. */
export function spokenWordCount(document: string): number {
  return readLegacyTranscript(document)
    .filter((line) => !(line.speaker === 'unknown' && line.name === 'Note'))
    .reduce((sum, line) => sum + line.text.split(/\s+/).filter(Boolean).length, 0)
}

/** Backward-compatible public Markdown parser; it makes no claim of retained word provenance. */
export function readLegacyTranscript(text: string, startedAt?: number): TranscriptLine[] {
  // Format written by saveMeeting: **[HH:MM:SS] Them:**, **You:**, or an imported recording's **Speaker:**.
  const lines: TranscriptLine[] = []
  const clockSeconds: number[] = []
  const transcriptMatch = text.match(/^## Full transcript[\r\n]+([\s\S]*)$/m)
  if (transcriptMatch) {
    const body = transcriptMatch[1]
    // Use the ISO date from frontmatter to reconstruct absolute timestamps (same calendar day).
    // When startedAt is missing (unparsable/absent date field), fall back to an arbitrary fixed
    // anchor (read time) so every line still gets a real, monotonically increasing timestamp instead
    // of collapsing to 0 — the parsed HH:MM:SS is real elapsed-time data even without a calendar date.
    const baseDate = startedAt ? new Date(startedAt) : new Date()
    // Optional group 5 captures a Speaker Intelligence display name — "Them (Jane Doe):**" — written by
    // transcript-format.ts's formatTranscriptLine once one has been resolved; absent on every meeting saved
    // before that feature existed, and on any line no name was ever resolved for.
    // MQA-245: `Speaker 1` (a diarization cluster label standing alone) joins the accepted label set.
    // Older files wrote it as `Speaker (Speaker 1)` and still parse through the optional paren group
    // below — this only ADDS a form, so no previously-saved meeting changes meaning.
    const lineRe =
      /^\*\*\[(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?\] (Them|You|Speaker(?: \d+)?)(?: \(([^)]*)\))?:\*\* (.+)$/gm
    let m: RegExpExecArray | null
    // Seeded on the whole second. A legacy clock has no milliseconds, so an unfloored seed reads a
    // first line inside the start's own second as a midnight crossing and pushes it, and every line
    // after it, a full day forward. Imported recordings hit that: startedAt is a raw mtime and line 0
    // sits on that second (see import-jobs.ts). A fractional clock is still after this seed.
    let prevT: number | undefined = startedAt !== undefined ? Math.floor(startedAt / 1000) * 1000 : undefined
    while ((m = lineRe.exec(body)) !== null) {
      const [, hh, mm, ss, fraction, speakerLabel, name, lineText] = m
      const d = new Date(baseDate)
      const millis = fraction ? Number(fraction.padEnd(3, '0')) : 0
      d.setHours(Number(hh), Number(mm), Number(ss), millis)
      // If the reconstructed time is before the previous line's timestamp (midnight crossing), push
      // to the next day — compares against the previous line rather than startedAt so this still
      // works when startedAt is unavailable.
      if (prevT !== undefined && d.getTime() < prevT) d.setDate(d.getDate() + 1)
      const t = d.getTime()
      prevT = t
      const line: TranscriptLine = {
        speaker: speakerLabel === 'Them' ? 'them' : speakerLabel === 'You' ? 'you' : 'unknown',
        text: lineText.trim(),
        t
      }
      // A bare cluster label carries the identity in the label slot, not the paren slot.
      if (name) line.name = name.trim()
      else if (/^Speaker \d+$/.test(speakerLabel)) line.name = speakerLabel
      // Re-derive the spoken-language tag the same way the live path does (commitLine). The saved file
      // carries language only as "_[conversation switches to …]_" marker PROSE, which this line regex
      // rightly skips — without re-tagging, a Speaker Intelligence backfill rewrite (updateMeetingNames
      // → formatTranscript over these reparsed lines) would silently strip every marker, and a
      // retroactive "Generate recap" on a reopened meeting would see no switches at all.
      const lang = detectLanguage(line.text).lang
      if (lang) line.lang = lang
      lines.push(line)
      clockSeconds.push(digitsToInt(hh) * 3600 + digitsToInt(mm) * 60 + digitsToInt(ss))
    }
  }

  const offsets = offsetMs(text)
  if (offsets && offsets.length === lines.length) {
    for (let index = 0; index < lines.length; index++) {
      const offset = offsets[index]
      if (offset === undefined) continue
      if (Math.floor(offset / 1000) !== clockSeconds[index]) continue
      const whole = Math.floor(lines[index].t / 1000) * 1000
      lines[index] = { ...lines[index], t: whole + (offset % 1000) }
    }
  }

  return lines
}

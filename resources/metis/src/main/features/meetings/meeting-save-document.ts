import type { SaveMeeting } from '@shared/ipc'
import { measuredDurationMs } from '@shared/meeting-duration'
import { serializeSpeechRoute, type SpeechRoute } from '@shared/speech-route'
import { escapeSpeechMarkers } from './speech-provenance'
import { savedRevisionFrontmatter } from './transcript-checkpoint-binding'

const yamlSafe = (text: string): string => text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ')

/** Milliseconds only, 0..999. floor(value/1000) is 0, so a reader applies it only on clock second 00. */
function offsetFrontmatter(lines: readonly { t: number }[]): string[] {
  const offsets = lines.map((line) => new Date(line.t).getMilliseconds())
  return offsets.some((ms) => ms !== 0) ? [`offset_ms: [${offsets.join(', ')}]`] : []
}

/** `modesUsed: [a, b]` in order of first use, ids only (non-id characters dropped, deduplicated); absent when none. */
export function modesUsedFrontmatter(modes: readonly string[] | undefined): string[] {
  const ids = [...new Set((modes ?? []).map((id) => id.replace(/[^A-Za-z0-9_.-]/g, '')).filter(Boolean))]
  return ids.length ? [`modesUsed: [${ids.join(', ')}]`] : []
}

/** Final-save projection. The existing encrypted writer still owns the one atomic file. Its only input outside
 *  `input` is the bound transcript revision (WP03-S03), written in the same atomic write. */
export function buildMeetingSaveDocument(input: {
  meeting: SaveMeeting
  title: string
  mode: string
  started: number
  durationMin: number
  participants: string[]
  tags: string[]
  summaryOnly: boolean
  transcript: string
  /** Present only when the meeting continued on the on-device backup (LS-2); older meetings carry no such line. */
  speechRoute?: SpeechRoute
}): string {
  const { meeting: m, title, mode, started, durationMin, participants, tags, summaryOnly, transcript } = input
  const frontmatter = [
    '---',
    summaryOnly ? 'type: meeting-summary' : 'type: meeting-transcript',
    'source: Métis',
    `mode: "${yamlSafe(mode)}"`,
    ...modesUsedFrontmatter(m.modesUsed),
    `date: ${new Date(started).toISOString()}`,
    `title: "${yamlSafe(title)}"`,
    `participants: [${participants.join(', ')}]`,
    `duration_min: ${durationMin}`,
    ...(measuredDurationMs(m.durationMs) !== undefined ? [`duration_ms: ${measuredDurationMs(m.durationMs)}`] : []),
    ...offsetFrontmatter(summaryOnly ? [] : m.lines),
    `lines: ${summaryOnly ? 0 : m.lines.length}`,
    ...(m.recapStatus ? [`recap_status: ${m.recapStatus}`] : []),
    ...(tags.length ? [`topics: [${tags.map(yamlSafe).join(', ')}]`] : []),
    ...(summaryOnly ? ['retention: summary-only'] : []),
    ...(input.speechRoute ? [`speech_route: "${serializeSpeechRoute(input.speechRoute)}"`] : []),
    ...savedRevisionFrontmatter(started, summaryOnly),
    'status: ready-for-followup',
    '---',
    ''
  ].join('\n')
  const recap = m.lines.some((line) => line.speech) ? escapeSpeechMarkers(m.recap) : m.recap
  return (
    frontmatter +
    `# ${title}\n\n_${new Date(started).toLocaleString()} · ${m.mode} · ${durationMin} min · Métis_\n\n` +
    (recap ? `## Notes & follow-ups\n\n${recap}\n\n` : '') +
    (summaryOnly
      ? '## Retention\n\n_Summary/action record — full transcript not retained under managed enterprise profile._\n'
      : `## Full transcript\n\n${transcript || '_No speech captured._'}\n`)
  )
}

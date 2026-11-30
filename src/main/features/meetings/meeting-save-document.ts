import type { SaveMeeting } from '@shared/ipc'
import { measuredDurationMs } from '@shared/meeting-duration'
import { serializeSpeechRoute, type SpeechRoute } from '@shared/speech-route'
import { escapeSpeechMarkers } from './speech-provenance'
import { savedRevisionFrontmatter } from './transcript-checkpoint-binding'
import { foldYamlLineBreak, yamlFlowItem, yamlSafeTitle } from './transcript-document-format'

const yamlSafe = yamlSafeTitle

/** A duration YAML plain scalar. Anything that is not a finite number is refused as `0`, so a
 *  carriage return or U+2028 in the value cannot open another frontmatter line. */
function yamlDuration(value: number): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '0'
  return String(value)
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
  const minutes = yamlDuration(durationMin)
  const measuredMs = measuredDurationMs(m.durationMs)
  const headingTitle = foldYamlLineBreak(title)
  const headingMode = foldYamlLineBreak(m.mode)
  const frontmatter = [
    '---',
    summaryOnly ? 'type: meeting-summary' : 'type: meeting-transcript',
    'source: Métis',
    `mode: "${yamlSafe(mode)}"`,
    ...modesUsedFrontmatter(m.modesUsed),
    `date: ${new Date(started).toISOString()}`,
    `title: "${yamlSafe(title)}"`,
    `participants: [${participants.map(yamlFlowItem).join(', ')}]`,
    `duration_min: ${minutes}`,
    ...(measuredMs !== undefined ? [`duration_ms: ${yamlDuration(measuredMs)}`] : []),
    `lines: ${summaryOnly ? 0 : m.lines.length}`,
    ...(m.recapStatus ? [`recap_status: ${m.recapStatus}`] : []),
    ...(tags.length ? [`topics: [${tags.map(yamlFlowItem).join(', ')}]`] : []),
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
    `# ${headingTitle}\n\n_${new Date(started).toLocaleString()} · ${headingMode} · ${minutes} min · Métis_\n\n` +
    (recap ? `## Notes & follow-ups\n\n${recap}\n\n` : '') +
    (summaryOnly
      ? '## Retention\n\n_Summary/action record — full transcript not retained under managed enterprise profile._\n'
      : `## Full transcript\n\n${transcript || '_No speech captured._'}\n`)
  )
}

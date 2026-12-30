import { basename, join } from 'node:path'
import type { Settings } from '@shared/ipc'
import type { BrainIndex, MeetingRef } from '@shared/brain'
import { readMeetingFields } from '../features/meetings/meeting-document'
import { resolveMeetingsFolder } from '../transcripts'
import { parseRecapMarkdown } from '../transcripts-recap'
import { extractRecapBody } from './deterministic-extraction'
import { readSourceText } from './inputs'

/** The most recent meetings of the named people and companies that are read, and what one may add. */
const MAX_NOTE_MEETINGS = 3
const MAX_NOTE_CHARS = 1200

/** A saved line usually brings its own full stop: without this the joined note reads "signed.. Next". */
const bare = (text: string): string => text.replace(/[\s.;]+$/, '')
const sentence = (label: string, rows: readonly string[]): string => {
  const text = `${label}: ${rows.map(bare).join('; ')}`
  return /[!?…]$/.test(text) ? text : `${text}.`
}

/**
 * A meeting title as a cite may hold it. A person types titles freely, and the cite is read back from the text: square
 * brackets would end it, a double quote or a line break would end the line or the fenced block around it.
 */
export function citeTitle(ref: MeetingRef): string {
  const title = (ref.title ?? '').replaceAll('[', '(').replaceAll(']', ')').replaceAll('"', "'")
  return title.replace(/\s+/g, ' ').trim().slice(0, 100).trim() || ref.file
}

/**
 * One cited line per recent meeting with what its saved summary holds: overview, decisions and action items.
 * Only a file that still has the bytes ingestion saw is read, the same proof its citation carries at send time.
 */
export async function meetingNotesLines(
  s: Settings,
  refs: readonly MeetingRef[],
  receipts: BrainIndex['ingested']
): Promise<string[]> {
  const byFile = new Map(refs.map((ref) => [ref.file, ref]))
  const recent = [...byFile.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, MAX_NOTE_MEETINGS)
  const lines = await Promise.all(
    recent.map(async (ref) => {
      const team = ref.file.match(/^team\/([^/]+)\/([^/]+)$/)
      const root = team
        ? (s.teamTranscriptFolders ?? []).find((folder) => basename(folder) === team[1])
        : resolveMeetingsFolder(s)
      if (!root) return ''
      const read = await readSourceText(join(root, team ? team[2]! : ref.file))
      if (read.status !== 'ok' || read.observation.sourceDigest !== receipts[ref.file]?.sourceDigest) return ''
      const recap = parseRecapMarkdown(extractRecapBody(read.text, readMeetingFields(read.text).type))
      const actions = recap.actionItems.map((item) => {
        const who = [item.owner, item.dueDateText && `due ${item.dueDateText}`].filter(Boolean).join(', ')
        return who ? `${bare(item.text)} (${who})` : item.text
      })
      const parts = [
        recap.decisions.length ? sentence('Decisions', recap.decisions) : '',
        actions.length ? sentence('Action items', actions) : '',
        recap.overview ? `Overview: ${recap.overview}` : ''
      ].filter(Boolean)
      if (parts.length === 0) return ''
      const title = citeTitle(ref)
      const cite = ref.date ? `"${title}" (${ref.date})` : `"${title}"`
      return `- Notes of ${cite}: ${parts.join(' ').replace(/\s+/g, ' ').slice(0, MAX_NOTE_CHARS)}`
    })
  )
  return lines.filter(Boolean)
}

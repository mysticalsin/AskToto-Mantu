import { access } from 'node:fs/promises'
import type { SaveMeeting } from '@shared/ipc'
import { classifyMeetingMode } from '@shared/meeting-mode'
import type { TranscriptLine } from '@shared/transcript-line'
import { serializeSpeechRoute, type SpeechRoute } from '@shared/speech-route'
import { parse, readMeetingFields, serialize, setMeetingField } from './meeting-document'
import { titleTakenFromSpeech } from './recap-title'
import { meetingMarksFor, meetingNotesFor } from './meeting-marks-store'
import { marksSection, notesSection } from './meeting-save-document'
import { speechRouteFor } from './speech-route-store'
import { speakerLabel } from './transcript-format'
import { cleanTitle, pad, yamlSafeTitle } from './transcript-document-format'

/** The meetings this run wrote a draft for with the notes alone. */
const ownWordsDrafts = new Set<number>()

/**
 * Whether a meeting whose speech is not kept has a draft to write: the person wrote something, or took it back. Once
 * speech was transcribed, a mark without words counts too, so that a recovered meeting shows it.
 */
export const hasOwnWords = (started: number, meeting?: Pick<SaveMeeting, 'lines'>): boolean =>
  ownWordsDrafts.has(started) ||
  meetingNotesFor(started).length > 0 ||
  meetingMarksFor(started).some((mark) => !!meeting?.lines.length || mark.note !== '')

/**
 * The draft of a meeting whose speech is not kept: only what the person wrote, and no title taken from what was said.
 * Null when a draft with speech from before the rule applied is there: it is left alone.
 */
export async function ownWordsDraft(m: SaveMeeting, started: number, file: string): Promise<SaveMeeting | null> {
  const there = await access(file).then(
    () => true,
    () => false
  )
  if (there && !ownWordsDrafts.has(started)) return null
  ownWordsDrafts.add(started)
  return { ...m, title: '', lines: [] }
}

const IN_PROGRESS_SUFFIX = ' (in progress — autosaved draft)'

/**
 * The `duration_min` and `participants` frontmatter values for a draft's lines. Same calc as saveMeeting: without
 * them, a draft promoted by recoverOrphanDrafts (which only swaps the type:/status: lines, never adds fields) reads
 * back with durationMin 0 and an empty participants list forever, silently losing that badge on recovery.
 */
export function draftSummaryFields(
  lines: readonly TranscriptLine[],
  started: number
): { durMin: number; participants: string[] } {
  const last = lines.length ? lines[lines.length - 1].t : started
  const durMin = lines.length ? Math.max(1, Math.round((last - started) / 60000)) : 0
  return { durMin, participants: Array.from(new Set(lines.map((l) => speakerLabel(l.speaker)))) }
}

export function buildDraftTranscriptDocument(
  m: SaveMeeting,
  started: number,
  title: string,
  transcript: string,
  speechRoute: SpeechRoute | undefined = speechRouteFor(started)
): string {
  const { durMin, participants } = draftSummaryFields(m.lines, started)
  const savedMode = classifyMeetingMode({ mode: m.mode, title }).mode
  const frontmatter = [
    '---',
    'type: meeting-transcript-draft',
    'source: Métis',
    `mode: "${yamlSafeTitle(cleanTitle(savedMode))}"`,
    `date: ${new Date(started).toISOString()}`,
    `title: "${yamlSafeTitle(title)}"`,
    `participants: [${participants.join(', ')}]`,
    `duration_min: ${durMin}`,
    // Same line as the final save, so a promoted (recovered) draft keeps it; promotion only swaps type/status.
    ...(speechRoute ? [`speech_route: "${serializeSpeechRoute(speechRoute)}"`] : []),
    'status: interrupted',
    '---',
    ''
  ].join('\n')
  const body =
    `# ${title}${IN_PROGRESS_SUFFIX}\n\n` +
    'This is an automatic snapshot of a meeting still in progress, or one that ended without a normal ' +
    'save (crash / force quit). If Métis is still running this meeting, ignore this file — the real ' +
    'save replaces it when the meeting ends.\n\n' +
    notesSection(meetingNotesFor(started)) +
    marksSection(meetingMarksFor(started), false) +
    `## Transcript so far\n\n${transcript || '_No speech captured yet._'}\n`
  return frontmatter + body
}

const RECOVERED_SUFFIX = ' (recovered)'

export function promoteDraftTranscript(text: string): string {
  return untitledRecovery(
    text
      .replace('type: meeting-transcript-draft', 'type: meeting-transcript')
      .replace('status: interrupted', 'status: recovered')
      .replace(/^## Transcript so far$/m, '## Full transcript')
      .replace(IN_PROGRESS_SUFFIX, RECOVERED_SUFFIX)
  )
}

/** A draft is named by the meeting's first words. That is no title: it is marked so a later summary names it. */
function untitledRecovery(text: string): string {
  const doc = parse(text)
  const { title, mode } = readMeetingFields(text)
  const transcript = text.split(/^## Full transcript$/m)[1]
  if (!doc || !title || !transcript || !titleTakenFromSpeech(title, mode ?? 'meeting', [{ text: transcript }]))
    return text
  const named = setMeetingField(setMeetingField(doc, 'title', '"Recovered meeting"'), 'title_from', 'speech')
  return serialize({ ...named, body: named.body.replace(/^#(?!#).*$/m, '# Recovered meeting') })
}

export function recoveredDraftIndexFields(text: string): { dateStr: string; title: string; mode: string } {
  const lines = text.split('\n')
  const dateLine = lines.find((l) => l.startsWith('date: '))
  const modeLine = lines.find((l) => l.startsWith('mode: '))
  const suffix = [IN_PROGRESS_SUFFIX, RECOVERED_SUFFIX].find((s) =>
    lines.some((l) => l.startsWith('# ') && l.endsWith(s))
  )
  const h1Line = suffix ? lines.find((l) => l.startsWith('# ') && l.endsWith(suffix)) : undefined
  const d = dateLine ? new Date(dateLine.slice('date: '.length)) : new Date()
  const dateStr = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
  const title = h1Line && suffix ? h1Line.slice(2, -suffix.length) : 'Recovered meeting'
  // mode is now written quoted (see saveDraftTranscript); strip the wrapping quotes so a
  // recovered meeting's index row shows the bare value, same as before that change.
  const mode = modeLine ? modeLine.slice('mode: '.length).replace(/^"|"$/g, '') : 'meeting'
  return { dateStr, title, mode }
}

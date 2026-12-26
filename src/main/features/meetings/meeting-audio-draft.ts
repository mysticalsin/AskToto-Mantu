import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import type { TranscriptLine } from '@shared/transcript-line'
import { safeMeetingBasename } from '../../meeting-path'
import { readMeetingText, recallRead, updateMeetingTranscript } from '../../recall'
import { getSettings } from '../../store'
import { writeSaved } from '../../transcripts'
import { draftSummaryFields } from './draft-transcript-document'
import { readLegacyTranscript } from './legacy-transcript'
import { isMeetingBasename } from './meeting-audio-launch'
import { parse, readMeetingFields, serialize, setMeetingField } from './meeting-document'
import { decodeStoredMeetingSpeech, rewriteStoredSpeechTranscript } from './meeting-speech'
import { formatTranscript } from './transcript-format'

const DRAFT_TYPE = 'meeting-transcript-draft'
const DRAFT_HEADING = /^## Transcript so far[ \t]*$/m
const SPEECH_FRAME = 'metis-speech-'

/**
 * Launch recovery for one meetings-folder basename. An autosave draft is read and written in place, under
 * `## Transcript so far`, and stays `type: meeting-transcript-draft`. A saved transcript still uses recall.
 * A symlink, a path, or a file that is not there is not opened. Nothing from the file is logged.
 */
export async function readCrashedMeetingFile(
  folder: string,
  file: string
): Promise<{ ok: true; lines: TranscriptLine[] } | { ok: false }> {
  const loaded = await loadMeetingFile(folder, file)
  if (loaded.kind === 'draft') {
    const lines = draftLines(loaded.text)
    return lines ? { ok: true, lines } : { ok: false }
  }
  if (loaded.kind !== 'saved') return { ok: false }
  const recalled = await recallRead(file)
  return recalled.ok && recalled.lines ? { ok: true, lines: recalled.lines } : { ok: false }
}

export async function writeCrashedMeetingFile(
  folder: string,
  file: string,
  lines: TranscriptLine[]
): Promise<boolean> {
  const loaded = await loadMeetingFile(folder, file)
  if (loaded.kind === 'saved') {
    const settings = { ...getSettings(), meetingsFolder: folder }
    return (await updateMeetingTranscript(settings, file, lines)).ok
  }
  if (loaded.kind !== 'draft') return false
  const next = withDraftTranscript(loaded.text, lines)
  if (!next) return false
  try {
    await writeSaved(join(folder, loaded.file), next, loaded.encrypted)
    return true
  } catch {
    return false
  }
}

type Loaded =
  | { kind: 'draft'; file: string; text: string; encrypted: boolean }
  | { kind: 'saved' }
  | { kind: 'closed' }

async function loadMeetingFile(folder: string, file: string): Promise<Loaded> {
  const safe = acceptedBasename(file)
  if (!folder || !safe) return { kind: 'closed' }
  const path = join(folder, safe)
  const st = await lstat(path).catch(() => null)
  if (!st || !st.isFile() || st.isSymbolicLink()) return { kind: 'closed' }
  const read = await readMeetingText(folder, safe).catch(() => null)
  if (!read || !read.ok) return { kind: 'closed' }
  if (readMeetingFields(read.text).type === DRAFT_TYPE) {
    return { kind: 'draft', file: safe, text: read.text, encrypted: read.encrypted }
  }
  return { kind: 'saved' }
}

function acceptedBasename(file: string): string | null {
  if (!isMeetingBasename(file)) return null
  const safe = safeMeetingBasename(file)
  return safe === file ? safe : null
}

function draftLines(text: string): TranscriptLine[] | null {
  if (readMeetingFields(text).type !== DRAFT_TYPE || !DRAFT_HEADING.test(text)) return null
  if (text.includes(SPEECH_FRAME)) {
    const decoded = decodeStoredMeetingSpeech(text)
    return decoded.ok && decoded.status === 'valid' ? decoded.lines : null
  }
  const started = Date.parse(readMeetingFields(text).date ?? '')
  const projected = text.replace(DRAFT_HEADING, '## Full transcript')
  return readLegacyTranscript(projected, Number.isNaN(started) ? undefined : started)
}

function withDraftTranscript(text: string, lines: TranscriptLine[]): string | null {
  if (readMeetingFields(text).type !== DRAFT_TYPE) return null
  const rendered = speechDraft(text, lines) ?? plainDraft(text, lines)
  if (!rendered) return null
  let next = rendered
  const doc = parse(next)
  const started = Date.parse(readMeetingFields(next).date ?? '')
  if (doc && !Number.isNaN(started)) {
    const summary = draftSummaryFields(lines, started)
    const withDuration = setMeetingField(doc, 'duration_min', String(summary.durMin))
    const participants = `[${summary.participants.join(', ')}]`
    next = serialize(setMeetingField(withDuration, 'participants', participants))
  }
  if (readMeetingFields(next).type !== DRAFT_TYPE || !DRAFT_HEADING.test(next)) return null
  if (text.includes(SPEECH_FRAME) && !next.includes(SPEECH_FRAME)) return null
  return next
}

function speechDraft(text: string, lines: TranscriptLine[]): string | null {
  if (!text.includes(SPEECH_FRAME)) return null
  try {
    const rewritten = rewriteStoredSpeechTranscript(text, lines)
    if (!rewritten) return null
    return text.includes('\r\n') ? rewritten.replaceAll('\n', '\r\n') : rewritten
  } catch {
    return null
  }
}

function plainDraft(text: string, lines: TranscriptLine[]): string | null {
  if (text.includes(SPEECH_FRAME)) return null
  const match = /^## Transcript so far[ \t]*\r?\n/m.exec(text)
  if (!match || match.index === undefined) return null
  const eol: '\n' | '\r\n' = text.includes('\r\n') ? '\r\n' : '\n'
  const rendered = (formatTranscript(lines) || '_No speech captured yet._').replaceAll('\n', eol)
  return `${text.slice(0, match.index + match[0].length)}${eol}${rendered}${eol}`
}

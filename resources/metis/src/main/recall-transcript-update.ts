/**
 * The one way to change the lines of a saved meeting from a value read earlier: a rename, the Teams name backfill and
 * the close-time label refinement all take it. The file is read again inside the meeting's lane and the change is
 * applied to those fresh lines, so a slow writer (the backfill waits on the network) can no longer put back lines a
 * faster one (a rename) already changed.
 */
import type { TranscriptLine } from '@shared/transcript-line'
import type { Settings } from '@shared/ipc'
import { recallRead, updateMeetingTranscript } from './recall'

/** The new lines for the freshly read ones, or null when nothing needs to change. Runs inside the lane: keep it quick. */
export type TranscriptTransform = (lines: TranscriptLine[]) => TranscriptLine[] | null

export interface TranscriptUpdateResult {
  ok: boolean
  error?: string
  /** True only when the transform returned lines and they were written. */
  changed: boolean
}

export async function updateMeetingTranscriptWith(
  settings: Settings,
  file: string,
  transform: TranscriptTransform
): Promise<TranscriptUpdateResult> {
  const read = await recallRead(file)
  if (!read.ok || !read.lines) return { ok: false, error: read.error || 'Meeting file not found.', changed: false }
  const next = transform(read.lines)
  if (!next) return { ok: true, changed: false }
  const written = await updateMeetingTranscript(settings, file, next)
  return { ...written, changed: written.ok }
}

/**
 * Which of the owner's own saved meetings stay out of published and asked-about content: flagged confidential, or
 * unreadable (fail closed). Split from publish.ts so the ask path can hand in what it already knows per file.
 */
import { join } from 'node:path'
import { hasMeetingFlag } from '../features/meetings/meeting-document'
import { getMeetingSpeechReadLimitBytes } from '../features/meetings/meeting-speech'
import { mapWithConcurrency } from '../infra/concurrency'
import { isClosedFile } from '../infra/storage/gateway'
import { storageAt } from '../infra/storage/meetings-storage'
import { decodeSavedMeetingAsync } from '../transcripts'

/** A caller's per-file answers. Only answers read from a decoded file are ever recorded. */
export interface FileFlags {
  lookup(file: string): boolean | undefined
  record(file: string, flagged: boolean): void
}

const READ_CONCURRENCY = 16

/** Whether a meeting is flagged confidential, by its own file. One that is gone, damaged or may not be read here counts
 *  as flagged. Null while the file gives no answer. */
export async function readMeetingFlag(folder: string, file: string, known?: FileFlags): Promise<boolean | null> {
  try {
    const maxBytes = getMeetingSpeechReadLimitBytes()
    const raw = await storageAt(folder).read(file, maxBytes ? { maxBytes } : {})
    if (raw.status !== 'ok') return raw.status === 'missing' || isClosedFile(raw) ? true : null
    const decoded = await decodeSavedMeetingAsync(raw.bytes, false, join(folder, file))
    if (!decoded.ok || !decoded.text) return true
    const flagged = hasMeetingFlag(decoded.text, 'confidential')
    known?.record(file, flagged)
    return flagged
  } catch {
    return true
  }
}

/** The names among `files` in `folder` that are flagged confidential or cannot be read. */
export async function readFlaggedFiles(folder: string, files: string[], known?: FileFlags): Promise<string[]> {
  const flags = await mapWithConcurrency(
    files,
    READ_CONCURRENCY,
    async (f) => known?.lookup(f) ?? (await readMeetingFlag(folder, f, known)) ?? true
  )
  return files.filter((_, i) => flags[i])
}

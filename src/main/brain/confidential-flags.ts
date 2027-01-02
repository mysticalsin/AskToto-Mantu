/**
 * Which of the owner's own saved meetings stay out of published and asked-about content: flagged confidential, or
 * unreadable (fail closed). Split from publish.ts so the ask path can hand in what it already knows per file.
 */
import { join } from 'node:path'
import { hasMeetingFlag } from '../features/meetings/meeting-document'
import { getMeetingSpeechReadLimitBytes } from '../features/meetings/meeting-speech'
import { mapWithConcurrency } from '../infra/concurrency'
import { readClassed } from '../infra/storage/background-download'
import { isClosedFile, type ReadResult } from '../infra/storage/gateway'
import { storageAt } from '../infra/storage/meetings-storage'
import { decodeSavedMeetingAsync } from '../transcripts'

/** A caller's per-file answers. Only answers read from a decoded file are ever recorded. */
export interface FileFlags {
  lookup(file: string): boolean | undefined
  record(file: string, flagged: boolean): void
}

const READ_CONCURRENCY = 16

interface FlagOptions {
  known?: FileFlags
  /** Believes a refusal at the second look only, and gives a file that does not answer the time of a download. Not while
   *  the whole disk or an earlier download hangs: every read is refused at once then. */
  download?: boolean
}

/** Anything else is silence: a slow disk, a check that takes long, a file that is only in the cloud. */
const hasAnswered = (read: ReadResult): boolean =>
  read.status === 'ok' || read.status === 'missing' || isClosedFile(read)

/** Whether a meeting is flagged confidential, by its own file. Null when the file does not say. */
export async function readMeetingFlag(
  folder: string,
  file: string,
  options: FlagOptions = {}
): Promise<boolean | null> {
  const text = await readOwnFile(folder, file, options)
  if (text === null) return null
  const flagged = hasMeetingFlag(text, 'confidential')
  options.known?.record(file, flagged)
  return flagged
}

/** The text of a saved meeting. Null when it is gone, damaged, may not be read here or gives no answer. */
export async function readOwnFile(
  folder: string,
  file: string,
  { download = false }: FlagOptions = {}
): Promise<string | null> {
  try {
    const maxBytes = getMeetingSpeechReadLimitBytes() || undefined
    const gateway = storageAt(folder)
    // Read here first: a file on this device waits for no download, and one that hangs would hide it.
    let raw = download ? await readClassed(gateway, file, 'ok', { maxBytes }) : await gateway.read(file, { maxBytes })
    if (download && !hasAnswered(raw)) raw = await readClassed(gateway, file, 'unknown', { first: true, maxBytes })
    if (raw.status !== 'ok') return null
    const decoded = await decodeSavedMeetingAsync(raw.bytes, false, join(folder, file))
    return (decoded.ok && decoded.text) || null
  } catch {
    return null
  }
}

/** The names among `files` in `folder` that are flagged confidential or cannot be read. */
export async function readFlaggedFiles(folder: string, files: string[], known?: FileFlags): Promise<string[]> {
  const flags = await mapWithConcurrency(
    files,
    READ_CONCURRENCY,
    async (f) => known?.lookup(f) ?? (await readMeetingFlag(folder, f, { known })) ?? true
  )
  return files.filter((_, i) => flags[i])
}

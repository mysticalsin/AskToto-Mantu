/**
 * Which of the owner's own saved meetings stay out of published and asked-about content: flagged confidential, or
 * unreadable (fail closed). Split from publish.ts so the ask path can hand in what it already knows per file.
 */
import { join } from 'node:path'
import { hasMeetingFlag } from '../features/meetings/meeting-document'
import { getMeetingSpeechReadLimitBytes } from '../features/meetings/meeting-speech'
import { mapWithConcurrency } from '../infra/concurrency'
import { storageAt } from '../infra/storage/meetings-storage'
import { decodeSavedMeetingAsync } from '../transcripts'

/** A caller's per-file answers. Only answers read from a decoded file are ever recorded. */
export interface FileFlags {
  lookup(file: string): boolean | undefined
  record(file: string, flagged: boolean): void
}

const READ_CONCURRENCY = 16

/** The names among `files` in `folder` that are flagged confidential or cannot be read. */
export async function readFlaggedFiles(folder: string, files: string[], known?: FileFlags): Promise<string[]> {
  const maxBytes = getMeetingSpeechReadLimitBytes()
  const readOpts = maxBytes ? { maxBytes } : {}
  const storage = storageAt(folder)
  const flags = await mapWithConcurrency(files, READ_CONCURRENCY, async (f) => {
    const before = known?.lookup(f)
    if (before !== undefined) return before
    try {
      const raw = await storage.read(f, readOpts)
      if (raw.status !== 'ok') return true
      const decoded = await decodeSavedMeetingAsync(raw.bytes, false, join(folder, f))
      const md = decoded.ok ? decoded.text : ''
      if (!md) return true
      const flagged = hasMeetingFlag(md, 'confidential')
      known?.record(f, flagged)
      return flagged
    } catch {
      return true
    }
  })
  return files.filter((_, i) => flags[i])
}

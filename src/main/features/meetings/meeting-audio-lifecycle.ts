import { basename } from 'node:path'

/**
 * The seam between the transcript save and delete paths (transcripts.ts, delete-propagation.ts) and the temporary
 * meeting audio (spool and careful pass). Nothing here knows how the audio is stored: the wiring binds one
 * implementation, and every function is a no-op until it does, so a build or a test with no spool behaves exactly as
 * it did before. No function throws and none returns content: audio housekeeping never fails a save or a delete.
 */
export interface MeetingAudioLifecycle {
  /** The meeting was durably saved as `file` (a basename): the spooled audio, if any, may now be improved and deleted. */
  saved(startedAt: number, file: string): Promise<void>
  /** The meeting was disregarded: its audio goes at once. */
  discarded(startedAt: number): Promise<void>
  /** A saved meeting was deleted: its audio and any running pass go with it. */
  deleted(file: string): Promise<void>
}

let bound: MeetingAudioLifecycle | null = null

export function bindMeetingAudioLifecycle(lifecycle: MeetingAudioLifecycle): () => void {
  bound = lifecycle
  return () => {
    if (bound === lifecycle) bound = null
  }
}

export async function meetingAudioSaved(startedAt: number, savedPath: string | undefined): Promise<void> {
  try {
    if (savedPath) await bound?.saved(startedAt, basename(savedPath))
  } catch {
    /* best effort */
  }
}

export async function meetingAudioDiscarded(startedAt: number): Promise<void> {
  try {
    await bound?.discarded(startedAt)
  } catch {
    /* best effort */
  }
}

export async function meetingAudioDeleted(file: string): Promise<void> {
  try {
    await bound?.deleted(file)
  } catch {
    /* best effort */
  }
}

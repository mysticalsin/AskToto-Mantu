/**
 * Speaker Intelligence (Phases A/B): best-effort backfill of resolved human names onto a saved
 * meeting's transcript lines, from the Microsoft Teams transcript of the SAME online meeting (when one
 * exists, see graph-transcript.ts's own doc comment for the tenant prerequisites). Runs fire-and-forget
 * right after a live meeting's normal save (IPC.saveTranscript); recall:backfillSpeakers has no screen yet, so a
 * first attempt that finds nothing is NOT retried from Review. The Teams transcript can take a few minutes to finish
 * processing after the meeting ends, so that first attempt often legitimately finds nothing yet.
 *
 * Every failure path degrades to a quiet, non-throwing result: a missing Graph permission, a meeting with
 * no Teams transcript, no text/time overlap, or being signed out must never surface as an error to the
 * user or touch the saved file. `named: 0` is a normal outcome, not a failure.
 *
 * Moved out of main/index.ts with its collaborators injected, so the sequence is testable on its own.
 */
import { applySpeakerNames, type VttEntry } from '@shared/transcript-align'
import type { Settings } from '@shared/ipc'
import type { TranscriptLine } from '@shared/transcript-line'
import type { SpeakerEnrollmentSnapshot, SpeakerId } from './speaker-id'

export interface SpeakerBackfillDeps {
  requireAuth(): boolean
  getSettings(): Settings
  safeMeetingBasename(file: string): string | null
  recallRead(file: string): Promise<{ ok: boolean; lines?: TranscriptLine[]; startedAt?: number; error?: string }>
  fetchTeamsTranscript(range: { startedAt: number; endedAt: number }): Promise<{ entries: VttEntry[] } | null>
  operatorName(): string | undefined
  /** Re-reads the saved lines inside the meeting's lane and writes what `transform` returns (null: write nothing). */
  updateTranscript(
    settings: Settings,
    file: string,
    transform: (lines: TranscriptLine[]) => TranscriptLine[] | null
  ): Promise<{ ok: boolean; error?: string }>
  /** The saved meeting's path in the meetings folder. */
  meetingPath(settings: Settings, file: string): string
  /** Queue the brain's extraction of one saved meeting. */
  enqueueIngest(path: string, options: { force: boolean; reingest: boolean }): Promise<unknown>
  /** True while speaker identification is on (applies the privacy policy on the way). */
  speakerEnabled(): boolean
  /** The speaker identifier, built on first use. */
  speakerId(): SpeakerId
  /** The speaker identifier only if it already exists. */
  existingSpeakerId(): SpeakerId | null
  audit(event: 'transcript.speakers_backfilled', data: Record<string, number>): void
  warn(message: string, error: unknown): void
  logFailure(error: unknown): void
}

export function createSpeakerBackfill(
  deps: SpeakerBackfillDeps
): (file: string, snapshot?: SpeakerEnrollmentSnapshot) => Promise<{ ok: boolean; named?: number; error?: string }> {
  return async (file, snapshot) => {
    try {
      const settings = deps.getSettings()
      // Skip for now never calls Microsoft. The guard stays in this module after the move out of index.ts.
      if (settings.microsoftAuth === 'skipped') return { ok: false, error: 'Sign in to enable' }
      if (!deps.requireAuth()) return { ok: false, error: 'Sign in with your Mantu account first.' }
      const safeName = deps.safeMeetingBasename(file)
      if (!safeName) return { ok: false, error: 'Invalid meeting file name.' }
      const read = await deps.recallRead(safeName)
      if (!read.ok || !read.lines) return { ok: false, error: read.error || 'Meeting file not found.' }
      if (!read.startedAt) return { ok: false, error: 'This meeting has no recorded start time.' }

      const endedAt = read.lines.length ? read.lines[read.lines.length - 1].t : read.startedAt
      const fetched = await deps.fetchTeamsTranscript({ startedAt: read.startedAt, endedAt })
      if (!fetched) return { ok: true, named: 0 } // no Teams transcript available yet: quiet no-op

      const options = { operatorName: deps.operatorName() }
      if (applySpeakerNames(read.lines, fetched.entries, options).named === 0) return { ok: true, named: 0 }

      // The fetch above can take a while, so the names are applied to the lines as they are when the write happens
      // (a rename made meanwhile stays), not to the ones read before it.
      let named = 0
      const result = await deps.updateTranscript(settings, safeName, (current) => {
        const applied = applySpeakerNames(current, fetched.entries, options)
        named = applied.named
        return named === 0 ? null : applied.lines
      })
      if (!result.ok) return { ok: false, error: result.error }
      if (named === 0) return { ok: true, named: 0 }

      // A name resolved from the meeting's own transcript labels the saved lines and nothing else: it never becomes a
      // voiceprint of that person.
      deps.audit('transcript.speakers_backfilled', { named })
      // Re-run extraction now that the saved transcript names real speakers: the brain prompt already
      // attributes commitments to "you"/"them"/a name when the speaker is clear (see shared/brain.ts).
      await deps.enqueueIngest(deps.meetingPath(settings, safeName), { force: true, reingest: true })
      return { ok: true, named }
    } catch (e) {
      deps.logFailure(e)
      return { ok: false, error: 'Could not backfill speaker names.' }
    } finally {
      // The one-shot token is consumed on every path; nothing is ever enrolled from it.
      if (snapshot) {
        try {
          deps.existingSpeakerId()?.enrollFromSnapshot(snapshot, [])
        } catch (error) {
          deps.warn('snapshot cleanup failed', error)
        }
      }
    }
  }
}

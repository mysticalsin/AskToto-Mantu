import { estimateNoteTakingMinutes, wordsFromTexts } from '@shared/time-saved-events'
import type { SaveNote } from '@shared/ipc'
import { scheduleRebuild } from './graphify'
import { auditLog } from './logger'
import { getSettings } from './store'
import { appendTimeSavedEvent } from './time-saved-log'
import { saveNote } from './transcripts'

/**
 * The one save-note path: writes the note, audits it (mode only, never content), credits the time saved and schedules
 * the brain rebuild. Both the `note:save` handler and the CAP-28 `artifacts:saveAnswerNote` channel call this, after
 * their own window and sign-in gates, so the two can never drift apart. `encrypted` is the setting the file was written
 * under (one snapshot), so a caller never reads ciphertext as text.
 */
export async function saveNoteWithEffects(n: SaveNote): Promise<{ path: string; encrypted: boolean }> {
  const settings = getSettings()
  const path = await saveNote(settings, n)
  auditLog('note.saved', { mode: n.mode })
  const mins = estimateNoteTakingMinutes(wordsFromTexts(n.question, n.answer))
  if (mins > 0) appendTimeSavedEvent({ kind: 'note-taking', estimatedMinutes: mins, ids: { note: path } })
  void scheduleRebuild()
  return { path, encrypted: settings.encryptTranscripts === true }
}

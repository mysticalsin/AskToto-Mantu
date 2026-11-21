import type { SpeakerRememberBlocked, SpeakerRenameResult } from '@shared/speaker-identity-ipc'

/** Every string the speaker rename popover and the Speakers settings show. The only place these are defined. */
export const SPEAKER_COPY = {
  chipTooltip: 'Rename this speaker',
  ownerChipTooltip: 'Not you? Change who this is',
  thisIsMe: 'This is me',
  thisIsMeDone: 'Marked as you.',
  notMe: 'Not me',
  notMeDone: 'Marked as another speaker.',
  ownerFallback: 'You',
  popoverTitle: 'Who is this?',
  inputPlaceholder: 'Type a name',
  inputLabel: 'Speaker name',
  suggestionsHeader: 'From the invite',
  rememberLabel: 'Remember this voice on this computer',
  consent:
    'Métis will save only this voice, on this computer only. It is encrypted, never uploaded, and you can delete it any time in Settings.',
  savedNeedsSaving:
    'To remember a voice from a saved meeting, turn on Save voiceprints in Settings before the meeting starts.',
  savingLocked: 'Your organisation has turned off saving voices, so a voice cannot be remembered.',
  save: 'Save',
  saving: 'Saving',
  cancel: 'Cancel',
  close: 'Close',
  failed: 'Could not rename this speaker. Try again.',
  unknownSpeaker: 'This speaker is no longer in the meeting.',
  settingsTitle: 'Speakers',
  voicesTitle: 'Saved voices',
  voicesLoading: 'Loading saved voices',
  voicesUnavailable: 'Saved voices are not available right now.',
  deleteRow: 'Delete',
  deleteConfirm: 'Delete this voice?',
  deleteConfirmYes: 'Yes, delete',
  forgetAll: 'Forget all voices',
  forgetAllConfirm: 'Delete every saved voice?',
  forgetAllConfirmYes: 'Yes, delete all',
  emptyVoices: 'No saved voices yet. Rename a speaker in a meeting and tick Remember this voice.',
  samples: (n: number): string => `${n} ${n === 1 ? 'sample' : 'samples'}`
} as const

const RENAMED = 'Renamed in this meeting.'
const REMEMBER_NOTES: Record<SpeakerRememberBlocked, string> = {
  'need-more-speech': 'Renamed. Not enough speech yet to remember this voice.',
  'no-voice-data': 'Renamed. This meeting has no saved voice data, so the voice was not remembered.',
  'saving-off': 'Renamed. Saving voices is off, so the voice was not remembered.'
}

/** The note shown after a rename the app accepted. */
export function renameNote(result: Extract<SpeakerRenameResult, { ok: true }>): string {
  if (result.remembered) return 'Renamed. Métis will recognise this voice next time.'
  return result.rememberBlocked ? REMEMBER_NOTES[result.rememberBlocked] : RENAMED
}

/** The note shown when the app refused or could not do the rename. */
export function renameFailureNote(result: Extract<SpeakerRenameResult, { ok: false }>): string {
  return result.reason === 'unknown-speaker' ? SPEAKER_COPY.unknownSpeaker : SPEAKER_COPY.failed
}

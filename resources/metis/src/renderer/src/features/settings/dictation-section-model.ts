/**
 * dictation-section-model.ts: the words and small decisions of Settings > Speech > Dictation, kept out of the component
 * so one pure test can read them together. Every sentence says what is wrong and what to do about it, and none uses a
 * dash. Nothing here reads speech, a transcript or a field: the status it is given carries fixed enums and fixed copy.
 */
import { dictationBrokerConfigured } from '@shared/dictation-broker'
import type { DictationShortcut } from '@shared/dictation-status'
import type { PermissionStatus } from '@shared/screen-permission'
import type { VoiceChordToken } from '@shared/voice/chord-tokens'
import { canonicalChord } from '@shared/voice/chord-recorder'

export const DICTATION_COPY = {
  title: 'Dictation',
  desc: 'Hold the shortcut in any app, speak, then let go. Métis types your words where your cursor is.',
  toggleLabel: 'Use dictation',
  toggleDesc:
    'Hold the shortcut, speak, and let go. Your words are recognized with cloud speech and typed into the field you were in.',
  handyDesc:
    'Hold the shortcut, speak, and let go. Handy writes the words on this computer, then Métis types them where your cursor is.',
  brokerMissing: 'Cloud speech is not set up, so dictation cannot hear you.',
  preview: 'Off until you turn it on.',
  managed: "Your organization sets this. You can't change it here.",
  cloudOnly: 'Your organization requires cloud speech. Dictation uses on-device speech.',
  chordLabel: 'Dictation',
  chordHint: 'Hold the shortcut, speak, then let go.',
  clash: 'This is the same shortcut as hold to talk, so dictation is off. Choose a different one.',
  languageLabel: 'Language',
  languageDesc: 'Auto picks the language from what you say. Choose one if Auto gets it wrong.',
  toggleModeLabel: 'Press once to start, again to stop',
  toggleModeDesc:
    'Instead of holding the shortcut, press it once to start and press it again to stop. Off by default.',
  keepWarmLabel: 'Keep the microphone ready for a few seconds',
  keepWarmDesc:
    'Starts the next dictation without losing your first word. The microphone stays open for a few seconds after each one, and your computer shows its microphone indicator meanwhile. Off by default.',
  soundsLabel: 'Play a sound when dictation starts and stops',
  soundsDesc:
    'A short, quiet tone tells you when to speak and when Métis has stopped listening. Turning off Interface sounds in Speech silences it too.',
  rememberLabel: 'Remember what I dictate on this computer',
  rememberDesc:
    'Keeps recovery drafts and learns the corrections you make, so dictation gets your words right. Stored encrypted on this computer. Off by default.',
  insertLabel: 'When a field will not take typing',
  insertAuto: 'Paste, then put my clipboard back',
  insertType: 'Keep my words, do not paste',
  insertDescMac:
    'Most fields take typing directly. For the few that do not, Métis can paste instead and restore what you had copied, but only if nothing else changed the clipboard.',
  accessibilityWhy:
    'Métis needs Accessibility to type into other apps. If dictation says it cannot type, turn Métis on there.',
  accessibilityOn: 'Accessibility is on, so Métis can type into other apps.',
  accessibilityButton: 'Open Accessibility settings',
  testLabel: 'Try it here',
  testButton: 'Test dictation',
  testHint: (chord: string): string => `Click the box, hold ${chord}, say a sentence, then let go. Your words appear in the box.`,
  testPlaceholder: 'Your dictated words appear here',
  testBlockedPlaceholder: 'Nothing can be dictated here right now.',
  micWhy: 'Dictation listens only while you hold the shortcut. Métis needs your microphone to hear you.'
} as const

export type DictationNoticeKind = 'paused' | 'unavailable' | 'stopped'

/** One sentence for a shortcut that cannot do anything right now, or null when it can (or dictation is off). */
export function dictationShortcutNotice(shortcut: DictationShortcut | undefined): string | null {
  switch (shortcut) {
    case 'paused':
      return 'Dictation is paused until you sign in to Métis or unlock your screen.'
    case 'unavailable':
      return "Dictation isn't available on this computer yet."
    case 'stopped':
      return 'The dictation shortcut stopped working, so restart Métis to bring it back.'
    default:
      return null
  }
}

export type DictationTestBlock = 'microphone' | 'broker' | 'cloud' | 'managed' | 'off' | null

export { dictationBrokerConfigured }

/** The test box only invites a real try when dictation can hear this computer. */
export function dictationTestHint(chord: string, block: DictationTestBlock): string {
  switch (block) {
    case 'microphone':
      return 'No microphone was found, so this test cannot hear you.'
    case 'broker':
      return 'Cloud speech is not set up, so this test cannot hear you.'
    case 'cloud':
      return 'Your organization requires cloud speech, so this test stays off.'
    case 'managed':
      return "Your organization sets this, so this test stays off."
    case 'off':
      return 'Turn on Use dictation above. This test stays off until then.'
    default:
      return DICTATION_COPY.testHint(chord)
  }
}

/** What the live line under the test box says while a dictation is in progress. Null at rest. */
export function dictationLiveLine(state: string | undefined, message: string | null | undefined): string | null {
  switch (state) {
    case 'starting':
      return 'Getting ready'
    case 'listening':
      return 'Listening. Let go when you are done.'
    case 'thinking':
      return 'Writing it out'
    case 'inserting':
      return 'Typing'
    case 'done':
      return 'Done'
    case 'failed':
      return message ?? 'Dictation did not finish. Try again.'
    default:
      return null
  }
}

/** The same set of keys: one hold can never mean two things (resolveDictationChordMask switches dictation off). */
export function chordsClash(a: readonly VoiceChordToken[], b: readonly VoiceChordToken[]): boolean {
  return canonicalChord(a).join() === canonicalChord(b).join()
}

/** Language tags the Settings list offers. `auto` detects per utterance; a tag pins it (G25). */
export const DICTATION_LANGUAGE_CHOICES: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'auto', label: 'Auto' },
  { value: 'en', label: 'English' },
  { value: 'fr', label: 'French' },
  { value: 'es', label: 'Spanish' },
  { value: 'pt', label: 'Portuguese' },
  { value: 'de', label: 'German' },
  { value: 'it', label: 'Italian' },
  { value: 'ja', label: 'Japanese' },
  { value: 'zh', label: 'Chinese' },
  { value: 'th', label: 'Thai' },
  { value: 'ko', label: 'Korean' }
]

/** The Accessibility card: whether macOS already lets Métis type into other apps, and what to tell the person. */
export function accessibilityCardView(status: PermissionStatus | undefined): { allowed: boolean; text: string } {
  return status === 'granted'
    ? { allowed: true, text: DICTATION_COPY.accessibilityOn }
    : { allowed: false, text: DICTATION_COPY.accessibilityWhy }
}

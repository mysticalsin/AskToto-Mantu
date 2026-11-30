import { detectLanguages } from '@shared/lang-id'
import { appleSpeechLocale } from './apple-speech'
import {
  meetingLanguageState,
  observeMeetingLanguage,
  type MeetingLanguageState
} from '@shared/meeting-language-adaptation'

let state: MeetingLanguageState = meetingLanguageState(null)

/** A new Listen must not inherit the previous meeting's language. */
export function resetAppleSpeechLanguage(): void {
  state = meetingLanguageState(null)
}

function explicit(settingsLanguage: string | undefined): boolean {
  return !!settingsLanguage && settingsLanguage !== 'auto'
}

/**
 * Locale for this Apple Speech window. An explicit Settings language wins.
 * Auto uses the follower, or the system locale until two windows agree.
 */
export function appleSpeechLocaleForWindow(settingsLanguage: string | undefined): string | undefined {
  if (explicit(settingsLanguage)) return appleSpeechLocale(settingsLanguage)
  return state.language ? appleSpeechLocale(state.language) : undefined
}

/** Advance the auto follower from the transcript just produced. Explicit settings are left alone. */
export function noteAppleSpeechTranscript(settingsLanguage: string | undefined, text: string): void {
  if (explicit(settingsLanguage) || !text.trim()) return
  const found = detectLanguages(text)
  const detected =
    found.mixed && state.language
      ? (found.langs.find((lang) => lang !== state.language) ?? found.primary)
      : found.primary
  state = observeMeetingLanguage(state, { detected, mixed: found.mixed }).state
}

/**
 * Spoken-language follower for a live or imported meeting.
 *
 * Two confirming windows lock the language, and two confirming windows of a
 * different language move it. One sentence does not. A bilingual window is one
 * of those confirmations, not an immediate flip. An uncertain window keeps the
 * last good language and keeps any switch that was already in progress.
 */
export const MEETING_LANGUAGE_SWITCH_AFTER = 2

export interface MeetingLanguageState {
  /** Last good language. Null until the first lock. */
  language: string | null
  pending: { language: string; count: number } | null
}

export function meetingLanguageState(language: string | null = null): MeetingLanguageState {
  return { language, pending: null }
}

export interface MeetingLanguageObservation {
  /** Null when language-id is unsure or the window is too thin to trust. */
  detected: string | null
  /**
   * The window confidently contains more than one language. Counts as one step
   * toward `detected` (the caller passes the language that is not the current
   * pin). It does not skip the confirmation count.
   */
  mixed?: boolean
}

export function observeMeetingLanguage(
  state: MeetingLanguageState,
  observation: MeetingLanguageObservation,
  switchAfter: number = MEETING_LANGUAGE_SWITCH_AFTER
): { state: MeetingLanguageState; changed: boolean } {
  const detected = observation.detected
  if (!detected) return { state, changed: false }

  if (state.language === null || detected !== state.language) {
    const count = state.pending?.language === detected ? state.pending.count + 1 : 1
    if (count >= switchAfter) {
      return { state: { language: detected, pending: null }, changed: state.language !== detected }
    }
    return { state: { language: state.language, pending: { language: detected, count } }, changed: false }
  }

  if (state.pending === null) return { state, changed: false }
  return { state: { language: state.language, pending: null }, changed: false }
}

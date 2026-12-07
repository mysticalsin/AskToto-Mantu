/**
 * Name-confirmation lifecycle. Automatic matching may suggest or confirm. A manual correction is
 * terminal: later display-name and address clues do not replace it.
 *
 * `confirmed` requires both a display-name clue and an independent address. An address is
 * independent only when a different speaker says it, at most ADDRESS_TURN_WINDOW turns and
 * ADDRESS_TIME_WINDOW_MS milliseconds earlier, the addressed speaker is the next one to talk,
 * and the words are the full given name, the given name plus the family name, or the whole
 * display name. One later word, such as a surname on its own, stays a suggestion.
 */
import {
  ADDRESS_TIME_WINDOW_MS,
  ADDRESS_TURN_WINDOW,
  isSpokenNameToken,
  nameAgreement,
  type SpokenAddress
} from './speaker-name-clues'

export { ADDRESS_TIME_WINDOW_MS, ADDRESS_TURN_WINDOW }

export const SPEAKER_NAME_LIFECYCLE = ['unknown', 'suggested', 'confirmed', 'corrected-by-user'] as const
export type SpeakerNameLifecycle = (typeof SPEAKER_NAME_LIFECYCLE)[number]

export type AddressCandidate = SpokenAddress

export type SpeakerNameEvent =
  | { type: 'observe'; displayName: boolean; independentAddress: boolean }
  | { type: 'correct' }

export function transitionSpeakerName(state: SpeakerNameLifecycle, event: SpeakerNameEvent): SpeakerNameLifecycle {
  if (state === 'corrected-by-user') return state
  if (event.type === 'correct') return 'corrected-by-user'
  if (state === 'confirmed') return 'confirmed'
  if (event.type === 'observe' && event.displayName && event.independentAddress) return 'confirmed'
  if (event.type === 'observe' && event.displayName) return 'suggested'
  return state
}

export function lifecycleFromLine(line: { nameState?: string | undefined }): SpeakerNameLifecycle {
  if (line.nameState === 'corrected-by-user') return 'corrected-by-user'
  if (line.nameState === 'confirmed') return 'confirmed'
  if (line.nameState === 'suggestion') return 'suggested'
  return 'unknown'
}

export function persistedNameState(
  state: SpeakerNameLifecycle
): 'suggestion' | 'confirmed' | 'corrected-by-user' | undefined {
  if (state === 'suggested') return 'suggestion'
  if (state === 'confirmed') return 'confirmed'
  if (state === 'corrected-by-user') return 'corrected-by-user'
  return undefined
}

/** A saved suggestion whose name no longer matches the Teams cue was edited by hand. */
export function suggestionNameWasReplaced(existingName: string, matchedName: string): boolean {
  const normalize = (name: string) => name.trim().toLowerCase().split(/\s+/).filter(Boolean).join(' ')
  const existing = normalize(existingName)
  const matched = normalize(matchedName)
  return existing.length > 0 && matched.length > 0 && existing !== matched
}

export function correctSpeakerName<T extends { name?: string }>(
  line: T,
  name: string
): T & { name: string; nameState: 'corrected-by-user' } {
  const trimmed = name.trim()
  if (!trimmed) return line as T & { name: string; nameState: 'corrected-by-user' }
  return { ...line, name: trimmed, nameState: 'corrected-by-user' }
}

/** Guard for the address half of confirmation. A display name alone never passes. */
export function addressIsIndependent(
  displayName: string,
  addresseeKey: string,
  candidates: readonly AddressCandidate[]
): boolean {
  if (!displayName.trim() || !addresseeKey) return false
  for (const candidate of candidates) {
    if (candidate.speakerKey === addresseeKey) continue
    if (candidate.turnsAway < 1 || candidate.turnsAway > ADDRESS_TURN_WINDOW) continue
    if (candidate.elapsedMs < 0 || candidate.elapsedMs > ADDRESS_TIME_WINDOW_MS) continue
    if (candidate.nextSpeakerKey !== addresseeKey) continue
    if (candidate.tokens.length === 0 || candidate.tokens.some((token) => !isSpokenNameToken(token))) continue
    const agreement = nameAgreement(displayName, candidate.tokens)
    if (agreement === 'full' || agreement === 'given' || agreement === 'given-and-family') return true
  }
  return false
}

import type { PackageProfile } from '@shared/package-profile'

/**
 * Whether the live recording path may start a second ASR host beside the one already decoding.
 *
 * Whisper's opening auto-language probe is the only consumer of a companion Parakeet decode, and
 * only until a language pins. After that pin, and for every other live engine, a companion host
 * is unused work on the hot path. Lean packages ship one engine and never load the other.
 */
export function mayDispatchCompanionAsrHost(input: {
  profile: PackageProfile
  liveEngine: string
  languagePinned: boolean
}): boolean {
  if (input.profile === 'lean') return false
  if (input.languagePinned) return false
  return input.liveEngine === 'whisper'
}

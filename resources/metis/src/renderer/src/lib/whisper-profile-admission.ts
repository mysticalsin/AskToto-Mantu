import { METIS_PACKAGE_PROFILE, type PackageProfile } from '@shared/package-profile'

export type ListenEngineName = 'whisper' | 'parakeet' | 'apple' | 'cloud'

export function ensureWhisperWorkerProfile(profile: PackageProfile = METIS_PACKAGE_PROFILE): void {
  if (profile === 'lean') throw new Error('The optional Whisper runtime is not configured for this package.')
}

/**
 * Lean packages do not ship the optional Whisper worker. A Whisper selection, including the
 * high-memory fresh default, starts on the packaged Parakeet (sherpa) engine instead of throwing.
 */
export function packagedListenEngine(
  engine: ListenEngineName,
  profile: PackageProfile = METIS_PACKAGE_PROFILE
): { engine: ListenEngineName } {
  if (engine === 'whisper' && profile === 'lean') return { engine: 'parakeet' }
  return { engine }
}

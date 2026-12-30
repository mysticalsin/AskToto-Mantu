/**
 * Cross-process recovery contract for a profile whose existing encryption key cannot be unwrapped.
 *
 * Electron IPC preserves an Error message but not a reliable custom Error subclass, so the renderer
 * must only offer the archive-and-retry action for this exact, intentionally stable prefix. Do not
 * widen this into keyword matching: an ordinary write or credential-store error must never suggest
 * changing a user's encrypted profile.
 */
export const ENCRYPTED_PROFILE_RECOVERY_ERROR_PREFIX = 'Métis could not unlock the existing encrypted profile.'

/**
 * Why a recovery does not begin on a Mac: the key of the profile may only be out of reach for this run. Shown to the
 * person as it is, because nothing was moved.
 */
export const PROFILE_KEY_OUT_OF_REACH = {
  silent:
    'The keychain of this Mac does not answer, and the key of your profile may still be in it. Unlock the keychain or restart this Mac, then open Métis again. Nothing was changed.',
  back: 'The keychain of this Mac answers again and still holds the key of your profile. Quit Métis and open it again to get everything back. Nothing was changed.'
} as const

/** What Electron puts before the sentence that main threw: the channel, then the name of the error. */
const IPC_INVOKE_WRAPPER = /^Error invoking remote method '[^']*': (?:\w+: )?/

export function isEncryptedProfileRecoveryMessage(message: string): boolean {
  return message.replace(IPC_INVOKE_WRAPPER, '').startsWith(ENCRYPTED_PROFILE_RECOVERY_ERROR_PREFIX)
}

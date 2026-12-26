import type { PublicSettings } from '@shared/ipc'
import type { ConfirmActionInput } from '../../../lib/navigation-guard'
import { dustDisconnectPatch } from '../dust-disconnect'
import { DUST_DISCONNECT_CONFIRMATION } from '../settings-confirmations'

export type DustSignOutResult =
  | { ok: true; cancelled?: false }
  | { ok: false; cancelled: true }
  | { ok: false; cancelled?: false; error: string }

const UNCHANGED = "Métis couldn't disconnect Dust. Your connection is unchanged. Try again."
const KEY_LEFT = "Métis signed out of Dust but couldn't remove the saved key. Sign out again."

/** Settings first, saved key last. A failed settings write leaves the key where it is. */
export async function signOutDust(input: {
  settings: PublicSettings
  patch: (next: Partial<PublicSettings>) => Promise<unknown> | void
  clearKey: (provider: 'dust') => Promise<void>
  confirm: (action: ConfirmActionInput) => Promise<boolean>
  onAccepted?: () => void
}): Promise<DustSignOutResult> {
  let accepted = false
  try {
    accepted = await input.confirm(DUST_DISCONNECT_CONFIRMATION)
  } catch {
    return { ok: false, error: UNCHANGED }
  }
  if (!accepted) return { ok: false, cancelled: true }
  input.onAccepted?.()
  try {
    await input.patch(dustDisconnectPatch(input.settings))
  } catch {
    return { ok: false, error: UNCHANGED }
  }
  try {
    await input.clearKey('dust')
  } catch {
    return { ok: false, error: KEY_LEFT }
  }
  return { ok: true }
}

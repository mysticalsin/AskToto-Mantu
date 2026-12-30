import { dialog, type BrowserWindow } from 'electron'
import { PROFILE_KEY_OUT_OF_REACH } from '@shared/encrypted-profile-recovery'
import type { ProfileRecoveryResult } from '@shared/ipc'
import { setAsideSealedMemos } from '../profile-recovery-files'
import { masterKeyOutOfReach } from '../secrets'
import { archiveEncryptedProfile, type EncryptedProfileArchive } from '../store'
import { forgetPartitionLedger } from './memory-partition-wiring'
import { renewOwnerKeySalt } from './owner-session-authority'

/**
 * "Create new local profile", for a profile whose key is gone. What the page gets back when nothing is to be moved:
 * the key may still be there, or the person said no. Null after a yes.
 */
export async function askForProfileRecovery(win: BrowserWindow | null): Promise<ProfileRecoveryResult | null> {
  const outOfReach = masterKeyOutOfReach()
  if (outOfReach) return { ok: false, error: PROFILE_KEY_OUT_OF_REACH[outOfReach] }
  const question = {
    type: 'warning' as const,
    title: 'Create a new local profile?',
    message: 'Métis cannot unlock your existing encrypted profile.',
    detail: [
      'Everything that only the old key opens moves into a hidden recovery folder inside the Métis data folder: settings, API keys, the sign-in, chats, assistants, memory, saved voices and unfinished recordings. Saved voice memos are set aside too. Nothing is deleted.',
      'Métis then starts empty, and you sign in again. Your saved meetings stay where they are, but encrypted ones stay closed until the old key is back. If Keychain access is restored later, the files can be put back to recover the old profile.'
    ].join('\n\n'),
    buttons: ['Create new local profile', 'Cancel'],
    defaultId: 1,
    cancelId: 1
  }
  const { response } = win ? await dialog.showMessageBox(win, question) : await dialog.showMessageBox(question)
  return response === 0 ? null : { ok: false, canceled: true }
}

/**
 * Sets the locked profile aside, whole, and starts the identity of the new one: what this run still knows of the old
 * identity goes too, so the next sign-in takes the meetings over as after a reinstall.
 */
export async function setLockedProfileAside(): Promise<EncryptedProfileArchive> {
  const archive = await setAsideSealedMemos(archiveEncryptedProfile())
  await renewOwnerKeySalt()
  await forgetPartitionLedger()
  return archive
}

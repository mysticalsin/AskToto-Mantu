import { whenMeetingOver } from '../infra/scheduler/meeting-quiet'
import { mainLog } from '../logger'
import { credentialLifecycle } from './credential-lifecycle-wiring'
import { showOverlayMessageBox } from './overlay-native-dialog'
import { openEarlierOwnerKey, type EarlierOwnerKey } from './owner-session-authority'

async function ask(): Promise<EarlierOwnerKey> {
  const result = await openEarlierOwnerKey(async () => {
    await whenMeetingOver()
    const { response } = await showOverlayMessageBox({
      type: 'info',
      message: 'Your saved chats, memory and personal settings are still locked',
      detail: [
        "An earlier version of Métis locked them with your Mac's keychain. If you continue, macOS asks for the password you log in to this Mac with, twice in a row: the second time does not mean it was wrong. Métis never sees that password, and the next starts do not ask for it.",
        'If you choose Later, they stay locked, changes to your personal settings are not saved, and Métis asks again the next time it starts.'
      ].join('\n\n'),
      buttons: ['Continue', 'Later'],
      defaultId: 0,
      cancelId: 1
    })
    // A meeting can begin while the question is open: the one of macOS must not cover it either.
    if (response === 0) await whenMeetingOver()
    return response === 0
  })
  if (result !== 'none') mainLog.info(`[owner-key] key of an earlier version: ${result}`)
  // Whoever signed in while the key was locked could not be compared with the owner before them.
  if (result === 'opened') await credentialLifecycle.onSignedIn(() => undefined)
  return result
}

let asked: Promise<EarlierOwnerKey> | null = null

/**
 * On a Mac, Métis 2.21 locked the key of a person's saved chats, memory and personal settings with an entry of the
 * login Keychain, and macOS asks for the login password before another build may open that entry. The person hears why
 * first, with the window on screen and no meeting listening. After one yes the key is under the app's own master key,
 * for good. There is one question per run: whoever needs its answer waits for the same one.
 */
export function askForEarlierOwnerKey(): Promise<EarlierOwnerKey> {
  asked ??= ask()
  return asked
}

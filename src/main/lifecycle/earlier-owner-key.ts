import { whenMeetingOver } from '../infra/scheduler/meeting-quiet'
import { mainLog } from '../logger'
import { showOverlayMessageBox } from './overlay-native-dialog'
import { openEarlierOwnerKey } from './owner-session-authority'

/**
 * On a Mac, Métis 2.21 locked the key of a person's saved chats and memory with an entry of the login Keychain, and
 * macOS asks for the login password before another build may open that entry. The person hears why first, with the
 * window on screen and no meeting listening. After one yes the key is under the app's own master key, for good.
 */
export async function askForEarlierOwnerKey(): Promise<void> {
  const result = await openEarlierOwnerKey(async () => {
    await whenMeetingOver()
    const { response } = await showOverlayMessageBox({
      type: 'info',
      message: 'Your saved chats and memory are still locked',
      detail: [
        "An earlier version of Métis locked them with your Mac's keychain. If you continue, macOS asks for the password you log in to this Mac with. Métis never sees that password, and this happens only once.",
        'If you choose Later, they stay locked and Métis asks again the next time it starts.'
      ].join('\n\n'),
      buttons: ['Continue', 'Later'],
      defaultId: 0,
      cancelId: 1
    })
    return response === 0
  })
  if (result !== 'none') mainLog.info(`[owner-key] key of an earlier version: ${result}`)
}

import type { IpcRenderer } from 'electron'
import { IPC } from '../shared/ipc'
import type { MailDraftResult } from '../shared/mail-draft'

/**
 * `window.toto.openMailDraft` (005): opens the user's default mail app on a ready message. Main never cuts the text: it uses
 * mailto: URL and copies the full text when it had to cut; nothing is ever sent from here.
 */
export function createMailDraftPreloadApi(ipc: Pick<IpcRenderer, 'invoke'>): {
  openMailDraft(input: { subject: string; body: string }): Promise<MailDraftResult>
} {
  return {
    openMailDraft: (input) => ipc.invoke(IPC.openMailDraft, input)
  }
}

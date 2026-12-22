import { dialog, type BrowserWindow } from 'electron'
import type { Settings } from '@shared/ipc'
import { brainDir } from '../brain/brain-root'
import { purgeOkfMirror } from '../brain/okf-mirror'
import { removeWiki } from '../brain/publish'
import { mainLog } from '../logger'

export async function confirmPublishBrainPagesConsent(win: BrowserWindow | null): Promise<boolean> {
  const dialogOpts = {
    type: 'warning' as const,
    title: 'Publish meeting intelligence?',
    message: 'This publishes readable meeting intelligence to your OneDrive folder.',
    detail:
      'Plain-text account/people/deal pages and meeting note cards will be written to your meetings folder (wiki/ and the Second-Brain folder) so Dust and other tools can read them, even though transcript encryption stays on. Pages about people can include email addresses. Meetings flagged confidential are excluded. Turning publishing off removes the generated pages. Your own notes stay, except notes saved inside the wiki/ folder.',
    buttons: ['Publish', 'Cancel'],
    defaultId: 1,
    cancelId: 1
  }
  const { response } = win ? await dialog.showMessageBox(win, dialogOpts) : await dialog.showMessageBox(dialogOpts)
  return response === 0
}

export async function confirmEncryptWithPublishedWikiConsent(win: BrowserWindow | null): Promise<boolean> {
  const dialogOpts = {
    type: 'warning' as const,
    title: 'Keep publishing meeting intelligence?',
    message: 'Encrypting transcripts does not encrypt your published wiki.',
    detail:
      'Publish meeting intelligence is on, so plain-text account/people/deal pages and meeting note cards stay in your meetings folder (wiki/ and the Second-Brain folder) and keep being rewritten there in plain text, outside the at-rest encryption you are turning on. Pages about people can include email addresses. Meetings flagged confidential are excluded. Turning publishing off removes the generated pages. Your own notes stay, except notes saved inside the wiki/ folder. Cancel to leave encryption off, or turn publishing off first.',
    buttons: ['Turn on encryption', 'Cancel'],
    defaultId: 1,
    cancelId: 1
  }
  const { response } = win ? await dialog.showMessageBox(win, dialogOpts) : await dialog.showMessageBox(dialogOpts)
  return response === 0
}

/**
 * Publishing turned off: removes the generated pages from wiki/ and from the Second-Brain folder. When either copy
 * keeps pages or cannot be checked, the result says so and the person is told.
 */
export async function removePublishedCopies(s: Settings, win: BrowserWindow | null = null): Promise<{ ok: boolean }> {
  const wiki = removeWiki(s)
  let left = 1
  try {
    left = (await purgeOkfMirror(brainDir(s))).unverifiable
  } catch (error) {
    mainLog.warn(`[publish] second brain pages could not be removed: ${String(error)}`)
  }
  const ok = wiki.ok && left === 0
  if (!ok) {
    const dialogOpts = {
      type: 'warning' as const,
      title: 'Publish meeting intelligence',
      message: 'Publishing is off, but some published pages could not be removed.',
      detail:
        'Check the wiki/ and Second-Brain folders in your meetings folder. A file may be locked or stored only in the cloud.',
      buttons: ['OK']
    }
    // Not awaited: the settings change must not wait for the person to close the message.
    void Promise.resolve(win ? dialog.showMessageBox(win, dialogOpts) : dialog.showMessageBox(dialogOpts)).catch(
      () => undefined
    )
  }
  return { ok }
}

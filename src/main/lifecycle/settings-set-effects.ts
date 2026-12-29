import { dialog, type BrowserWindow } from 'electron'
import type { Settings } from '@shared/ipc'
import { noteRemovalPending, removePublishedFiles } from '../brain/published-removal'
import { setLivePublishSetting } from '../brain/wiki-files'
import { getSettings, type AppliedSettings } from '../store'

setLivePublishSetting(() => !!getSettings().publishBrainPages)

export async function confirmPublishBrainPagesConsent(win: BrowserWindow | null): Promise<boolean> {
  const dialogOpts = {
    type: 'warning' as const,
    title: 'Publish meeting intelligence?',
    message: 'This publishes readable meeting intelligence to your OneDrive folder.',
    detail:
      'Plain-text account/people/deal pages and meeting note cards will be written to your meetings folder (wiki/ and the Second-Brain folder) so Dust and other tools can read them, even though transcript encryption stays on. Pages about people can include email addresses. Meetings flagged confidential are excluded. Turning publishing off removes the generated pages, including anything typed into them. Your own notes in separate files stay.',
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
      'Publish meeting intelligence is on, so plain-text account/people/deal pages and meeting note cards stay in your meetings folder (wiki/ and the Second-Brain folder) and keep being rewritten there in plain text, outside the at-rest encryption you are turning on. Pages about people can include email addresses. Meetings flagged confidential are excluded. Turning publishing off removes the generated pages, including anything typed into them. Your own notes in separate files stay. Cancel to leave encryption off, or turn publishing off first.',
    buttons: ['Turn on encryption', 'Cancel'],
    defaultId: 1,
    cancelId: 1
  }
  const { response } = win ? await dialog.showMessageBox(win, dialogOpts) : await dialog.showMessageBox(dialogOpts)
  return response === 0
}

/**
 * Waits until a change is on disk, while the app goes on. What a quit in between must not lose is noted first. When the
 * save fails, `changed` tells the windows: the answer to another change may have shown them these values already.
 */
export async function untilSaved(
  before: Settings,
  { settings, saved }: AppliedSettings,
  changed: () => void
): Promise<Settings> {
  if (before.publishBrainPages && !settings.publishBrainPages) void noteRemovalPending()
  try {
    return await saved
  } catch (error) {
    changed()
    throw error
  }
}

/**
 * Publishing turned off: removes the generated pages from wiki/ and from the Second-Brain folder. When either copy
 * keeps pages or cannot be checked, the result says so and the person is told.
 */
export async function removePublishedCopies(s: Settings, win: BrowserWindow | null = null): Promise<{ ok: boolean }> {
  const { ok } = await removePublishedFiles(s)
  if (!ok) {
    const dialogOpts = {
      type: 'warning' as const,
      title: 'Publish meeting intelligence',
      message: 'Publishing is off, but some published pages could not be removed.',
      detail:
        'Check the wiki/ and Second-Brain folders in your meetings folder. A file may be locked or stored only in the cloud. Métis tries again the next time it starts.',
      buttons: ['OK']
    }
    // Not awaited: the settings change must not wait for the person to close the message.
    void Promise.resolve(win ? dialog.showMessageBox(win, dialogOpts) : dialog.showMessageBox(dialogOpts)).catch(
      () => undefined
    )
  }
  return { ok }
}

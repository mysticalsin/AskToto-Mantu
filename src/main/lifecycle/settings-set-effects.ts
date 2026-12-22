import { dialog, type BrowserWindow } from 'electron'

export async function confirmPublishBrainPagesConsent(win: BrowserWindow | null): Promise<boolean> {
  const dialogOpts = {
    type: 'warning' as const,
    title: 'Publish meeting intelligence?',
    message: 'This publishes readable meeting intelligence to your OneDrive folder.',
    detail:
      'Plain-text account/people/deal pages and meeting note cards will be written to your meetings folder (wiki/ and the Second-Brain folder) so Dust and other tools can read them, even though transcript encryption stays on. Pages about people can include email addresses. Meetings flagged confidential are excluded.',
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
      'Publish meeting intelligence is on, so plain-text account/people/deal pages and meeting note cards stay in your meetings folder (wiki/ and the Second-Brain folder) and keep being rewritten there in plain text, outside the at-rest encryption you are turning on. Pages about people can include email addresses. Meetings flagged confidential are excluded. Cancel to leave encryption off, or turn publishing off first.',
    buttons: ['Turn on encryption', 'Cancel'],
    defaultId: 1,
    cancelId: 1
  }
  const { response } = win ? await dialog.showMessageBox(win, dialogOpts) : await dialog.showMessageBox(dialogOpts)
  return response === 0
}

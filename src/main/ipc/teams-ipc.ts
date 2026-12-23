import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { consentNoticeLanguage } from '@shared/recording-consent-notice'
import { IPC, type TeamsTranscriptPullResult } from '@shared/ipc'
import { COMMAND_CONFIRM_IPC } from '@shared/metis-command-contract'
import { postOfferedTeamsNotice } from '../teams-meeting-notice'

export interface TeamsIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow(event: IpcMainInvokeEvent): void
  requireAuth(): boolean
  denyIfLimited(bucket: string): boolean
  getSettings(): {
    microsoftAuth?: string
    outputLanguage?: string
    asrLanguage?: string
  }
  signInToEnableMessage: string
  rateLimitMessage: string
  pullTeamsTranscripts(options: { days: number }): Promise<TeamsTranscriptPullResult>
  postTeamsRecordingStoppedNotice(lang: string | null): Promise<string>
}

export function registerTeamsIpc(deps: TeamsIpcDeps): void {
  const {
    ipcMain,
    assertMainWindow,
    requireAuth,
    denyIfLimited,
    getSettings,
    signInToEnableMessage,
    rateLimitMessage,
    pullTeamsTranscripts,
    postTeamsRecordingStoppedNotice
  } = deps

  ipcMain.handle(IPC.teamsPullTranscripts, async (e, days: unknown) => {
    assertMainWindow(e)
    if (getSettings().microsoftAuth === 'skipped') {
      return { ok: false, imported: 0, skipped: 0, checked: 0, needsSignIn: true, error: signInToEnableMessage }
    }
    if (!requireAuth()) {
      return {
        ok: false,
        imported: 0,
        skipped: 0,
        checked: 0,
        needsSignIn: true,
        error: 'Sign in with your Mantu account first.'
      }
    }
    if (denyIfLimited('graph-calendar')) {
      return { ok: false, imported: 0, skipped: 0, checked: 0, error: rateLimitMessage }
    }
    return pullTeamsTranscripts({ days: typeof days === 'number' && Number.isFinite(days) ? days : 30 })
  })

  ipcMain.handle(COMMAND_CONFIRM_IPC.postTeamsNotice, async (e, index: unknown) => {
    assertMainWindow(e)
    if (requireAuth() && typeof index === 'number') await postOfferedTeamsNotice(index)
  })

  ipcMain.handle(IPC.consentNotifyStopped, async (e) => {
    assertMainWindow(e)
    if (!requireAuth()) return { ok: false }
    const s = getSettings()
    const lang = consentNoticeLanguage(s.asrLanguage, s.outputLanguage)
    const outcome = await postTeamsRecordingStoppedNotice(lang)
    return { ok: outcome === 'posted' || outcome === 'no-session' }
  })
}

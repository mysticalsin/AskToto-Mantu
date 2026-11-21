import type { IpcMain, IpcMainInvokeEvent } from 'electron'

/**
 * The QA-only countdown trigger. It lives in its own module, reached only behind the compile-time QA identity literal,
 * so a shipping bundle carries neither the channel nor the env name (scripts/lib/qa-fault-hook.mjs fails packaging
 * if it does).
 */

/** The channel of the QA trigger; the preload bridge (src/preload/meeting-countdown.ts) uses the same literal. */
export const QA_MEETING_COUNTDOWN_CHANNEL = 'meetingCountdown:qaTrigger'

/** The env value that asks for the QA countdown trigger. */
export const QA_MEETING_COUNTDOWN_ENV = 'METIS_QA_MEETING_COUNTDOWN'

/**
 * On only for a packaged QA-identity build running on an isolated profile (ASKTOTO_USERDATA) with the value `1`: the
 * same rule as the QA screen marks (screen-marks-qa-ipc.ts).
 */
export function qaMeetingCountdownEnabled(input: {
  qaIdentity: boolean
  packaged: boolean
  env: Readonly<Record<string, string | undefined>>
}): boolean {
  const { qaIdentity, packaged, env } = input
  return (
    qaIdentity && packaged && Boolean(env.ASKTOTO_USERDATA?.trim()) && env[QA_MEETING_COUNTDOWN_ENV]?.trim() === '1'
  )
}

/** Runs the real countdown path with a made-up meeting. Main window only. */
export function registerMeetingCountdownQaIpc(deps: {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow(event: IpcMainInvokeEvent): void
  trigger: () => void
}): void {
  deps.ipcMain.handle(QA_MEETING_COUNTDOWN_CHANNEL, (event) => {
    deps.assertMainWindow(event)
    deps.trigger()
  })
}

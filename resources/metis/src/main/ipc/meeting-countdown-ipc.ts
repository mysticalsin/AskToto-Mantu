import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { MEETING_COUNTDOWN_IPC, MeetingCountdownIdSchema } from '@shared/meeting-countdown'

export interface MeetingCountdownIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow(event: IpcMainInvokeEvent): void
  /** The overlay rendered the countdown with this id. */
  ack(id: string): void
  /** The owner pressed Cancel on the countdown with this id. */
  cancel(id: string): void
  /** The overlay that confirmed the countdown with this id crashed or reloaded: it can no longer show or cancel it. */
  lost(id: string): void
  /** QA identity builds only: runs the real countdown path with a made-up meeting. Its channel exists only with it. */
  qaTrigger?: () => void
}

type Watchable = Pick<IpcMainInvokeEvent['sender'], 'on' | 'removeListener'>

/** The overlay's answers to the auto record countdown. Main window only; unknown ids are the caller's to ignore. */
export function registerMeetingCountdownIpc(deps: MeetingCountdownIpcDeps): void {
  // The overlay that confirmed the newest countdown: a crash or a reload of it ends that countdown.
  let stopWatching: (() => void) | null = null
  const watch = (sender: Watchable, id: string): void => {
    stopWatching?.()
    const gone = (): void => {
      stopWatching?.()
      deps.lost(id)
    }
    const navigated = (_event: unknown, _url: string, isInPlace: boolean, isMainFrame: boolean): void => {
      if (isMainFrame && !isInPlace) gone()
    }
    sender.on('render-process-gone', gone)
    sender.on('did-start-navigation', navigated)
    stopWatching = () => {
      sender.removeListener('render-process-gone', gone)
      sender.removeListener('did-start-navigation', navigated)
      stopWatching = null
    }
  }
  const answer = (channel: string, run: (id: string, event: IpcMainInvokeEvent) => void): void => {
    deps.ipcMain.handle(channel, (event, raw: unknown) => {
      deps.assertMainWindow(event)
      const parsed = MeetingCountdownIdSchema.safeParse(raw)
      if (parsed.success) run(parsed.data.id, event)
    })
  }
  answer(MEETING_COUNTDOWN_IPC.ack, (id, event) => {
    deps.ack(id)
    watch(event.sender, id)
  })
  answer(MEETING_COUNTDOWN_IPC.cancel, (id) => deps.cancel(id))
  const qaTrigger = deps.qaTrigger
  if (qaTrigger) {
    deps.ipcMain.handle(MEETING_COUNTDOWN_IPC.qaTrigger, (event) => {
      deps.assertMainWindow(event)
      qaTrigger()
    })
  }
}

/** The env value that asks for the QA countdown trigger. */
export const QA_MEETING_COUNTDOWN_ENV = 'METIS_QA_MEETING_COUNTDOWN'

/**
 * On only for a packaged QA-identity build running on an isolated profile (ASKTOTO_USERDATA) with the value `1`: the
 * same rule as the QA screen marks (screen-marks-qa-ipc.ts). The QA identity is a compile-time literal, so shipping
 * bytes carry none of this.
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

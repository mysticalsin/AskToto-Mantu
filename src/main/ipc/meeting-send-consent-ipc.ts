import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { IPC } from '@shared/ipc'
import {
  MeetingSendConsentReadSchema,
  MeetingSendConsentWriteSchema,
  armedMeetingSendIds,
  ensureMeetingSendConsentFile,
  flushConsentedImports,
  meetingSendChoice,
  setMeetingSendChoice,
  takeConsentedIngestPaths
} from '../meeting-send-consent'

export function registerMeetingSendConsentIpc(deps: {
  ipcMain: IpcMain
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  consentFile: () => string
  meetingsFolder: () => string
  enqueueIngest: (file: string, opts: { deferred: boolean }) => Promise<unknown>
  runIntelligenceIndex: (reason: 'schedule') => Promise<unknown>
  logError: (message: string, error: unknown) => void
}): void {
  const ready = (): void => ensureMeetingSendConsentFile(deps.consentFile())
  deps.ipcMain.handle(IPC.meetingSendConsentRead, (event, raw: unknown) => {
    deps.assertMainWindow(event)
    ready()
    const parsed = MeetingSendConsentReadSchema.safeParse(raw)
    if (!parsed.success) return null
    return meetingSendChoice(parsed.data.id)
  })
  deps.ipcMain.handle(IPC.meetingSendConsentPending, (event) => {
    deps.assertMainWindow(event)
    ready()
    return armedMeetingSendIds()
  })
  deps.ipcMain.handle(IPC.meetingSendConsentWrite, async (event, raw: unknown) => {
    deps.assertMainWindow(event)
    ready()
    const parsed = MeetingSendConsentWriteSchema.safeParse(raw)
    if (!parsed.success) return { ok: false, ids: [] as string[] }
    const ids = await setMeetingSendChoice(parsed.data.id, parsed.data.choice)
    if (parsed.data.choice === 'agree') {
      const paths = new Set(takeConsentedIngestPaths())
      for (const id of ids) {
        if (!id.endsWith('.md') || id.includes('/') || id.includes('\\')) continue
        const full = join(deps.meetingsFolder(), id)
        try {
          await access(full)
          paths.add(full)
        } catch {
          // A grant id that is not a saved transcript has nothing to ingest.
        }
      }
      for (const file of paths) await deps.enqueueIngest(file, { deferred: true })
      await flushConsentedImports()
      void deps
        .runIntelligenceIndex('schedule')
        .catch((error) => deps.logError('[intelligence-index] consent pass failed:', error))
    }
    return { ok: true, ids }
  })
}

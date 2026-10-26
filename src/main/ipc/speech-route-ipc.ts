import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { SPEECH_ROUTE_IPC, SpeechRouteSwitchedSchema } from '@shared/speech-route'
import { recordSpeechRouteSwitch } from '../features/meetings/speech-route-store'

interface SpeechRouteIpcDependencies {
  ipcMain: Pick<IpcMain, 'handle' | 'removeHandler'>
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  /** Closed words only: from, to, phase and an eligible refusal code. Never text, a path or a name. */
  audit: (
    event: 'speech.route.fallback',
    detail: { from: 'cloud'; to: 'parakeet'; phase: 'start' | 'mid'; code: string }
  ) => void
  /** True while a meeting is capturing (listening, armed audio or a cloud speech owner). */
  captureActive: () => boolean
  /** True only when the on-device backup is verified and usable (speechBackupUsable). */
  backupUsable: () => boolean
  /** Changes with every capture; bounds a report that carries no meeting start to one per capture. */
  captureEpoch?: () => string
}

function readEpoch(deps: SpeechRouteIpcDependencies): string {
  try {
    return deps.captureEpoch?.() ?? ''
  } catch {
    return ''
  }
}

/**
 * The renderer's one report that a meeting continued on the on-device backup (LS-2, S8). Main validates the closed
 * vocabulary, writes the content-free audit record and remembers the route so the saved meeting carries it. It
 * answers a plain boolean and does nothing else: it cannot start, stop or change a meeting.
 */
export function registerSpeechRouteIpc(deps: SpeechRouteIpcDependencies): () => void {
  let acceptedEpoch: string | null = null
  deps.ipcMain.handle(SPEECH_ROUTE_IPC.switched, (event, raw): boolean => {
    deps.assertMainWindow(event)
    const parsed = SpeechRouteSwitchedSchema.safeParse(raw)
    if (!parsed.success) return false
    // A fallback only exists while a meeting is capturing and the on-device backup can really run; an unreadable
    // state reads as "no" so a stray or forged report never reaches the audit chain.
    try {
      if (!deps.captureActive() || !deps.backupUsable()) return false
    } catch {
      return false
    }
    const { startedAt, phase, code, fromMs } = parsed.data
    const epoch = readEpoch(deps)
    // A meeting is one capture and switches at most once, so a capture accepts one report in all: a second one, with
    // any meeting start or none, is neither audited nor stored (a forged stream of distinct starts stops here).
    if (deps.captureEpoch && (epoch === '' || acceptedEpoch === epoch)) return false
    // The first report per meeting wins; a repeat is neither audited nor stored.
    if (startedAt !== undefined && !recordSpeechRouteSwitch(startedAt, phase === 'start' ? 0 : fromMs).inserted)
      return false
    if (startedAt === undefined && !deps.captureEpoch) return false
    acceptedEpoch = epoch
    try {
      deps.audit('speech.route.fallback', { from: 'cloud', to: 'parakeet', phase, code })
    } catch {
      // The audit is best effort and never blocks the meeting.
    }
    return true
  })
  return () => {
    try {
      deps.ipcMain.removeHandler(SPEECH_ROUTE_IPC.switched)
    } catch {
      // Already absent on shutdown.
    }
  }
}

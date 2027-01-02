/** IPC for the speech model cards and the meeting pace notice. */
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { SPEECH_MODELS_CHANNEL, type SpeechModelAction, type SpeechModelsReply } from '@shared/speech-model-cards'
import type { SpeechModelId } from '@shared/speech-model-table'

export interface SpeechModelsRequest {
  action?: SpeechModelAction | 'pace'
  id?: SpeechModelId
}

export function registerSpeechModelsIpc(deps: {
  ipcMain: Pick<IpcMain, 'handle'>
  assertMainWindow: (event: IpcMainInvokeEvent) => void
  requireAuth: () => boolean
  pace: () => SpeechModelsReply['pace']
  run: (request: SpeechModelsRequest) => Promise<SpeechModelsReply['cards']>
}): void {
  deps.ipcMain.handle(SPEECH_MODELS_CHANNEL, async (event, raw?: unknown): Promise<SpeechModelsReply> => {
    deps.assertMainWindow(event)
    const request = (raw ?? {}) as SpeechModelsRequest
    // The meeting screen only asks how the transcript is doing: no disk or memory reads for that.
    const cards = !deps.requireAuth() || request.action === 'pace' ? [] : await deps.run(request)
    return { cards, pace: deps.pace() }
  })
}

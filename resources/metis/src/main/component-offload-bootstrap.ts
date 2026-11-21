import { OPTIONAL_COMPONENT_DESCRIPTORS } from './features/components/speech-pack/optional-component-descriptors'
import { availableBytesAtPath, nearestExistingPath } from './features/components/speech-pack/download'
import {
  createComponentOffloadService,
  createOffloadReceiptStore,
  createSpeechPackTarget,
  type SpeechPackService
} from './features/components'
import { registerComponentOffloadIpc } from './ipc/component-offload-ipc'

/**
 * Compose the offload service for the desktop (G87): the speech-pack engine removes speech packs behind the same
 * capture and busy fences as installs. There is no on-device model to offload. Receipts are stored beside userData,
 * never inside the speech-pack root.
 */
export function startComponentOffload(options: {
  service: Pick<SpeechPackService, 'snapshot' | 'evictSpeechComponent'>
  rootDir: string
  receiptsPath: string
  captureActive: () => boolean
  ipcMain: Parameters<typeof registerComponentOffloadIpc>[0]['ipcMain']
  assertMainWindow: Parameters<typeof registerComponentOffloadIpc>[0]['assertMainWindow']
}): { stop(): void } {
  const speechTarget = (id: 'whisper' | 'parakeet') => {
    const modelComponentId = OPTIONAL_COMPONENT_DESCRIPTORS.find((item) => item.id === id)?.modelComponentId
    return modelComponentId
      ? createSpeechPackTarget({ service: options.service, rootDir: options.rootDir, componentId: modelComponentId })
      : null
  }
  const targets = {
    whisper: speechTarget('whisper'),
    parakeet: speechTarget('parakeet'),
    'local-llm': null
  } as const
  const service = createComponentOffloadService({
    statuses: async () => (await options.service.snapshot()).optionalComponents ?? [],
    target: (id) => targets[id],
    captureActive: options.captureActive,
    freeBytes: async () => availableBytesAtPath(await nearestExistingPath(options.rootDir)),
    receipts: createOffloadReceiptStore(options.receiptsPath)
  })
  void service.initialise()
  const unregister = registerComponentOffloadIpc({
    ipcMain: options.ipcMain,
    assertMainWindow: options.assertMainWindow,
    service
  })
  return { stop: unregister }
}

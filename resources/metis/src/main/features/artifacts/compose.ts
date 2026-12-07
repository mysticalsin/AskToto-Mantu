import { clipboard, nativeImage, shell, type IpcMain } from 'electron'
import { currentPartitionId, onMemoryPartitionChange } from '../../memory-partition/memory-access'
import { closeArtifactPreviewWindow, openArtifactPreviewWindow } from '../../windows/artifact-preview-window'
import { registerArtifactsIpc } from '../../ipc/artifacts-ipc'
import { withoutVerbatimPrefix } from '../../lifecycle/profile-path'
import { saveNoteWithEffects } from '../../note-save'
import { artifactBrainNote, saveArtifactNote } from '../history-merge'
import { createAnswerNoteSaver } from './answer-note'
import { nodeArtifactFs } from './artifact-fs'
import { createArtifactRegistry, type ArtifactRegistry } from './registry'
import { createArtifactService } from './service'

export interface ComposeArtifactsDeps {
  ipcMain: Pick<IpcMain, 'handle' | 'on'>
  assertMainWindow(event: never): void
  requireAuth(): boolean
}

/** A 1x1 transparent PNG: the OS needs a drag icon, and the chip itself is the visible thing being dragged. */
const DRAG_ICON_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='

/**
 * The app's G53 composition: the in-memory artifact registry for the active memory partition, its service and IPC.
 * The single place that touches electron for artifacts. Records and the preview window end with the owner.
 */
export function composeArtifacts(deps: ComposeArtifactsDeps): { registry: ArtifactRegistry } {
  const registry = createArtifactRegistry({ owner: currentPartitionId, fs: nodeArtifactFs, now: Date.now })
  const noting: ArtifactRegistry = {
    ...registry,
    async register(input) {
      const result = await registry.register(input)
      if (result.ok) {
        const { displayName, kind, bytes, sha256 } = result.record
        saveArtifactNote(artifactBrainNote({ displayName, kind, bytes, sha256 }), saveNoteWithEffects)
      }
      return result
    }
  }
  const service = createArtifactService({
    registry: noting,
    fs: nodeArtifactFs,
    openPath: (path) => shell.openPath(withoutVerbatimPrefix(path)),
    showItemInFolder: (path) => shell.showItemInFolder(withoutVerbatimPrefix(path)),
    now: Date.now
  })
  const answerNotes = createAnswerNoteSaver({ registry, saveNote: saveNoteWithEffects })
  registerArtifactsIpc({
    saveAnswerNote: (request) => answerNotes.save(request),
    ipcMain: deps.ipcMain,
    assertMainWindow: deps.assertMainWindow,
    requireAuth: deps.requireAuth,
    service,
    dragIcon: () => nativeImage.createFromDataURL(DRAG_ICON_PNG),
    showPreview: openArtifactPreviewWindow,
    writeClipboard(payload) {
      if (payload.kind === 'text') return clipboard.writeText(payload.text)
      const image = nativeImage.createFromBuffer(payload.bytes)
      if (image.isEmpty()) throw new Error('image could not be decoded')
      clipboard.writeImage(image)
    }
  })
  onMemoryPartitionChange(() => {
    registry.clear()
    closeArtifactPreviewWindow() // the preview shows the owner's file; it ends with the owner, like the records
  })
  return { registry: noting }
}

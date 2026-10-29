import { basename } from 'node:path'
import type { SaveAnswerNoteRequest, SaveAnswerNoteResult } from '@shared/artifact'
import type { SaveNote } from '@shared/ipc'
import type { ArtifactRegistry } from './registry'

export interface AnswerNoteSaverDeps {
  registry: ArtifactRegistry
  /**
   * The app's one save-note path (the same gates and side effects as the `note:save` handler). Resolves to the file it
   * wrote and whether that file is encrypted at rest; throws when the save is refused or fails.
   */
  saveNote(note: SaveNote): Promise<{ path: string; encrypted: boolean }>
}

/**
 * CAP-28: the first real artifact producer. Saving an answer as a note writes a real .md file; when that file is
 * readable plain text, it is registered as the turn's artifact (producer 'tool', source 'save-note'). An encrypted
 * note is never registered: Open and Preview would show ciphertext. The path stays in main.
 */
export function createAnswerNoteSaver(deps: AnswerNoteSaverDeps): {
  save(request: SaveAnswerNoteRequest): Promise<SaveAnswerNoteResult>
} {
  return {
    async save(request) {
      let saved: { path: string; encrypted: boolean }
      try {
        saved = await deps.saveNote({
          title: request.title,
          mode: 'general',
          question: request.question,
          answer: request.answer
        })
      } catch {
        return { ok: false, reason: 'failed' }
      }
      if (saved.encrypted) return { ok: true, recorded: false, why: 'encrypted' }
      try {
        const registered = await deps.registry.register({
          turnId: request.turnId,
          sessionId: request.turnId,
          path: saved.path,
          kind: 'document',
          displayName: basename(saved.path),
          provenance: { producer: 'tool', sourceIds: ['save-note'] }
        })
        if (registered.ok) return { ok: true, recorded: true, artifactId: registered.record.artifactId }
        return { ok: true, recorded: false, why: registered.reason === 'no-owner' ? 'no-owner' : 'unavailable' }
      } catch {
        return { ok: true, recorded: false, why: 'unavailable' }
      }
    }
  }
}

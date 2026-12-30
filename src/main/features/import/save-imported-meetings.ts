/** Saves imported transcripts and Zoom recordings as meetings, so History and search show them. */
import { stat } from 'node:fs/promises'
import type { SaveMeeting, Settings } from '@shared/ipc'
import type { TranscriptLine } from '@shared/transcript-line'
import { canRetainImportedTranscript, SUMMARY_ONLY_IMPORT_REFUSAL } from '../../import-retention-policy'
import type { ImportedTranscriptItem, ImportedZoomMeeting } from './external-history-importer'

export interface ImportedMeetingDeps {
  getSettings: () => Settings
  saveMeeting: (settings: Settings, meeting: SaveMeeting, beforeReplace?: () => void) => Promise<string>
  enqueueIngest: (file: string, assertAdmission: () => void) => Promise<void>
  rememberHashes: (hashes: string[]) => Promise<void>
  signedIn: () => boolean
  accountMark: () => string
  erased: (startedAt: number) => boolean
  logWarn: (message: string, detail?: unknown) => void
  now?: () => number
}

export interface ImportSaveResult {
  failed: number
  /** Older than meetings are kept (auto-delete): not saved, since the next sweep would delete them again. */
  expired?: number
  error?: string
}

interface PendingMeeting {
  contentHash: string
  title: string
  text: string
  /** One entry for each non-blank line of `text`; empty for a source without times. */
  cueMs?: number[]
  startedAt: () => Promise<number>
}

const SPEAKER_LINE = /^([^:]{1,60}):\s+(\S.*)$/
const NAME_WORD = /^(?:[\p{Lu}\p{N}(]|(?:van|von|de|del|der|da|di|la|le|du|bin|al)$)/u
const NOT_A_NAME =
  /^(?:notes?|actions?( items?)?|decisions?|agenda|summary|topic|subject|title|date|time|todo|next steps?|questions?|answer|re|ps|objet|ordre du jour|résumé)$/i

function toLine(raw: string, t: number): TranscriptLine {
  const found = SPEAKER_LINE.exec(raw)
  const name = found?.[1]?.trim() ?? ''
  const isName =
    /^\p{Lu}/u.test(name) &&
    name.split(/\s+/).length <= 5 &&
    name.split(/\s+/).every((word) => NAME_WORD.test(word)) &&
    !NOT_A_NAME.test(name)
  // The side is never inferred from a name.
  return found && isName ? { speaker: 'unknown', name, text: found[2]!, t } : { speaker: 'unknown', text: raw, t }
}

async function saveAll(deps: ImportedMeetingDeps, items: readonly PendingMeeting[]): Promise<ImportSaveResult> {
  if (!canRetainImportedTranscript(deps.getSettings())) {
    return { failed: items.length, error: SUMMARY_ONLY_IMPORT_REFUSAL }
  }
  const runStartedAt = (deps.now ?? Date.now)()
  const mark = deps.accountMark()
  // The same conditions an imported recording is held to, asked again at the moment of each write.
  const writeAllowed = (): void => {
    if (!deps.signedIn() || deps.erased(runStartedAt) || deps.accountMark() !== mark) {
      throw new Error('The import may no longer write.')
    }
    if (!canRetainImportedTranscript(deps.getSettings())) throw new Error(SUMMARY_ONLY_IMPORT_REFUSAL)
  }
  const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error))
  const keepDays = deps.getSettings().transcriptRetentionDays
  const oldestKept = keepDays > 0 ? runStartedAt - keepDays * 24 * 60 * 60 * 1000 : Number.NEGATIVE_INFINITY

  let failed = 0
  let expired = 0
  for (const item of items) {
    let file: string
    try {
      writeAllowed()
      const startedAt = await item.startedAt()
      if (startedAt < oldestKept) {
        expired += 1
        continue
      }
      const lines = item.text
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line, i) => toLine(line, startedAt + (item.cueMs?.[i] ?? 0)))
      file = await deps.saveMeeting(
        deps.getSettings(),
        { title: item.title, mode: 'general', startedAt, lines, recap: '' },
        writeAllowed
      )
    } catch (error) {
      failed += 1
      deps.logWarn('[history-import] could not save an imported meeting', reason(error))
      continue
    }
    try {
      await deps.rememberHashes([item.contentHash])
    } catch (error) {
      deps.logWarn('[history-import] saved, but not marked as imported', reason(error))
    }
    // Not awaited: extraction can take minutes and the meeting is already saved.
    void deps
      .enqueueIngest(file, writeAllowed)
      .catch((error) => deps.logWarn('[history-import] saved, but not yet indexed', reason(error)))
  }
  return { failed, ...(expired ? { expired } : {}) }
}

export function saveImportedTranscripts(
  deps: ImportedMeetingDeps,
  items: readonly ImportedTranscriptItem[]
): Promise<ImportSaveResult> {
  return saveAll(
    deps,
    items.map((item) => ({
      contentHash: item.contentHash,
      title: item.title,
      text: item.text,
      cueMs: item.cueMs,
      startedAt: async () => Date.parse(item.createdAt)
    }))
  )
}

export function saveImportedZoomMeetings(
  deps: ImportedMeetingDeps,
  items: readonly ImportedZoomMeeting[]
): Promise<ImportSaveResult> {
  return saveAll(
    deps,
    items.map((item) => ({
      contentHash: item.contentHash,
      title: item.title,
      text: item.transcriptText || item.chatText || `Imported Zoom recording: ${item.title}`,
      cueMs: item.transcriptText ? item.cueMs : undefined,
      startedAt: async () => {
        // Zoom names its folders in local time, so the trailing Z is dropped.
        if (item.recordedAt) return Date.parse(item.recordedAt.replace(/Z$/, ''))
        return stat(item.folderPath).then(
          (s) => s.mtimeMs,
          () => (deps.now ?? Date.now)()
        )
      }
    }))
  )
}

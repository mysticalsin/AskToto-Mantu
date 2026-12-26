/**
 * Writes memory notes with the same at-rest encryption switch as saved meetings.
 * Deletes only a memory note whose id is no longer in the sealed list.
 */
import { join } from 'node:path'
import { scheduleRebuild } from '../../graphify'
import { storageAt } from '../../infra/storage/meetings-storage'
import { removeMeetingFile } from '../../meeting-files'
import { openAccountFiles, withCurrentMark } from '../../memory-partition/item-owner'
import { assertMemoryOpen, currentPartitionId, runInPartition } from '../../memory-partition/memory-access'
import { getSettings } from '../../store'
import { decodeSavedMeetingAsync, ensureMeetingsFolder, writeSaved } from '../../transcripts'
import { memoryNoteName, syncMemoryNotes, type MemoryNoteItem } from './memory-notes'

const MEMORY_FILE = /^memory-[0-9a-f]{32}\.md$/

async function readNote(folder: string, name: string, stored: string): Promise<string | null> {
  if (!MEMORY_FILE.test(name)) return null
  try {
    const raw = await storageAt(folder).read(stored)
    if (raw.status !== 'ok') return null
    const decoded = await decodeSavedMeetingAsync(raw.bytes, false, join(folder, stored))
    return decoded.ok && decoded.text ? decoded.text : null
  } catch {
    return null
  }
}

/** Runs `run` for the account that is open now; its notes are refused once another account is (assertMemoryOpen). */
export async function pinnedToAccount(run: () => Promise<void>): Promise<void> {
  const partitionId = currentPartitionId()
  if (partitionId) await runInPartition(partitionId, run)
}

export async function syncUserMemoryNotes(items: readonly MemoryNoteItem[]): Promise<void> {
  const settings = getSettings()
  const folder = await ensureMeetingsFolder(settings)
  const encrypt = settings.encryptTranscripts === true
  const listing = await storageAt(folder).list('')
  if (listing.status !== 'ok') return
  assertMemoryOpen()
  let changed = false
  const own = openAccountFiles(listing.names)
  const stored = (name: string): string => own.get(name) ?? withCurrentMark(name)
  await syncMemoryNotes(
    {
      async list() {
        // Another account's notes are not listed, so a sync never removes them.
        return [...own.keys()].filter((name) => MEMORY_FILE.test(name))
      },
      read: (name) => readNote(folder, name, stored(name)),
      async write(name, body) {
        const id = name.slice('memory-'.length, -'.md'.length)
        if (memoryNoteName(id) !== name) return
        assertMemoryOpen()
        await writeSaved(join(folder, stored(name)), body, encrypt)
        changed = true
      },
      async remove(name) {
        if (!MEMORY_FILE.test(name)) return
        assertMemoryOpen()
        try {
          await removeMeetingFile(folder, stored(name))
          changed = true
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
          throw error
        }
      }
    },
    items
  )
  if (!changed) return
  try {
    void scheduleRebuild().catch(() => undefined)
  } catch {
    /* the note file is already written */
  }
}

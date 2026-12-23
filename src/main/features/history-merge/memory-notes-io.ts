/**
 * Writes memory notes with the same at-rest encryption switch as saved meetings.
 * Deletes only a memory note whose id is no longer in the sealed list.
 */
import { join } from 'node:path'
import { scheduleRebuild } from '../../graphify'
import { storageAt } from '../../infra/storage/meetings-storage'
import { removeMeetingFile } from '../../meeting-files'
import { isOpenAccountName, withCurrentMark, withoutMark } from '../../memory-partition/item-owner'
import { getSettings } from '../../store'
import { decodeSavedMeetingAsync, ensureMeetingsFolder, writeSaved } from '../../transcripts'
import { memoryNoteName, syncMemoryNotes, type MemoryNoteItem } from './memory-notes'

const MEMORY_FILE = /^memory-[0-9a-f]{32}\.md$/

async function readNote(folder: string, name: string): Promise<string | null> {
  if (!MEMORY_FILE.test(name)) return null
  try {
    const stored = withCurrentMark(name)
    const raw = await storageAt(folder).read(stored)
    if (raw.status !== 'ok') return null
    const decoded = await decodeSavedMeetingAsync(raw.bytes, false, join(folder, stored))
    return decoded.ok && decoded.text ? decoded.text : null
  } catch {
    return null
  }
}

export async function syncUserMemoryNotes(items: readonly MemoryNoteItem[]): Promise<void> {
  const settings = getSettings()
  const folder = ensureMeetingsFolder(settings)
  const encrypt = settings.encryptTranscripts === true
  const listing = await storageAt(folder).list('')
  if (listing.status !== 'ok') return
  let changed = false
  await syncMemoryNotes(
    {
      async list() {
        // Another account's notes are not listed, so a sync never removes them.
        return listing.names
          .filter(isOpenAccountName)
          .map(withoutMark)
          .filter((name) => MEMORY_FILE.test(name))
      },
      read: (name) => readNote(folder, name),
      async write(name, body) {
        const id = name.slice('memory-'.length, -'.md'.length)
        if (memoryNoteName(id) !== name) return
        await writeSaved(join(folder, withCurrentMark(name)), body, encrypt)
        changed = true
      },
      async remove(name) {
        if (!MEMORY_FILE.test(name)) return
        try {
          await removeMeetingFile(folder, withCurrentMark(name))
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

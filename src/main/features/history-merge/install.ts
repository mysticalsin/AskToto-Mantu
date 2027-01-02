/**
 * Copies sealed asks into the meetings folder the first time history is read, then skips a repeat.
 * A failure here never blanks the meeting list. Copying deletes nothing from the sealed store: deleting a saved
 * chat does, through the remover installed here (ask-original.ts).
 */
import { join } from 'node:path'
import { mapWithConcurrency } from '../../infra/concurrency'
import { classifyAll, storageAt } from '../../infra/storage/meetings-storage'
import { openAccountFiles, withCurrentMark } from '../../memory-partition/item-owner'
import { getSettings } from '../../store'
import { decodeSavedMeetingAsync, ensureMeetingsFolder, writeSaved } from '../../transcripts'
import {
  askAttachmentGeneration,
  clearNotedAttachments,
  hasPendingAskAttachments,
  hydrateAskAttachments
} from './ask-attachments'
import { installAskRemover } from './ask-original'
import type { LoadedAsks } from './ask-source'
import { settleAskMigration } from './migrate-asks'

const ASK_FILE = /^ask-c_[0-9a-f]{32}\.md$/
/** All readers of the folder share one bounded queue: thousands of asks at once would push the others out of it. */
const ASK_READS_AT_ONCE = 16

type LoadAsks = (hint: { fingerprint: string; pending: boolean }) => Promise<LoadedAsks | null>

let loadAsks: LoadAsks | null = null
let fingerprint = ''
let depth = 0
/** The copy pass in flight. */
let running: Promise<void> = Promise.resolve()

export function installAskHistorySource(
  next: LoadAsks | null,
  remove: ((conversationId: string) => Promise<boolean>) | null = null
): void {
  loadAsks = next
  fingerprint = ''
  installAskRemover(
    remove &&
      (async (id) => {
        if (!(await remove(id))) return false
        // A pass that read the chat before it was removed writes its copy first, so the delete gets that copy too.
        await running
        clearNotedAttachments([id], false)
        return true
      })
  )
}

async function readAsk(folder: string, name: string, stored: string): Promise<string | null> {
  if (!ASK_FILE.test(name)) return null
  try {
    const raw = await storageAt(folder).read(stored)
    if (raw.status !== 'ok') return null
    const decoded = await decodeSavedMeetingAsync(raw.bytes, false, join(folder, stored))
    return decoded.ok && decoded.text ? decoded.text : null
  } catch {
    return null
  }
}

async function migrateNow(): Promise<void> {
  const load = loadAsks
  if (!load) return
  await hydrateAskAttachments()
  const pending = hasPendingAskAttachments()
  const notedAt = askAttachmentGeneration()
  const loaded = await load({ fingerprint, pending })
  if (!loaded || loaded.skipped) return
  const settings = getSettings()
  const folder = await ensureMeetingsFolder(settings)
  const encrypt = settings.encryptTranscripts === true
  const listing = await storageAt(folder).list('')
  if (listing.status !== 'ok') return
  // Only the open account's copies, under their unmarked names: the sealed asks being copied are its own.
  const own = openAccountFiles(listing.names)
  const stored = (name: string): string => own.get(name) ?? withCurrentMark(name)
  const names = [...own.keys()].filter((name) => ASK_FILE.test(name))
  // One cloud check for all of them: read a few at a time, every few would start a check of their own.
  await classifyAll(storageAt(folder), names.map(stored))
  const texts = await mapWithConcurrency(names, ASK_READS_AT_ONCE, (name) => readAsk(folder, name, stored(name)))
  const files = names.map((name, index) => ({ name, text: texts[index] ?? null }))
  const settled = await settleAskMigration(loaded.asks, pending, fingerprint, {
    files,
    async write(name, document) {
      if (!ASK_FILE.test(name)) throw new Error('ask file name refused')
      await writeSaved(join(folder, stored(name)), document, encrypt)
    },
    read: (name) => readAsk(folder, name, stored(name))
  })
  if (settled.clear && loaded.fingerprint && askAttachmentGeneration() === notedAt) {
    fingerprint = loaded.fingerprint
    const times = loaded.asks.map((ask) => ask.updatedAt)
    const newest = times.length ? Math.max(...times) : 0
    const clearComposer = times.filter((time) => time === newest).length === 1
    clearNotedAttachments(
      loaded.asks.map((ask) => ask.id),
      clearComposer
    )
  }
}

/** History list and search await this. Re-entering from the conversation service's meeting lookup returns at once. */
export function migrateAsksIfInstalled(): Promise<void> {
  if (!loadAsks || depth > 0) return Promise.resolve()
  depth += 1
  running = migrateNow()
    .catch(() => undefined)
    .finally(() => {
      depth -= 1
    })
  return running
}

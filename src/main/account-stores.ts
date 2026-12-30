/**
 * The stores on this computer that hold every account's waiting items side by side: temporary meeting audio, live
 * journals and save receipts. An erasure takes the open account's own and leaves the rest where they are. An item with
 * no readable owner belongs to the account that holds the existing data, like every other item without a record.
 */
import { createHmac } from 'node:crypto'
import { readdir, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { DataStoreId } from '@shared/data-store-inventory'
import { accountScope } from './account-settings'
import { createReceiptJournal } from './infra/storage/transcript-receipt-journal'
import { isOpenAccountName } from './memory-partition/item-owner'
import { verifiedMemoryScope } from './memory-partition/memory-access'
import { ownerCandidates, readVerifiedJournalStart } from './features/meetings/journal-reader'
import { formerLocalOwner } from './infra/storage/local-owner'
import { meetingAudioBase } from './features/meetings/meeting-audio-root'

export type AccountStoreId = Extract<DataStoreId, 'meeting-audio' | 'meeting-journal' | 'save-receipts'>

const ACCOUNT_STORES: ReadonlySet<string> = new Set(['meeting-audio', 'meeting-journal', 'save-receipts'])

export const isAccountStore = (id: DataStoreId): id is AccountStoreId => ACCOUNT_STORES.has(id)

const RECEIPT_FILE = 'receipts.v1.json'

/** Entry names, [] when the folder is not there. Any other failure throws: unread is not erased. */
async function entries(dir: string): Promise<string[]> {
  try {
    return await readdir(dir)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/** Who is erasing. Throws while no account is open: then nothing here can be called anyone's. */
function eraser(): { first: boolean; ownerKey: string | null } {
  const scope = accountScope()
  if (scope === null) throw new Error('no account is open')
  return { first: scope === 'legacy', ownerKey: verifiedMemoryScope()?.ownerKey ?? null }
}

const rootsOf = (id: AccountStoreId, userData: string): string[] => {
  if (id === 'meeting-journal') return [join(userData, 'meeting-journal')]
  if (id === 'save-receipts') return [join(userData, 'transcript-receipts')]
  // Windows keeps the audio under the local profile folder.
  return [...new Set([join(userData, 'meeting-audio'), join(meetingAudioBase(userData), 'meeting-audio')])]
}

/** True when this folder of audio belongs to the eraser. `salt` is the store's own secret for owner digests. */
async function ownAudio(dir: string, salt: Buffer | null): Promise<boolean> {
  const { first, ownerKey } = eraser()
  let owner: unknown
  try {
    owner = (JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as { owner?: unknown }).owner
  } catch {
    owner = undefined
  }
  if (typeof owner !== 'string' || !salt) return first
  const digest = (value: string): string => createHmac('sha256', salt).update(value).digest('hex').slice(0, 32)
  // 'local' is what the recorder writes while nobody is signed in.
  const former = formerLocalOwner(accountScope(), ownerKey)
  if (former && owner === digest(former.ownerKey)) return true
  return owner === digest(ownerKey ?? 'local') || (first && owner === digest('local'))
}

async function ownJournal(userData: string, name: string): Promise<boolean> {
  const { first, ownerKey } = eraser()
  const owners = first ? ownerCandidates(ownerKey) : [ownerKey]
  if (await readVerifiedJournalStart(userData, name, owners)) return true
  if (!first) return false
  // A start file that names someone else stays; a journal without one has no record.
  return stat(join(userData, 'meeting-journal', name, 'meeting.v1')).then(
    () => false,
    () => true
  )
}

/** The paths of one store that are the open account's: the whole folder when nothing in it is anyone else's. */
async function ownPaths(id: AccountStoreId, userData: string): Promise<string[]> {
  const out: string[] = []
  for (const root of rootsOf(id, userData)) {
    if (!(await stat(root).catch(() => null))) continue
    const names = await entries(root)
    const salt = id === 'meeting-audio' ? await readFile(join(root, '.salt')).catch(() => null) : null
    const items = names.filter((name) => name !== '.salt')
    const own: string[] = []
    for (const name of items) {
      const mine = id === 'meeting-audio' ? await ownAudio(join(root, name), salt) : await ownJournal(userData, name)
      if (mine) own.push(join(root, name))
    }
    if (own.length === items.length && (items.length > 0 || eraser().first)) out.push(root)
    else out.push(...own)
  }
  return out
}

async function receipts(userData: string) {
  const dir = join(userData, 'transcript-receipts')
  const journal = createReceiptJournal(join(dir, RECEIPT_FILE))
  // No folder, nothing to attribute: that is true with no account open too.
  if (!(await stat(dir).catch(() => null))) return { dir, journal, own: [], whole: false }
  const loaded = await journal.load()
  const records = loaded.ok ? loaded.records : []
  // A record with no file name says nothing of whose it is and no save resumes from it: any erasure takes it.
  const own = records.filter((r) => r.savedBasename === undefined || isOpenAccountName(r.savedBasename))
  const { first } = eraser()
  // Nothing of anyone else's in it: the whole folder goes, with any half-written copy beside the file.
  const whole = own.length === records.length && (first || records.length > 0)
  return { dir, journal, own, whole }
}

export async function accountStorePresent(id: AccountStoreId, userData: string): Promise<boolean> {
  if (id !== 'save-receipts') return (await ownPaths(id, userData)).length > 0
  const found = await receipts(userData)
  return found.whole || found.own.length > 0
}

/** Removes the open account's part of one store. */
export async function eraseAccountStore(
  id: AccountStoreId,
  userData: string
): Promise<{ removed: number; failed: boolean }> {
  let removed = 0
  let failed = false
  try {
    let paths: string[]
    if (id === 'save-receipts') {
      const found = await receipts(userData)
      paths = found.whole ? [found.dir] : []
      if (!found.whole) {
        for (const record of found.own) {
          await found.journal.remove(record.receiptId)
          removed += 1
        }
      }
    } else {
      paths = await ownPaths(id, userData)
    }
    for (const path of paths) {
      await rm(path, { recursive: true, force: true })
      removed += 1
    }
  } catch {
    failed = true
  }
  return { removed, failed }
}

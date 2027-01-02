/**
 * The production erasers (Métis 2.12 G82). One per `delete` row of the data-store inventory, keyed by `DataStoreId`.
 *
 * Whole-file and whole-folder stores are removed by the paths the inventory itself names (`paths`, and `partitionPaths`
 * for the files that belong to one memory partition), so there is no second list to drift. Stores that already have an
 * eraser in their own module (meetings, brain, wiki, graph, operator outbox, artifacts, history cache,
 * credentials) are reached through the `ErasureHost`, which the lifecycle wiring fills from those modules. Nothing here
 * imports Electron, and every outcome is a count or a token: a path or an error never leaves an eraser.
 *
 * Scope: a partition-bound file is only ever this owner's (`{pid}` is the partition in force); the other owners'
 * `.brain-p-*` folders and partition files are never listed, let alone removed. An eraser that is still running when
 * the partition goes away stops before it reaches another store or the Operator.
 */
import { runWaitingRecords } from '../../infra/storage/disk-answers'
import { forgetHeldWrite } from '../../infra/storage/held-writes'
import { readdir, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { DAMAGED_SETTINGS_PREFIX, RECOVERY_FOLDER_PREFIX } from '@shared/data-store-settings-rows'
import { DATA_STORES, type DataStoreEntry, type DataStoreId } from '@shared/data-store-inventory'
import type { EraserOutcome, StoreEraser } from './erasure-orchestrator'
import { resetVoiceprintCaches } from '../../speaker-id-cache'
import { forgetAskAttachments } from '../history-merge'
import { accountStorePresent, eraseAccountStore, isAccountStore, type AccountStoreId } from '../../account-stores'
import { isOpenAccountName, localMark } from '../../memory-partition/item-owner'

export interface ErasureHost {
  userData(): string
  /** The partition in force, or null when none is verified (every partition-bound eraser then fails closed). */
  partitionId(): string | null
  meetingsFolder(): string
  /** Absolute root of this owner's knowledge store (`.brain` or `.brain-p-<id>` in the meetings folder). */
  brainRoot(): string
  /** `ownerCurrent` is false once the owner this erasure was confirmed for is gone; the sweep then stops and reports the rest as not deleted. */
  deleteMeetings(ownerCurrent: () => boolean): Promise<{ ok: boolean; deleted: number; failed: number }>
  /** How many saved meetings of Métis's own are in the meetings folder. */
  meetingCount(): Promise<number>
  purgeBrain(): { ok: boolean } | Promise<{ ok: boolean }>
  removeWiki(): { ok: boolean } | Promise<{ ok: boolean }>
  purgeGraph(): void
  clearArtifacts(): void
  clearHistoryCache(): void
  clearAnswerCache?(): void
  purgeOperatorQueue(): void
  clearMainLog(): Promise<void>
  /** True while the rotated main.old.log is on disk (G95 P-06). Absent in a host with no rotated log to report. */
  rotatedMainLogPresent?(): Promise<boolean>
  /** G20 `accountSwitch` cleanup. */
  runCredentialCleanup(): Promise<{ failed: number }>
}

const exists = async (path: string): Promise<boolean> => {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

async function removeAll(paths: readonly string[]): Promise<{ removed: number; failed: boolean }> {
  let removed = 0
  let failed = false
  for (const path of paths) {
    forgetHeldWrite(path) // a save still waiting for this file must not bring it back
    if (!(await exists(path))) continue
    try {
      await rm(path, { recursive: true, force: true })
      removed += 1
    } catch {
      failed = true
    }
  }
  return { removed, failed }
}

const outcomeOf = (result: { removed: number; failed: boolean }): { outcome: EraserOutcome; count: number } => ({
  outcome: result.failed ? 'failed' : result.removed > 0 ? 'erased' : 'nothing',
  count: result.removed
})

/** Stores on this computer that hold one file or folder per account, named with the partition's mark. */
const PER_ACCOUNT_STORES: ReadonlySet<DataStoreId> = new Set([
  'import-jobs',
  'graph',
  'teams-transcripts-synced',
  'voiceprints',
  'conversations' // its one plain path is the list of attachment names waiting
])

/** Absolute paths one inventory row names under userData, for the partition in force. */
export function pathsOf(entry: DataStoreEntry, host: Pick<ErasureHost, 'userData' | 'partitionId'>): string[] | null {
  const mark = PER_ACCOUNT_STORES.has(entry.id) ? localMark() : ''
  // The mark goes before the first extension, or at the end of a folder name.
  const out = (entry.paths ?? []).map((p) => join(host.userData(), p.replace(/(?=\.)|$/, mark)))
  if (entry.partitionPaths?.length) {
    const pid = host.partitionId()
    if (!pid || !/^(?:legacy|[0-9a-f]{24})$/.test(pid)) return null
    for (const p of entry.partitionPaths) out.push(join(host.userData(), p.replace('{pid}', pid)))
  }
  return out
}

/** A store every account writes into side by side: only the open account's items go. */
function accountEraser(id: AccountStoreId, host: Pick<ErasureHost, 'userData'>): StoreEraser {
  return {
    erase: async () => outcomeOf(await eraseAccountStore(id, host.userData())),
    present: () => accountStorePresent(id, host.userData())
  }
}

/** False once the pinned partition is no longer in force (the wiring then hands the erasers no partition). */
const ownerCurrent = (host: Pick<ErasureHost, 'partitionId'>): boolean => host.partitionId() !== null

function pathEraser(
  entry: DataStoreEntry,
  host: Pick<ErasureHost, 'userData' | 'partitionId'>,
  extra?: () => Promise<void> | void
): StoreEraser {
  return {
    async erase() {
      const paths = pathsOf(entry, host)
      if (!paths) return { outcome: 'failed' }
      // An event held back while the disk was slow would bring the log back after its removal.
      if (entry.id === 'time-saved-log') runWaitingRecords()
      const result = await removeAll(paths)
      // The waiting attachment names are also held in memory, and the next note would write them back.
      if (entry.id === 'conversations') forgetAskAttachments()
      try {
        await extra?.()
      } catch {
        return { outcome: 'failed' }
      }
      return outcomeOf(result)
    },
    async present() {
      const paths = pathsOf(entry, host)
      if (!paths) return true
      for (const path of paths) if (await exists(path)) return true
      return false
    }
  }
}

/** Siblings of the brain root in the meetings folder that belong to this owner: the store, its backup, preserved copy and escrow. */
async function brainSiblings(root: string): Promise<string[]> {
  const base = basename(root)
  let names: string[] = []
  try {
    names = await readdir(dirname(root))
  } catch {
    return []
  }
  return names
    .filter((n) => n === base || n.startsWith(`${base}.`) || n.startsWith(`${base}-preserved`))
    .map((n) => join(dirname(root), n))
}

const KEPT_MEETINGS = 'unsaved-meetings'

/** The open account's copies kept on this computer: another account's stay. */
async function keptCopies(host: Pick<ErasureHost, 'userData'>): Promise<string[]> {
  const dir = join(host.userData(), KEPT_MEETINGS)
  const names = await readdir(dir).catch((error: NodeJS.ErrnoException): string[] => {
    if (error.code === 'ENOENT') return []
    throw error // unread is not erased
  })
  return names.filter(isOpenAccountName).map((n) => join(dir, n))
}

/** Drafts and half-written saves Métis itself leaves in the meetings folder. */
const OWN_LEFTOVER = /^(?:\.autosave-draft-.*\.md|.+\.md\.[0-9a-f]+\.tmp)$/

async function leftovers(host: ErasureHost): Promise<string[]> {
  const found: string[] = []
  // The meetings folder, and the copies kept on this computer while that folder refused a save.
  for (const folder of [() => host.meetingsFolder(), () => join(host.userData(), KEPT_MEETINGS)]) {
    try {
      const dir = folder()
      found.push(
        ...(await readdir(dir)).filter((n) => OWN_LEFTOVER.test(n) && isOpenAccountName(n)).map((n) => join(dir, n))
      )
    } catch {
      // a folder that does not exist holds nothing
    }
  }
  return found
}

async function crashLogs(host: ErasureHost): Promise<string[]> {
  try {
    return (await readdir(host.userData()))
      .filter((n) => /^crash-.*\.log$/.test(n))
      .map((n) => join(host.userData(), n))
  } catch {
    return []
  }
}

/** Copies in the data folder that carry a time or a random end in their name. */
async function startingWith(prefix: string, host: ErasureHost): Promise<string[]> {
  const names = await readdir(host.userData()).catch((): string[] => [])
  return names.filter((n) => n.startsWith(prefix)).map((n) => join(host.userData(), n))
}

const prefixEraser = (prefix: string, host: ErasureHost): StoreEraser => ({
  erase: async () => outcomeOf(await removeAll(await startingWith(prefix, host))),
  present: async () => (await startingWith(prefix, host)).length > 0
})

/** Folders inside Crashpad that hold the minidumps (macOS/Linux and Windows layouts); its settings and metadata files are not dumps. */
const CRASHPAD_DUMP_FOLDERS = ['completed', 'pending', 'new', 'attachments', 'reports'] as const

/**
 * The minidump files themselves (process memory, which can hold transcript text). The folders stay so the crash
 * handler, which keeps running, can still record the next crash (G95 P-05).
 */
async function minidumps(host: ErasureHost): Promise<string[]> {
  const out: string[] = []
  for (const folder of CRASHPAD_DUMP_FOLDERS) {
    const dir = join(host.userData(), 'Crashpad', folder)
    try {
      for (const name of await readdir(dir)) out.push(join(dir, name))
    } catch {
      // the folder does not exist on this platform or was never created
    }
  }
  return out
}

/** The voiceprint file plus the in-memory decrypted list: clearing only the file lets the next enrollment re-save every erased profile. */
function voiceprintEraser(entry: DataStoreEntry, host: Pick<ErasureHost, 'userData' | 'partitionId'>): StoreEraser {
  const inner = pathEraser(entry, host, resetVoiceprintCaches)
  return {
    ...inner,
    async erase() {
      resetVoiceprintCaches()
      return inner.erase()
    }
  }
}

/** Stores the one-button "Delete all my data" flow (recall:deleteAll) used to leave behind: the Métis-owned backup of the brain
 *  in the meetings folder (synced to cloud storage) and the userData stores that hold quotes, voices and activity. */
const DELETE_ALL_RESIDUE_PATH_STORES = [
  'voiceprints',
  'import-jobs',
  'time-saved-log',
  'meeting-journal',
  'meeting-audio',
  'save-receipts'
] as const satisfies readonly DataStoreId[]

/** What the person typed and what Métis remembers about them: the same one-button flow removes these too. */
const DELETE_ALL_PERSONAL_STORES = [
  'conversations',
  'conversation-workspace',
  'assistants',
  'user-memory'
] as const satisfies readonly DataStoreId[]

/** The notes Métis itself writes into the meetings folder, one per remembered item. No other name matches. */
const MEMORY_NOTE = /^memory-[0-9a-f]{32}(?:~u-(?:[0-9a-f]{24}|none))?\.md$/

async function memoryNotes(root: string): Promise<string[]> {
  try {
    const names = (await readdir(dirname(root))).filter((n) => MEMORY_NOTE.test(n) && isOpenAccountName(n))
    return names.map((n) => join(dirname(root), n))
  } catch {
    return []
  }
}

/**
 * Erases those stores and probes them again. Never reports success while anything remains: `failed` names the stores
 * (ids only, never a path) that could not be fully removed. Only Métis-owned names are touched in the meetings folder:
 * this owner's `.brain*` store, its `.backup-v1` copy, preserved copies and escrow, never a user's notes.
 */
export async function eraseDeleteAllResidue(
  host: Pick<ErasureHost, 'userData' | 'partitionId' | 'brainRoot'>
): Promise<{ ok: boolean; failed: DataStoreId[] }> {
  const failed: DataStoreId[] = []
  const root = host.brainRoot()
  const brainSwept = await removeAll(await brainSiblings(root))
  if (brainSwept.failed || (await brainSiblings(root)).length > 0) failed.push('brain-backup')
  if ((await removeAll(await memoryNotes(root))).failed) failed.push('user-memory')
  const copies = await keptCopies(host).catch(() => null)
  if (!copies || (await removeAll(copies)).failed) failed.push('meeting-drafts')
  for (const id of [...DELETE_ALL_RESIDUE_PATH_STORES, ...DELETE_ALL_PERSONAL_STORES]) {
    const found = DATA_STORES.find((e) => e.id === id)
    if (!found) {
      failed.push(id)
      continue
    }
    // With no verified partition these files cannot be named: that only matters if any are on disk.
    if (!pathsOf(found, host)) {
      const folders = (found.partitionPaths ?? []).map((p) => join(host.userData(), p.split('/')[0]))
      const kept = await Promise.all(
        folders.map((folder) =>
          readdir(folder).then(
            (names) => names.length,
            () => 0
          )
        )
      )
      if (kept.some((count) => count > 0)) failed.push(id)
      continue
    }
    const eraser = isAccountStore(id)
      ? accountEraser(id, host)
      : id === 'voiceprints'
        ? voiceprintEraser(found, host)
        : pathEraser(found, host)
    let bad = false
    try {
      bad = (await eraser.erase()).outcome === 'failed' || ((await eraser.present?.()) ?? false)
    } catch {
      bad = true
    }
    if (bad) failed.push(id)
  }
  return { ok: failed.length === 0, failed: [...new Set(failed)] }
}

/** The erasers keyed by inventory id. A `delete` row with no entry here is reported `failed` by the orchestrator. */
export function createProductionErasers(host: ErasureHost): Partial<Record<DataStoreId, StoreEraser>> {
  const entry = (id: DataStoreId): DataStoreEntry => {
    const found = DATA_STORES.find((e) => e.id === id)
    if (!found) throw new Error('unknown data store')
    return found
  }
  const hook = (run: () => Promise<void> | void): StoreEraser => ({
    async erase() {
      await run()
      return { outcome: 'erased' }
    }
  })
  // The root is taken once: the sweep and the check after it must look at the store this run started on.
  const brain: StoreEraser = {
    async erase() {
      const root = host.brainRoot()
      const purged = await host.purgeBrain()
      const swept = await removeAll(await brainSiblings(root))
      const left = await brainSiblings(root)
      return { outcome: !purged.ok || swept.failed || left.length > 0 ? 'failed' : 'erased', count: swept.removed }
    },
    async present() {
      return (await brainSiblings(host.brainRoot())).length > 0
    }
  }
  return {
    meetings: {
      async erase() {
        const result = await host.deleteMeetings(() => ownerCurrent(host))
        if (!result.ok || result.failed > 0) return { outcome: 'failed', count: result.deleted }
        return { outcome: result.deleted > 0 ? 'erased' : 'nothing', count: result.deleted }
      },
      present: async () => (await host.meetingCount()) > 0
    },
    'meeting-drafts': {
      async erase() {
        return outcomeOf(await removeAll(await leftovers(host)))
      },
      async present() {
        return (await leftovers(host)).length > 0
      }
    },
    'meeting-journal': accountEraser('meeting-journal', host),
    'meeting-audio': accountEraser('meeting-audio', host),
    'save-receipts': accountEraser('save-receipts', host),
    'import-jobs': pathEraser(entry('import-jobs'), host),
    'dictation-memory': pathEraser(entry('dictation-memory'), host),
    'dictation-assist': pathEraser(entry('dictation-assist'), host),
    brain,
    'brain-backup': brain,
    'brain-preserved': brain,
    wiki: {
      async erase() {
        return { outcome: (await host.removeWiki()).ok ? 'erased' : 'failed' }
      }
    },
    graph: pathEraser(entry('graph'), host, () => host.purgeGraph()),
    assistants: pathEraser(entry('assistants'), host),
    'user-memory': pathEraser(entry('user-memory'), host),
    'live-coach-consent': pathEraser(entry('live-coach-consent'), host),
    'live-coach-brief': pathEraser(entry('live-coach-brief'), host),
    'general-answer-cache': pathEraser(entry('general-answer-cache'), host, () => host.clearAnswerCache?.()),
    'onboarding-interview': pathEraser(entry('onboarding-interview'), host),
    conversations: pathEraser(entry('conversations'), host),
    'conversation-workspace': pathEraser(entry('conversation-workspace'), host),
    'context-snapshots': pathEraser(entry('context-snapshots'), host),
    'connector-accounts': pathEraser(entry('connector-accounts'), host),
    'custom-mcp': pathEraser(entry('custom-mcp'), host),
    'desktop-tasks': pathEraser(entry('desktop-tasks'), host),
    'desktop-task-acks': pathEraser(entry('desktop-task-acks'), host),
    voiceprints: voiceprintEraser(entry('voiceprints'), host),
    'artifacts-registry': hook(() => host.clearArtifacts()),
    'operator-outbox': hook(() => host.purgeOperatorQueue()),
    'feedback-outbox': pathEraser(entry('feedback-outbox'), host),
    'feedback-tickets': pathEraser(entry('feedback-tickets'), host),
    'mcp-push-queue': pathEraser(entry('mcp-push-queue'), host),
    'history-cache': hook(() => host.clearHistoryCache()),
    'settings-damaged': prefixEraser(DAMAGED_SETTINGS_PREFIX, host),
    'locked-profiles': prefixEraser(RECOVERY_FOLDER_PREFIX, host),
    'crash-logs': {
      async erase() {
        return outcomeOf(await removeAll(await crashLogs(host)))
      },
      async present() {
        return (await crashLogs(host)).length > 0
      }
    },
    'crashpad-minidumps': {
      async erase() {
        return outcomeOf(await removeAll(await minidumps(host)))
      },
      async present() {
        return (await minidumps(host)).length > 0
      }
    },
    'stall-bundles': pathEraser(entry('stall-bundles'), host),
    'responsiveness-report': pathEraser(entry('responsiveness-report'), host),
    'time-saved-log': pathEraser(entry('time-saved-log'), host),
    'upgrade-receipts': pathEraser(entry('upgrade-receipts'), host),
    'export-receipts': pathEraser(entry('export-receipts'), host),
    'teams-notice-told': pathEraser(entry('teams-notice-told'), host),
    'teams-presence-active': pathEraser(entry('teams-presence-active'), host),
    'teams-transcripts-synced': pathEraser(entry('teams-transcripts-synced'), host),
    'coach-dreaming': pathEraser(entry('coach-dreaming'), host),
    'metis-workflows': pathEraser(entry('metis-workflows'), host),
    'main-log': {
      async erase() {
        await host.clearMainLog()
        return { outcome: (await host.rotatedMainLogPresent?.()) ? 'failed' : 'erased' }
      },
      async present() {
        return (await host.rotatedMainLogPresent?.()) ?? false
      }
    },
    credentials: {
      async erase() {
        const receipt = await host.runCredentialCleanup()
        return { outcome: receipt.failed > 0 ? 'failed' : 'erased' }
      }
    }
  }
}

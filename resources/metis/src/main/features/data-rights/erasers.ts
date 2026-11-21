/**
 * The production erasers (Métis 2.12 G82). One per `delete` row of the data-store inventory, keyed by `DataStoreId`.
 *
 * Whole-file and whole-folder stores are removed by the paths the inventory itself names (`paths`, and `partitionPaths`
 * for the files that belong to one memory partition), so there is no second list to drift. Stores that already have an
 * eraser in their own module (meetings, brain, wiki, graph, operator outbox, task browser, artifacts, history cache,
 * credentials) are reached through the `ErasureHost`, which the lifecycle wiring fills from those modules. Nothing here
 * imports Electron, and every outcome is a count or a token: a path or an error never leaves an eraser.
 *
 * Scope: a partition-bound file is only ever this owner's (`{pid}` is the partition in force); the other owners'
 * `.brain-p-*` folders and partition files are never listed, let alone removed. An eraser that is still running when
 * the partition goes away stops before it reaches another store or the Operator.
 */
import { readdir, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { DATA_STORES, type DataStoreEntry, type DataStoreId } from '@shared/data-store-inventory'
import type { EraserOutcome, StoreEraser } from './erasure-orchestrator'
import { resetVoiceprintCaches } from '../../speaker-id-cache'
import { VOICEPRINT_QUARANTINE } from '../../speaker-voiceprint-store'
import { MEETING_PRINTS_QUARANTINE } from '../speaker-identity'
import { RENDERER_LOCAL_KEYS } from './renderer-local-keys'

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
  purgeBrain(): { ok: boolean }
  removeWiki(): { ok: boolean }
  purgeGraph(): void
  clearArtifacts(): void
  clearHistoryCache(): void
  clearTaskBrowserProfile(): Promise<boolean>
  purgeOperatorQueue(): void
  /** CAP-41 data rights: asks the Operator to erase this person's meeting claims, deliveries and audit rows. Absent in a host with none. */
  eraseOperatorMeetingData?(): Promise<EraserOutcome>
  clearMainLog(): Promise<void>
  /** Clears Chromium Local Storage for the default session, including the renderer flag keys. */
  clearRendererStorage?(): Promise<void>
  /** True while the rotated main.old.log is on disk (G95 P-06). Absent in a host with no rotated log to report. */
  rotatedMainLogPresent?(): Promise<boolean>
  /** Clears settings.profile name and jobTitle (stored as profile.role). */
  clearSettingsProfile?(): boolean
  settingsProfilePresent?(): boolean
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

/** Absolute paths one inventory row names under userData, for the partition in force. */
export function pathsOf(entry: DataStoreEntry, host: Pick<ErasureHost, 'userData' | 'partitionId'>): string[] | null {
  const out = (entry.paths ?? []).map((p) => join(host.userData(), p))
  if (entry.partitionPaths?.length) {
    const pid = host.partitionId()
    if (!pid || !/^(?:legacy|[0-9a-f]{24})$/.test(pid)) return null
    for (const p of entry.partitionPaths) out.push(join(host.userData(), p.replace('{pid}', pid)))
  }
  return out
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
      const result = await removeAll(paths)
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

/** Notes the meeting participant filed under `Inbox/` in the meetings folder (CAP-41); the folder's other files are not ours. */
const OWN_PARTICIPANT_NOTE = /^participant-notes-[0-9a-f]{32}\.md$/

async function participantNotes(host: ErasureHost): Promise<string[]> {
  try {
    const dir = join(host.meetingsFolder(), 'Inbox')
    return (await readdir(dir)).filter((n) => OWN_PARTICIPANT_NOTE.test(n)).map((n) => join(dir, n))
  } catch {
    return []
  }
}

/** Drafts and half-written saves Métis itself leaves in the meetings folder. */
const OWN_LEFTOVER = /^(?:\.autosave-draft-.*\.md|.+\.md\.[0-9a-f]+\.tmp)$/

async function leftovers(host: ErasureHost): Promise<string[]> {
  try {
    const folder = host.meetingsFolder()
    return (await readdir(folder)).filter((n) => OWN_LEFTOVER.test(n)).map((n) => join(folder, n))
  } catch {
    return []
  }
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
  const quarantines = [VOICEPRINT_QUARANTINE, MEETING_PRINTS_QUARANTINE]
  return {
    ...inner,
    async erase() {
      resetVoiceprintCaches()
      await removeAll(quarantines.map((name) => join(host.userData(), name)))
      return inner.erase()
    }
  }
}

/** Stores the one-button "Delete all my data" flow (recall:deleteAll) used to leave behind: the Métis-owned backup of the brain
 *  in the meetings folder (synced to cloud storage) and the userData stores that hold quotes, voices and activity. */
const DELETE_ALL_RESIDUE_PATH_STORES = [
  'voiceprints',
  'voiceprint-meetings',
  'import-jobs',
  'time-saved-log',
  'meeting-journal',
  'save-receipts'
] as const satisfies readonly DataStoreId[]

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
  for (const id of DELETE_ALL_RESIDUE_PATH_STORES) {
    const found = DATA_STORES.find((e) => e.id === id)
    if (!found) {
      failed.push(id)
      continue
    }
    const eraser = id === 'voiceprints' ? voiceprintEraser(found, host) : pathEraser(found, host)
    let bad = false
    try {
      bad = (await eraser.erase()).outcome === 'failed' || ((await eraser.present?.()) ?? false)
    } catch {
      bad = true
    }
    if (bad) failed.push(id)
  }
  return { ok: failed.length === 0, failed }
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
      const purged = host.purgeBrain()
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
    'participant-notes': {
      async erase() {
        const local = outcomeOf(await removeAll(await participantNotes(host)))
        if (!host.eraseOperatorMeetingData) return local
        // Once the pinned partition is gone the Operator would erase under whatever identity the seat has now: not this owner's.
        if (!ownerCurrent(host)) return { outcome: 'failed', count: local.count }
        // The Operator's copy is part of the same erasure: a failure there fails the row, a deletion there counts as erased.
        let remote: EraserOutcome
        try {
          remote = await host.eraseOperatorMeetingData()
        } catch {
          remote = 'failed'
        }
        if (remote === 'failed' || local.outcome === 'failed') return { outcome: 'failed', count: local.count }
        if (remote === 'erased' && local.outcome === 'nothing') return { outcome: 'erased', count: local.count }
        return local
      },
      async present() {
        return (await participantNotes(host)).length > 0
      }
    },
    'meeting-drafts': {
      async erase() {
        return outcomeOf(await removeAll(await leftovers(host)))
      },
      async present() {
        return (await leftovers(host)).length > 0
      }
    },
    'meeting-journal': pathEraser(entry('meeting-journal'), host),
    'save-receipts': pathEraser(entry('save-receipts'), host),
    'import-jobs': pathEraser(entry('import-jobs'), host),
    'dictation-memory': pathEraser(entry('dictation-memory'), host),
    brain,
    'brain-backup': brain,
    'brain-preserved': brain,
    wiki: {
      async erase() {
        return { outcome: host.removeWiki().ok ? 'erased' : 'failed' }
      }
    },
    graph: pathEraser(entry('graph'), host, () => host.purgeGraph()),
    assistants: pathEraser(entry('assistants'), host),
    'user-memory': pathEraser(entry('user-memory'), host),
    'live-coach-consent': pathEraser(entry('live-coach-consent'), host),
    'live-coach-brief': pathEraser(entry('live-coach-brief'), host),
    'onboarding-interview': pathEraser(entry('onboarding-interview'), host),
    suggestions: pathEraser(entry('suggestions'), host),
    routines: pathEraser(entry('routines'), host),
    conversations: pathEraser(entry('conversations'), host),
    'conversation-workspace': pathEraser(entry('conversation-workspace'), host),
    'context-snapshots': pathEraser(entry('context-snapshots'), host),
    'connector-accounts': pathEraser(entry('connector-accounts'), host),
    'custom-mcp': pathEraser(entry('custom-mcp'), host),
    'm365-research': pathEraser(entry('m365-research'), host),
    'desktop-tasks': pathEraser(entry('desktop-tasks'), host),
    'desktop-task-acks': pathEraser(entry('desktop-task-acks'), host),
    'computer-control-receipts': pathEraser(entry('computer-control-receipts'), host),
    voiceprints: voiceprintEraser(entry('voiceprints'), host),
    'voiceprint-meetings': pathEraser(entry('voiceprint-meetings'), host),
    'renderer-local': {
      async erase() {
        if (!host.clearRendererStorage) return { outcome: 'failed' }
        await host.clearRendererStorage()
        return { outcome: 'erased', count: RENDERER_LOCAL_KEYS.length }
      }
    },
    'artifacts-registry': hook(() => host.clearArtifacts()),
    'task-browser-profile': {
      async erase() {
        return { outcome: (await host.clearTaskBrowserProfile()) ? 'erased' : 'failed' }
      }
    },
    'operator-outbox': hook(() => host.purgeOperatorQueue()),
    'mcp-push-queue': pathEraser(entry('mcp-push-queue'), host),
    'history-cache': hook(() => host.clearHistoryCache()),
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
    'window-visibility': pathEraser(entry('window-visibility'), host),
    'time-saved-log': pathEraser(entry('time-saved-log'), host),
    'upgrade-receipts': pathEraser(entry('upgrade-receipts'), host),
    'export-receipts': pathEraser(entry('export-receipts'), host),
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
    },
    'settings-profile': {
      async erase() {
        // Clears settings profile.name and jobTitle (stored as profile.role).
        if (!host.clearSettingsProfile) return { outcome: 'failed' }
        return { outcome: host.clearSettingsProfile() ? 'erased' : 'failed' }
      },
      async present() {
        return host.settingsProfilePresent?.() ?? false
      }
    }
  }
}

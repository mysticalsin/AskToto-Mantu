/**
 * IPC handlers for read-only external history imports (Zoom local recordings,
 * transcript/audio folders, and external dictation archives such as flow.sqlite).
 * Every handler is guarded by sender-auth.ts (main-window top frame).
 */
import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import {
  importDictationArchive,
  importTranscriptFolder,
  scanZoomRecordings,
  type DictationSqliteReader,
  type ImportedDictationEntry,
  type ImportedTranscriptItem,
  type ImportedZoomMeeting
} from '../features/import/external-history-importer'
import type { ImportSaveResult } from '../features/import/save-imported-meetings'
import { SenderRefusal, type AuthorizeSender, type SenderEventLike } from './sender-auth'

export const EXTERNAL_IMPORT_IPC = {
  scanSources: 'import:scan-sources',
  runZoom: 'import:run-zoom',
  runFolder: 'import:run-folder',
  runDictationArchive: 'import:run-dictation-archive'
} as const

export interface ExternalImportSummary {
  ok: boolean
  cancelled?: boolean
  imported: number
  skipped: number
  empty?: number
  /** Recordings with no transcript, left out. */
  untranscribed?: number
  /** Company policy keeps no transcript, so their audio cannot be turned into text either. */
  audioImportBlocked?: boolean
  /** Items found but not saved; the next import tries them again. */
  failed?: number
  /** Items left out because auto-delete would remove them again. */
  expired?: number
  scanned: number
  errors?: string[]
  error?: string
}

export interface ExternalImportSourcesSnapshot {
  ok: boolean
  sources?: {
    zoomDir: string | null
    zoomCount: number
    dictationArchivePath: string | null
  }
  error?: string
}

export interface ExternalImportIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  authorizeSender: AuthorizeSender
  requireAuth?: () => boolean
  defaultZoomDir?: string
  defaultDictationArchivePaths?: readonly string[]
  pickDirectory?: (title: string) => Promise<string | null>
  pickArchiveFile?: (title: string) => Promise<string | null>
  sqliteReader?: DictationSqliteReader
  recordingImportBlocked?: () => boolean
  getExistingHashes?: () => Promise<ReadonlySet<string>>
  persistZoomMeetings?: (items: readonly ImportedZoomMeeting[]) => Promise<ImportSaveResult | void>
  persistTranscripts?: (items: readonly ImportedTranscriptItem[]) => Promise<ImportSaveResult | void>
  persistDictations?: (items: readonly ImportedDictationEntry[]) => Promise<ImportSaveResult | void>
}

const OptionalPathPayloadSchema = z
  .object({
    path: z
      .string()
      .trim()
      .min(1)
      .max(2048)
      .refine((value) => !value.includes('\0'), 'Invalid path.')
      .optional()
  })
  .strict()
  .optional()

const SYSTEM_DIALOG_REQUIRED_ERROR = 'Choose a folder/archive through the system dialog.'

function normalizeAllowlistedPath(target: string): string {
  return resolve(target)
}

function emptyImportFailure(error: string): ExternalImportSummary {
  return { ok: false, imported: 0, skipped: 0, scanned: 0, error }
}

function resolveAllowlistedRequest(requested: string, allowed: ReadonlySet<string>): string | null {
  const normalized = normalizeAllowlistedPath(requested)
  return allowed.has(normalized) ? normalized : null
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

function meetingImportSummary(
  res: {
    items: readonly unknown[]
    skipped: number
    empty?: number
    untranscribed?: number
    scanned: number
    errors: string[]
  },
  saved: ImportSaveResult | void
): ExternalImportSummary {
  const failed = saved?.failed ?? 0
  const expired = saved?.expired ?? 0
  const imported = res.items.length - failed - expired
  const nothingSaved = failed > 0 && imported === 0
  const error =
    saved?.error ??
    (nothingSaved ? `Could not save ${failed === 1 ? '1 item' : `${failed} items`}. Try again.` : res.errors[0])
  return {
    ok: !nothingSaved && (res.errors.length === 0 || imported + res.skipped + expired + (res.untranscribed ?? 0) > 0),
    imported,
    skipped: res.skipped,
    scanned: res.scanned,
    ...(res.empty ? { empty: res.empty } : {}),
    ...(res.untranscribed ? { untranscribed: res.untranscribed } : {}),
    ...(failed ? { failed } : {}),
    ...(expired ? { expired } : {}),
    ...(res.errors.length > 0 ? { errors: res.errors } : {}),
    ...(error ? { error } : {})
  }
}

export function registerExternalImportIpc(deps: ExternalImportIpcDeps): void {
  const { ipcMain } = deps
  const defaultZoomDir = deps.defaultZoomDir ?? join(homedir(), 'Documents', 'Zoom')
  const defaultArchivePaths = deps.defaultDictationArchivePaths ?? []
  // Only paths minted by main-owned defaults, scanSources, or a native dialog picker may be imported.
  const allowedZoomDirs = new Set<string>([normalizeAllowlistedPath(defaultZoomDir)])
  const allowedFolderDirs = new Set<string>()
  const allowedArchivePaths = new Set<string>(defaultArchivePaths.map(normalizeAllowlistedPath))

  const guard = (event: IpcMainInvokeEvent, surface: string): boolean => {
    try {
      deps.authorizeSender(event as unknown as SenderEventLike, {
        surface: `externalImport.${surface}`,
        requireOwner: true,
        allowedFrames: 'main-window-top'
      })
    } catch (error) {
      if (error instanceof SenderRefusal && error.reason === 'signed-out') return false
      throw error
    }
    return deps.requireAuth ? deps.requireAuth() : true
  }

  // One import at a time: a second one would look up what is already imported before the first has noted it, and save
  // the same files twice. The card's own busy mark ends when Settings is closed.
  let importing = false
  const handleImport = (
    kind: 'runZoom' | 'runFolder' | 'runDictationArchive',
    run: (raw: unknown) => Promise<ExternalImportSummary>
  ): void => {
    ipcMain.handle(EXTERNAL_IMPORT_IPC[kind], async (event, raw): Promise<ExternalImportSummary> => {
      if (!guard(event, kind)) return emptyImportFailure('Sign in first to import history.')
      if (importing) return emptyImportFailure('An import is already running. Try again when it is done.')
      importing = true
      try {
        return await run(raw)
      } finally {
        importing = false
      }
    })
  }

  ipcMain.handle(EXTERNAL_IMPORT_IPC.scanSources, async (event): Promise<ExternalImportSourcesSnapshot> => {
    if (!guard(event, 'scanSources')) {
      return { ok: false, error: 'Sign in first to scan local import sources.' }
    }

    let zoomDir: string | null = null
    let zoomCount = 0
    if (await pathExists(defaultZoomDir)) {
      zoomDir = defaultZoomDir
      allowedZoomDirs.add(normalizeAllowlistedPath(defaultZoomDir))
      const existingHashes = deps.getExistingHashes ? await deps.getExistingHashes() : undefined
      const scanned = await scanZoomRecordings(defaultZoomDir, { existingHashes })
      zoomCount = scanned.items.length
    }

    let dictationArchivePath: string | null = null
    for (const candidate of defaultArchivePaths) {
      if (await pathExists(candidate)) {
        dictationArchivePath = candidate
        allowedArchivePaths.add(normalizeAllowlistedPath(candidate))
        break
      }
    }

    return {
      ok: true,
      sources: { zoomDir, zoomCount, dictationArchivePath }
    }
  })

  handleImport('runZoom', async (raw) => {
    const parsed = OptionalPathPayloadSchema.safeParse(raw)
    if (!parsed.success) {
      return { ok: false, imported: 0, skipped: 0, scanned: 0, error: 'Invalid folder path.' }
    }

    let targetDir: string | null = null
    if (parsed.data?.path) {
      targetDir = resolveAllowlistedRequest(parsed.data.path, allowedZoomDirs)
      if (!targetDir) return emptyImportFailure(SYSTEM_DIALOG_REQUIRED_ERROR)
    } else if (deps.pickDirectory) {
      targetDir = await deps.pickDirectory('Select Zoom recordings folder')
      if (!targetDir) return { ok: true, cancelled: true, imported: 0, skipped: 0, scanned: 0 }
      allowedZoomDirs.add(normalizeAllowlistedPath(targetDir))
    } else if (await pathExists(defaultZoomDir)) {
      targetDir = defaultZoomDir
      allowedZoomDirs.add(normalizeAllowlistedPath(defaultZoomDir))
    } else {
      return emptyImportFailure('No Zoom recordings folder found.')
    }

    const existingHashes = deps.getExistingHashes ? await deps.getExistingHashes() : undefined
    const res = await scanZoomRecordings(targetDir, { existingHashes })
    const saved = res.items.length > 0 ? await deps.persistZoomMeetings?.(res.items) : undefined
    const blocked = Boolean(res.untranscribed) && deps.recordingImportBlocked?.() === true
    return { ...meetingImportSummary(res, saved), ...(blocked ? { audioImportBlocked: true } : {}) }
  })

  handleImport('runFolder', async (raw) => {
    const parsed = OptionalPathPayloadSchema.safeParse(raw)
    if (!parsed.success) {
      return { ok: false, imported: 0, skipped: 0, scanned: 0, error: 'Invalid folder path.' }
    }

    let targetDir: string | null = null
    if (parsed.data?.path) {
      targetDir = resolveAllowlistedRequest(parsed.data.path, allowedFolderDirs)
      if (!targetDir) return emptyImportFailure(SYSTEM_DIALOG_REQUIRED_ERROR)
    } else {
      if (!deps.pickDirectory) {
        return emptyImportFailure('Choose a folder to import.')
      }
      targetDir = await deps.pickDirectory('Select transcript or audio folder')
      if (!targetDir) return { ok: true, cancelled: true, imported: 0, skipped: 0, scanned: 0 }
      allowedFolderDirs.add(normalizeAllowlistedPath(targetDir))
    }

    const existingHashes = deps.getExistingHashes ? await deps.getExistingHashes() : undefined
    const res = await importTranscriptFolder(targetDir, { existingHashes })
    const saved = res.items.length > 0 ? await deps.persistTranscripts?.(res.items) : undefined
    return meetingImportSummary(res, saved)
  })

  handleImport('runDictationArchive', async (raw) => {
    const parsed = OptionalPathPayloadSchema.safeParse(raw)
    if (!parsed.success) {
      return { ok: false, imported: 0, skipped: 0, scanned: 0, error: 'Invalid archive path.' }
    }

    let targetFile: string | null = null
    if (parsed.data?.path) {
      targetFile = resolveAllowlistedRequest(parsed.data.path, allowedArchivePaths)
      if (!targetFile) return emptyImportFailure(SYSTEM_DIALOG_REQUIRED_ERROR)
    } else {
      if (!deps.pickArchiveFile) {
        return emptyImportFailure('Choose an external dictation database (flow.sqlite), JSON, or CSV archive.')
      }
      targetFile = await deps.pickArchiveFile('Select external dictation database (flow.sqlite, JSON, or CSV)')
      if (!targetFile) return { ok: true, cancelled: true, imported: 0, skipped: 0, scanned: 0 }
      allowedArchivePaths.add(normalizeAllowlistedPath(targetFile))
    }

    const existingHashes = deps.getExistingHashes ? await deps.getExistingHashes() : undefined
    const res = await importDictationArchive(targetFile, deps.sqliteReader, { existingHashes })
    const saved = res.items.length > 0 ? await deps.persistDictations?.(res.items) : undefined
    // A row the memo file cannot hold is only counted: it would not save on a second try either.
    const failed = saved?.failed ?? 0
    return {
      ok: res.errors.length === 0,
      imported: res.items.length - failed,
      skipped: res.skipped,
      scanned: res.scanned,
      ...(res.empty ? { empty: res.empty } : {}),
      ...(failed ? { failed } : {}),
      ...(res.errors.length > 0 ? { errors: res.errors, error: res.errors[0] } : {})
    }
  })
}

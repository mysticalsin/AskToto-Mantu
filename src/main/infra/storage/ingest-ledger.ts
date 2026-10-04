import { mkdir, readFile, rm, stat } from 'node:fs/promises'
import { readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createHash } from 'node:crypto'
import { app } from 'electron'
import type { Settings } from '@shared/ipc'
import {
  BRAIN_SCHEMA_VERSION,
  BrainIndexSchema,
  type BrainIndex,
  type IndexUnavailableCause
} from '@shared/brain'
import { decodeSavedResult, writeSaved } from '../../transcripts'
import { auditLog } from '../../logger'
import { resolveMeetingsFolder } from './paths'

export type IngestLedgerMode = Settings['ingestLedgerMode']

export type IngestLedgerLoad =
  | { kind: 'ready'; index: BrainIndex }
  | { kind: 'absent' }
  | { kind: 'corrupt' }
  | { kind: 'unavailable'; cause: IndexUnavailableCause; detail?: string }

export type IngestLedgerResolved = {
  load: IngestLedgerLoad
  mtimeMs: number
  size: number
}

/** Shipped selection uses the effective profile settings; environment aliases never select a mode. */
export function ingestLedgerMode(settings: Pick<Settings, 'ingestLedgerMode'>): IngestLedgerMode {
  const mode = settings.ingestLedgerMode
  return mode === 'expand' || mode === 'switch' ? mode : 'legacy'
}

let modeAudited = false

/** Call after userData setup and initLogging. A failed initialization may retry without losing the record. */
export function auditIngestLedgerModeOnce(settings: Pick<Settings, 'ingestLedgerMode'>): void {
  if (modeAudited) return
  auditLog('brain.ingest_ledger.mode', { mode: ingestLedgerMode(settings) })
  modeAudited = true
}

export function userDataIngestLedgerPath(settings: Settings): string {
  const folderKey = createHash('sha256').update(resolveMeetingsFolder(settings)).digest('hex').slice(0, 16)
  return join(app.getPath('userData'), 'brain', `index-${folderKey}.json`)
}

export function deleteCurrentUserDataIngestLedger(settings: Settings): void {
  rmSync(userDataIngestLedgerPath(settings), { force: true })
}

/** Erase only filenames owned by the ledger rollout; rebuild keeps its quarantine copies. */
export function deleteAllUserDataIngestLedgers(settings: Settings): void {
  const dir = dirname(userDataIngestLedgerPath(settings))
  deleteCurrentUserDataIngestLedger(settings)
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch (e) {
    if (errnoCode(e) === 'ENOENT') return
    throw e
  }
  const ledgerName = /^index-[0-9a-f]{16}\.json$/i
  const snapshotName = /^index\.corrupt-auto-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f]{6}\.json$/
  for (const name of names) {
    if (ledgerName.test(name) || snapshotName.test(name)) rmSync(join(dir, name), { force: true })
  }
}

export function activeIngestLedgerPath(settings: Settings, legacyPath: string, mode = ingestLedgerMode(settings)): string {
  return mode === 'switch' ? userDataIngestLedgerPath(settings) : legacyPath
}

export function classifyIngestLedgerBytes(buf: Buffer): IngestLedgerLoad {
  if (buf.length === 0) return { kind: 'absent' }
  const decoded = decodeSavedResult(buf)
  if (!decoded.ok) return { kind: 'unavailable', cause: 'undecryptable', detail: decoded.reason }
  let raw: unknown
  try {
    raw = JSON.parse(decoded.text)
  } catch {
    return { kind: 'corrupt' }
  }
  const v = (raw as { schema_version?: unknown } | null)?.schema_version
  if (typeof v === 'number' && v > BRAIN_SCHEMA_VERSION) return { kind: 'unavailable', cause: 'unsupported' }
  const parsed = BrainIndexSchema.safeParse(raw)
  if (parsed.success) return { kind: 'ready', index: parsed.data }
  return { kind: 'corrupt' }
}

function errnoCode(e: unknown): string | undefined {
  return (e as NodeJS.ErrnoException).code
}

/** The caller excludes expired I/O failures from cached; unchanged decode failures never retry. */
export function readIngestLedgerPathSync(p: string, cached?: IngestLedgerResolved): IngestLedgerResolved {
  let current: ReturnType<typeof statSync>
  try {
    current = statSync(p)
  } catch (e) {
    if (errnoCode(e) === 'ENOENT') return { load: { kind: 'absent' }, mtimeMs: -1, size: -1 }
    return { load: { kind: 'unavailable', cause: 'io', detail: errnoCode(e) }, mtimeMs: -1, size: -1 }
  }
  if (cached && cached.mtimeMs === current.mtimeMs && cached.size === current.size) return cached
  try {
    return { load: classifyIngestLedgerBytes(readFileSync(p)), mtimeMs: current.mtimeMs, size: current.size }
  } catch (e) {
    if (errnoCode(e) === 'ENOENT') return { load: { kind: 'absent' }, mtimeMs: -1, size: -1 }
    return { load: { kind: 'unavailable', cause: 'io', detail: errnoCode(e) }, mtimeMs: current.mtimeMs, size: current.size }
  }
}

export async function readIngestLedgerPath(p: string, cached?: IngestLedgerResolved): Promise<IngestLedgerResolved> {
  let current: Awaited<ReturnType<typeof stat>>
  try {
    current = await stat(p)
  } catch (e) {
    if (errnoCode(e) === 'ENOENT') return { load: { kind: 'absent' }, mtimeMs: -1, size: -1 }
    return { load: { kind: 'unavailable', cause: 'io', detail: errnoCode(e) }, mtimeMs: -1, size: -1 }
  }
  if (cached && cached.mtimeMs === current.mtimeMs && cached.size === current.size) return cached
  try {
    return {
      load: classifyIngestLedgerBytes(await readFile(p)),
      mtimeMs: current.mtimeMs,
      size: current.size
    }
  } catch (e) {
    if (errnoCode(e) === 'ENOENT') return { load: { kind: 'absent' }, mtimeMs: -1, size: -1 }
    return { load: { kind: 'unavailable', cause: 'io', detail: errnoCode(e) }, mtimeMs: current.mtimeMs, size: current.size }
  }
}

export async function readUserDataIngestLedger(settings: Settings, cached?: IngestLedgerResolved): Promise<IngestLedgerResolved> {
  return readIngestLedgerPath(userDataIngestLedgerPath(settings), cached)
}

export async function seedUserDataIngestLedgerFromLegacy(
  settings: Settings,
  legacyPath: string,
  legacyIndex?: BrainIndex
): Promise<IngestLedgerResolved> {
  if (!legacyIndex) {
    const legacy = await readIngestLedgerPath(legacyPath)
    if (legacy.load.kind !== 'ready') {
      const load = legacy.load.kind === 'corrupt' ? { kind: 'unavailable', cause: 'corrupt-kept' } as const : legacy.load
      return { ...legacy, load }
    }
    legacyIndex = legacy.load.index
  }
  const userDataPath = userDataIngestLedgerPath(settings)
  try {
    await mkdir(dirname(userDataPath), { recursive: true })
    await writeSaved(userDataPath, JSON.stringify(legacyIndex, null, 2), !!settings.encryptTranscripts)
    const current = await stat(userDataPath)
    return { load: { kind: 'ready', index: legacyIndex }, mtimeMs: current.mtimeMs, size: current.size }
  } catch (e) {
    return { load: { kind: 'unavailable', cause: 'io', detail: errnoCode(e) }, mtimeMs: -1, size: -1 }
  }
}

export async function deleteUserDataIngestLedger(settings: Settings): Promise<void> {
  await rm(userDataIngestLedgerPath(settings), { force: true })
}

export async function writeIngestLedger(settings: Settings, legacyPath: string, value: BrainIndex): Promise<void> {
  const mode = ingestLedgerMode(settings)
  const body = JSON.stringify(value, null, 2)
  const userDataPath = userDataIngestLedgerPath(settings)
  if (mode === 'switch') {
    await mkdir(dirname(userDataPath), { recursive: true })
    await writeSaved(userDataPath, body, !!settings.encryptTranscripts)
    return
  }
  await mkdir(dirname(legacyPath), { recursive: true })
  if (mode === 'expand') {
    try {
      const mirror = classifyIngestLedgerBytes(await readFile(userDataPath))
      if (mirror.kind === 'unavailable') throw new Error(`userData ingest ledger is read-only (${mirror.cause})`)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
  }
  await writeSaved(legacyPath, body, !!settings.encryptTranscripts)
  if (mode === 'expand') {
    await mkdir(dirname(userDataPath), { recursive: true })
    await writeSaved(userDataPath, body, !!settings.encryptTranscripts)
  }
}

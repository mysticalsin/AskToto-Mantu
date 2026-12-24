import {
  closeSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  renameSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join, basename, dirname } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import type { PreservedBrainIndexCopy, Settings } from '@shared/ipc'
import { OKF_DIR_NAME, OKF_MANIFEST_FILE } from './okf-mirror'
import { invalidateMatchKeyDir, resetMatchKeyCacheForTests } from './match-key-cache'
import {
  BrainIndexSchema,
  BrainGraphSchema,
  PersonEntitySchema,
  AccountEntitySchema,
  DealEntitySchema,
  MeetingExtractionSchema,
  BRAIN_SCHEMA_VERSION,
  type BrainIndex,
  type BrainGraph,
  type PersonEntity,
  type AccountEntity,
  type DealEntity,
  type MeetingExtraction,
  type IndexUnavailableCause
} from '@shared/brain'
import { resolveMeetingsFolder, readSavedFile, writeSaved, decodeSavedResult, envelopeKeyKind } from '../transcripts'
import { classifyAll, storageAt } from '../infra/storage/meetings-storage'
import { mapWithConcurrency } from '../infra/concurrency'
import { mainLog, auditLog } from '../logger'
import { fileKeyState, isKeychainAvailable } from '../secrets'
import { cloneEntity } from './entity-values'
import { indexUnavailableMessage } from './index-messages'
import { migrateAccount, migrateDeal, migratePerson } from './entity-migrate'
import { HUMAN_MARKS_FILE, recordDealOutcomeMark } from './human-marks'
import { DEAL_DECISIONS_FILE, clearDealDecisionOnOutcomeChange, type DealKeyResolver } from './deal-decisions'
import { BRAIN_ROOT_KEPT_FILES, brainDir, brainPreservedRelDir, brainRelDir } from './brain-root'
import { assertMemoryOpen, noteStorePurge } from '../memory-partition/memory-access'
export {
  MAX_BRAIN_ENTITY_SNAPSHOT_BYTES,
  readBrainEntityFingerprint,
  readBrainEntitySnapshot,
  type BrainEntityByKind,
  type BrainEntityKind,
  type BrainEntitySnapshot
} from './entity-snapshot'

export { cloneEntity }
export {
  commitmentKey,
  eqAmount,
  eqStrict,
  eqVelocity,
  outranks,
  pushSuperseded,
  pushUnique,
  slugify
} from './entity-values'
export type { SupersededEntry } from './entity-values'

/** Brain store — JSON under the partition root (`.brain/` for the adopting owner) in the meetings folder, same encryption policy. */
export { brainDir }

function ensureDirs(settings: Settings): string {
  assertMemoryOpen() // no store is created for an owner that is not verified and active
  const root = brainDir(settings)
  for (const d of [
    root,
    join(root, 'meetings'),
    join(root, 'entities', 'person'),
    join(root, 'entities', 'account'),
    join(root, 'entities', 'deal')
  ]) {
    if (!existsSync(d)) mkdirSync(d, { recursive: true })
  }
  return root
}

// Per-file parse cache validated by (mtimeMs, ctimeMs, size), mirroring the proven pattern in recall.ts (readCache).
// Three independent pollers (Mantu Intelligence dashboard status, RecallView's brain badge, the full
// brainRead dataset) hit these same index/graph/entity files every 3-10s — without this, every poll
// re-read + decrypted + JSON.parsed + zod-validated every file from scratch. A stat() replaces that full
// round trip when the file is unchanged; any mtime/ctime/size change (including our own writes, see writeJson
// below) re-reads. Failed parses/decodes are NEVER cached so a transient placeholder, locked keystore, or
// sharing violation can never poison the cache or masquerade as an absent file.
interface JsonCacheEntry {
  mtimeMs: number
  ctimeMs?: number
  size: number
  bytes: number
  value: unknown
}
const jsonCache = new Map<string, JsonCacheEntry>()
const JSON_CACHE_MAX = 2000 // safety valve — see recall.ts's identical guard
const JSON_CACHE_MAX_BYTES = 16 * 1024 * 1024 // 16 MB resident budget for 8 GB laptops
let jsonCacheBytes = 0

function deleteJsonCacheKey(key: string): void {
  const existing = jsonCache.get(key)
  if (!existing) return
  jsonCache.delete(key)
  jsonCacheBytes = Math.max(0, jsonCacheBytes - existing.bytes)
}

function touchJsonCache(key: string, entry: { mtimeMs: number; ctimeMs?: number; size: number; value: unknown }): void {
  deleteJsonCacheKey(key)
  const bytes = Math.max(256, entry.size)
  // Never let one huge extraction push out the whole working set.
  if (bytes > JSON_CACHE_MAX_BYTES) return
  while (jsonCache.size >= JSON_CACHE_MAX || jsonCacheBytes + bytes > JSON_CACHE_MAX_BYTES) {
    const oldestKey = jsonCache.keys().next().value
    if (oldestKey === undefined) break
    deleteJsonCacheKey(oldestKey)
  }
  jsonCache.set(key, { ...entry, bytes })
  jsonCacheBytes += bytes
}

/** Bumps on every writeJson. Receipt Mode's match-key cache must not rely on directory mtime alone:
 *  a same-ms rewrite (alias added to an existing entity) can leave mtime unchanged on a busy disk. */
let _writeGen = 0
export const brainWriteGeneration = (): number => _writeGen
/** For a removal, which writes nothing: no answer kept or being built from before it counts afterwards. */
export const countBrainRemoval = (): number => ++_writeGen

// Exported (unchanged otherwise) so the correction engine (src/main/brain/corrections.ts) can read/write
// brain-relative JSON that doesn't fit a strict entity schema — a merged-away entity's tombstone
// ({schema_version, id, merged_into}) and the `.brain/corrections.json` journal itself both go through
// these, inheriting the exact same cache/encryption semantics as every typed accessor below.
export function readJson<T>(settings: Settings, rel: string, parse: (v: unknown) => T): T | null {
  const p = join(brainDir(settings), rel)
  let mtimeMs: number
  let ctimeMs: number
  let size: number
  try {
    const st = statSync(p)
    mtimeMs = st.mtimeMs
    ctimeMs = st.ctimeMs
    size = st.size
  } catch {
    deleteJsonCacheKey(p)
    return null
  }
  const hit = jsonCache.get(p)
  if (hit && hit.mtimeMs === mtimeMs && hit.ctimeMs === ctimeMs && hit.size === size) {
    touchJsonCache(p, hit)
    return hit.value as T
  }
  let value: T
  try {
    value = parse(JSON.parse(readSavedFile(p)))
  } catch {
    // Transient sharing violation, unhydrated placeholder, locked keystore, or corrupt bytes:
    // never poison jsonCache with null so the next read retries once the file recovers.
    deleteJsonCacheKey(p)
    return null
  }
  touchJsonCache(p, { mtimeMs, ctimeMs, size, value })
  return value
}

type BrainFileLoad<T> = { status: 'ok'; value: T | null } | { status: 'unavailable' }

export async function loadJson<T>(
  settings: Settings,
  rel: string,
  parse: (v: unknown) => T
): Promise<BrainFileLoad<T>> {
  const root = brainRelDir()
  const p = join(brainDir(settings, root), rel)
  const gateway = storageAt(resolveMeetingsFolder(settings))
  const path = join(root, rel)
  const genBefore = _writeGen
  const fileClass = (await classifyAll(gateway, [path])).get(path)
  if (!fileClass || fileClass.status === 'missing') {
    deleteJsonCacheKey(p)
    return { status: 'ok', value: null }
  }
  if (!('version' in fileClass)) return { status: 'unavailable' }
  const { mtimeMs, ctimeMs, size } = fileClass.version
  const hit = jsonCache.get(p)
  if (hit && hit.mtimeMs === mtimeMs && hit.ctimeMs === ctimeMs && hit.size === size) {
    touchJsonCache(p, hit)
    return { status: 'ok', value: hit.value as T | null }
  }
  if (fileClass.status !== 'ok') return { status: 'unavailable' }
  const read = await gateway.read(path)
  if (read.status === 'missing') {
    deleteJsonCacheKey(p)
    return { status: 'ok', value: null }
  }
  if (read.status !== 'ok') return { status: 'unavailable' }
  let value: T
  try {
    const decoded = decodeSavedResult(read.bytes)
    if (!decoded.ok) {
      deleteJsonCacheKey(p)
      return { status: 'unavailable' }
    }
    value = parse(JSON.parse(decoded.text))
  } catch {
    deleteJsonCacheKey(p)
    return { status: 'unavailable' }
  }
  // Drop stale in-flight cache population if writeJson ran concurrently during the read.
  if (_writeGen === genBefore) {
    touchJsonCache(p, { mtimeMs, ctimeMs, size, value })
  }
  return { status: 'ok', value }
}

/**
 * Batched equivalent of `loadJson`: classifies all relative paths in ONE storage-gateway call, serves
 * unchanged files straight from the stat-validated `jsonCache`, and reads only changed/uncached files
 * with bounded concurrency. Cuts up to 500 per-file classify round-trips down to 1.
 */
export async function loadJsonBatch<T>(
  settings: Settings,
  rels: readonly string[],
  parse: (v: unknown, rel: string) => T,
  concurrency = 16
): Promise<Array<T | null>> {
  if (rels.length === 0) return []
  const root = brainRelDir()
  const baseDir = brainDir(settings, root)
  const gateway = storageAt(resolveMeetingsFolder(settings))
  const paths = rels.map((rel) => join(root, rel))
  const genBefore = _writeGen
  const classes = await classifyAll(gateway, paths)
  const results = await mapWithConcurrency(rels, concurrency, async (rel, idx) => {
    const path = paths[idx] as string
    const p = join(baseDir, rel)
    const fileClass = classes.get(path)
    if (!fileClass || fileClass.status === 'missing') {
      deleteJsonCacheKey(p)
      return null
    }
    if (!('version' in fileClass)) return null
    const { mtimeMs, ctimeMs, size } = fileClass.version
    const hit = jsonCache.get(p)
    if (hit && hit.mtimeMs === mtimeMs && hit.ctimeMs === ctimeMs && hit.size === size) {
      touchJsonCache(p, hit)
      return hit.value as T | null
    }
    if (fileClass.status !== 'ok') return null
    const read = await gateway.read(path)
    if (read.status === 'missing') {
      deleteJsonCacheKey(p)
      return null
    }
    if (read.status !== 'ok') return null
    let value: T
    try {
      const decoded = decodeSavedResult(read.bytes)
      if (!decoded.ok) {
        deleteJsonCacheKey(p)
        return null
      }
      value = parse(JSON.parse(decoded.text), rel)
    } catch {
      deleteJsonCacheKey(p)
      return null
    }
    if (_writeGen === genBefore) {
      touchJsonCache(p, { mtimeMs, ctimeMs, size, value })
    }
    return value
  })
  return results.map((item) => item ?? null)
}

async function listBrainNames(settings: Settings, relDir: string): Promise<string[] | null> {
  const listing = await storageAt(resolveMeetingsFolder(settings)).list(join(brainRelDir(), relDir))
  if (listing.status === 'ok') return listing.names
  return listing.status === 'missing' ? [] : null
}

export async function writeJson(
  settings: Settings,
  rel: string,
  value: unknown,
  opts?: { bumpWriteGen?: boolean }
): Promise<void> {
  ensureDirs(settings)
  const p = join(brainDir(settings), rel)
  // Asked again at the rename: a purge that landed while the bytes were being written must not see them land.
  await writeSaved(p, JSON.stringify(value, null, 2), !!settings.encryptTranscripts, () => assertMemoryOpen())
  // Invalidate rather than pre-populate: `value` is the pre-serialize object, not necessarily what a fresh parse of
  // the written JSON yields (zod defaults and transforms), and mtime alone can miss a same-mtime write-then-read.
  deleteJsonCacheKey(p)
  if (opts?.bumpWriteGen !== false) _writeGen += 1
}

// MI-2.5 Fix C: the ONE serialization lane every read-modify-write mutation of `.brain/` entity files
// (account/person/deal/graph — none of which have their own per-file lock the way index.json has via
// ingest.ts's own indexLock) must go through. Before this fix, ingest.ts's in-flight backfill/ingest jobs
// serialized against a PRIVATE module-level `ingestChain` promise that corrections.ts's five correction
// mutations (rename/merge/unmerge/field-pin/commitment-reject) never joined — a correction running
// concurrently with an in-flight backfill could lose an update or resurrect a tombstoned entity (a
// backfill job that captured its alias map before a merge writing the pre-merge entity back over it).
// Lives here, not in ingest.ts, for the same import-cycle reason as commitmentKey/pushUnique/outranks
// above: corrections.ts cannot import from ingest.ts (ingest.ts already imports FROM corrections.ts), so
// the ONE primitive both files' mutations must share has to sit below both, not inside either.
export let entityMutationLock: Promise<void> = Promise.resolve()
export function withEntityLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = entityMutationLock.then(fn)
  // Never let a rejection wedge the lane for the next caller — mirrors ingest.ts's own indexLock
  // (`indexLock = run.catch(() => {})`), which this replaces as the ingest side's own serialization lane.
  entityMutationLock = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

// ── One-time backup before the first v2 write into a brain that still has v1 files ──────────────────
//
// Belt-and-suspenders for the migration above: before ANY v2-shaped entity file lands in a `.brain/`
// directory that currently holds v1 files, the whole directory is snapshotted to `.brain.backup-v1`
// once. Copies files exactly as they sit on disk (respects encryption — an encrypted file's ATKENC
// envelope is copied verbatim, never decrypted/re-encrypted). Memoized per brainDir so a long backfill
// (many sequential entity writes) only pays for the existence check once it knows the answer.
const backupHandled = new Set<string>()

function isV1EntityFile(path: string): boolean {
  try {
    const raw = JSON.parse(readSavedFile(path)) as { schema_version?: number }
    return raw.schema_version !== 2
  } catch {
    return true // unreadable/corrupt — can't prove it's v2, so err toward including it in the safety copy
  }
}

function brainHasV1Entities(settings: Settings): boolean {
  const root = brainDir(settings)
  for (const kind of ['person', 'account', 'deal'] as const) {
    const dir = join(root, 'entities', kind)
    if (!existsSync(dir)) continue
    for (const f of readdirSync(dir)) {
      if (f.endsWith('.json') && isV1EntityFile(join(dir, f))) return true
    }
  }
  return false
}

// Exported so corrections.ts's raw (schema-unchecked) tombstone writes get the same one-time v1 safety
// copy as writePerson/writeAccount/writeDeal below — a merge can tombstone an entity file in a brain
// that still has other not-yet-migrated v1 files sitting alongside it.
export function ensureV1Backup(settings: Settings): void {
  const root = brainDir(settings)
  if (backupHandled.has(root)) return
  const backup = `${root}.backup-v1`
  if (existsSync(backup)) {
    backupHandled.add(root) // a complete backup already exists (see the atomic tmp+rename below)
    return
  }
  if (!brainHasV1Entities(settings)) {
    backupHandled.add(root) // nothing to back up — also memoize, so this scan isn't repeated on every write
    return
  }
  // MI-2.5 Fix H: copy to a TEMP sibling dir first, then rename atomically into the final `.backup-v1`
  // name — mirrors writeSaved's own tmp+rename convention. This is what makes `existsSync(backup)` above
  // a trustworthy "the backup is complete" signal: a cpSync that throws partway (a dataless OneDrive
  // Files-On-Demand placeholder, an AV lock) never leaves anything at the FINAL name, so the next write's
  // retry sees no backup and tries again from scratch — instead of the pre-fix bug, where a half-copied
  // `.backup-v1` DIRECTORY already existing at the final name was silently treated as "done", hiding an
  // incomplete safety copy forever (backupHandled was also marked BEFORE the attempt, compounding it).
  const tmp = `${backup}.tmp-${randomBytes(6).toString('hex')}`
  try {
    cpSync(root, tmp, { recursive: true })
    renameSync(tmp, backup)
    backupHandled.add(root) // memoize success only now — never before the backup is verifiably complete
  } catch (e) {
    try {
      if (existsSync(tmp)) rmSync(tmp, { recursive: true, force: true }) // no orphaned partial copy left behind
    } catch {
      /* best-effort cleanup of the failed partial copy */
    }
    console.warn(
      '[brain] could not create .brain.backup-v1 safety copy before v2 migration — will retry on the next write:',
      e
    )
    // Deliberately NOT memoized and NOT re-thrown: a v1 safety net failing must not permanently block
    // every future correction/entity write until a human intervenes (a hard-refuse would do exactly
    // that, since OneDrive/AV holds are often transient) — the next write's own ensureV1Backup call
    // retries the copy from scratch instead.
  }
}

// ── Brain index (index.json) ─ M2-0003 read/replace invariant ─────────────────────────────────────
// index.json is renamed or overwritten ONLY when this process fully decoded its current bytes (plaintext,
// or an envelope that authenticated under a key this device holds), or when no file exists. Bytes that
// could not be read, decrypted (another device's key, an unavailable keystore, damaged ciphertext — not
// distinguishable, so never distinguished) or parsed by this build's schema_version are left byte-identical
// and the index is read-only for the session. Decoded-but-invalid bytes are set aside, capped. Mirrors
// corrections.ts's parseJournalFile (absent / unreadable / corrupt / ok). See ticket M2-0003.

const INDEX_REL = 'index.json'
/** Only snapshots made by this scheme are counted. Legacy `index.corrupt-<ISO>.json` files (the pre-
 *  M2-0003 quarantine name) are never counted, renamed or deleted — every existing one stays exactly
 *  where it is. Keeps the `.corrupt-` infix every `.brain` reader already excludes from its own scans. */
const INDEX_AUTO_SNAPSHOT_PREFIX = 'index.corrupt-auto-'
export const INDEX_AUTO_SNAPSHOT_CAP = 5
/** Only an I/O failure is retried on a timer (e.g. a OneDrive dataless placeholder hydrating). A decode
 *  failure is not: retrying safeStorage on a timer risks Keychain prompts, and the bytes have not changed. */
export const INDEX_IO_RETRY_MS = 30_000

type IndexLoad =
  | { kind: 'ready'; index: BrainIndex }
  | { kind: 'absent' }
  | { kind: 'corrupt' } // decoded, but not a valid index for this build
  | { kind: 'unavailable'; cause: IndexUnavailableCause; detail?: string } // detail: log-only (errno / decode reason)
type ResolvedIndex = Exclude<IndexLoad, { kind: 'corrupt' }>

// Stable machine-readable refusal codes. Keep each string defined once here; both read-only and rebuild
// errors reference these constants so the public error matrix cannot drift by spelling.
export const BRAIN_INDEX_ERROR_CODE = {
  undecryptable: 'brain-index-undecryptable',
  io: 'brain-index-io',
  unsupportedVersion: 'brain-index-unsupported-version',
  corruptKept: 'brain-index-corrupt-kept',
  preserveFailed: 'brain-index-preserve-failed',
  changedDuringRebuild: 'brain-index-changed-during-rebuild',
  readableAgain: 'brain-index-readable-again',
  keystoreUnavailable: 'brain-index-keystore-unavailable'
} as const

const INDEX_UNAVAILABLE_CODE: Record<IndexUnavailableCause, string> = {
  undecryptable: BRAIN_INDEX_ERROR_CODE.undecryptable,
  io: BRAIN_INDEX_ERROR_CODE.io,
  unsupported: BRAIN_INDEX_ERROR_CODE.unsupportedVersion,
  'corrupt-kept': BRAIN_INDEX_ERROR_CODE.corruptKept
}

export class BrainIndexUnavailableError extends Error {
  override readonly name = 'BrainIndexUnavailableError'
  // NOT `cause` — that is Error.cause (ES2022).
  constructor(readonly unavailable: IndexUnavailableCause) {
    super(`brain index is read-only on this device (${INDEX_UNAVAILABLE_CODE[unavailable]})`)
  }
}

export type BrainIndexRebuildErrorCode =
  | typeof BRAIN_INDEX_ERROR_CODE.preserveFailed
  | typeof BRAIN_INDEX_ERROR_CODE.changedDuringRebuild
  | typeof BRAIN_INDEX_ERROR_CODE.readableAgain
  | typeof BRAIN_INDEX_ERROR_CODE.keystoreUnavailable
  | typeof BRAIN_INDEX_ERROR_CODE.unsupportedVersion

export class BrainIndexRebuildError extends Error {
  override readonly name = 'BrainIndexRebuildError'
  constructor(readonly code: BrainIndexRebuildErrorCode) {
    super(code)
  }
}

/** Pure classification of index.json bytes. No filesystem writes. */
export function classifyIndexBytes(buf: Buffer): IndexLoad {
  if (buf.length === 0) return { kind: 'absent' } // torn to zero bytes: nothing to preserve (unchanged)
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

// Stat-keyed memo, one entry per `.brain` dir's index.json. NOT session state: an entry is used only
// while (mtimeMs,size) still match the file on disk — it ends by itself the moment the bytes change
// (another device/owner rewrites them, an explicit purge), so nothing in memory ever outlives the file.
// The (-1,-1) key stands for "stat itself failed (non-ENOENT)".
type IndexCacheEntry = { mtimeMs: number; size: number; at: number; load: ResolvedIndex }
const indexCache = new Map<string, IndexCacheEntry>()
const deferBrainLogWrite = setImmediate
function enqueueBrainLogWrite(write: () => void): void {
  deferBrainLogWrite(() => {
    try {
      write()
    } catch {
      /* best-effort */
    }
  })
}

/** Node fs errors carry `.code` (ENOENT, ETIMEDOUT, …); anything else has none. */
function errnoCode(e: unknown): string | undefined {
  return (e as NodeJS.ErrnoException).code
}

/** True once a cached I/O-failure entry is old enough to retry. Decode failures never retry here — the
 *  bytes haven't changed, and polling safeStorage on a timer risks a Keychain-prompt storm. */
function ioRetryDue(entry: IndexCacheEntry): boolean {
  return entry.load.kind === 'unavailable' && entry.load.cause === 'io' && Date.now() - entry.at >= INDEX_IO_RETRY_MS
}

/** Logs and audits a NEW unavailable classification once (not once per poll), then caches it. */
function recordUnavailable(
  p: string,
  hit: IndexCacheEntry | undefined,
  mtimeMs: number,
  size: number,
  load: Extract<ResolvedIndex, { kind: 'unavailable' }>
): ResolvedIndex {
  const alreadyLogged = hit?.load.kind === 'unavailable' && hit.load.cause === load.cause
  if (!alreadyLogged) {
    enqueueBrainLogWrite(() =>
      mainLog.warn(
        `[brain] index.json can't be used on this device (${load.cause}${load.detail ? `: ${load.detail}` : ''}) - left untouched; indexing is paused until it can be read`
      )
    )
    auditLog('brain.index.unavailable', { cause: load.cause })
  }
  indexCache.set(p, { mtimeMs, size, at: Date.now(), load })
  return load
}

/**
 * Preserve DECODED-BUT-INVALID index.json bytes aside and let the app carry on with a rebuildable empty
 * index — the one case this process is certain the bytes are worthless (they authenticated under a key
 * this device holds; they are simply not a valid index for this build), so a rename is safe. Capped at
 * `INDEX_AUTO_SNAPSHOT_CAP` on disk, counting only this scheme's own `index.corrupt-auto-` prefix.
 */
function setAsideCorruptIndex(p: string): ResolvedIndex {
  const dir = dirname(p)
  let kept: number
  try {
    kept = readdirSync(dir).filter((f) => f.startsWith(INDEX_AUTO_SNAPSHOT_PREFIX)).length
  } catch (e) {
    return { kind: 'unavailable', cause: 'corrupt-kept', detail: errnoCode(e) }
  }
  if (kept >= INDEX_AUTO_SNAPSHOT_CAP)
    return { kind: 'unavailable', cause: 'corrupt-kept', detail: 'snapshot cap reached' }
  const to = join(
    dir,
    `${INDEX_AUTO_SNAPSHOT_PREFIX}${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}.json`
  )
  try {
    renameSync(p, to)
  } catch (e) {
    return { kind: 'unavailable', cause: 'corrupt-kept', detail: errnoCode(e) }
  }
  mainLog.warn(
    `[brain] index.json decoded but was not a valid index — preserved as ${basename(to)} (${kept + 1}/${INDEX_AUTO_SNAPSHOT_CAP}); it will be rebuilt from the transcripts`
  )
  auditLog('brain.index.quarantined', { kept: kept + 1, cap: INDEX_AUTO_SNAPSHOT_CAP })
  return { kind: 'absent' }
}

async function indexVersionChanged(
  gateway: ReturnType<typeof storageAt>,
  root: string,
  seen: { mtimeMs: number; size: number }
) {
  const rel = join(root, INDEX_REL)
  const now = (await classifyAll(gateway, [rel])).get(rel)
  return !now || !('version' in now) || now.version.mtimeMs !== seen.mtimeMs || now.version.size !== seen.size
}

function loadIndex(s: Settings): ResolvedIndex {
  const p = join(brainDir(s), INDEX_REL)
  const hit = indexCache.get(p)

  let mtimeMs: number
  let size: number
  try {
    const st = statSync(p)
    mtimeMs = st.mtimeMs
    size = st.size
  } catch (e) {
    if (errnoCode(e) === 'ENOENT') {
      indexCache.delete(p)
      return { kind: 'absent' }
    }
    return recordUnavailable(p, hit, -1, -1, { kind: 'unavailable', cause: 'io', detail: errnoCode(e) })
  }

  if (hit && hit.mtimeMs === mtimeMs && hit.size === size && !ioRetryDue(hit)) return hit.load

  let buf: Buffer
  try {
    buf = readFileSync(p)
  } catch (e) {
    const code = errnoCode(e)
    if (code === 'ENOENT') {
      indexCache.delete(p)
      return { kind: 'absent' }
    }
    return recordUnavailable(p, hit, mtimeMs, size, { kind: 'unavailable', cause: 'io', detail: code })
  }

  const classified = classifyIndexBytes(buf)
  const load: ResolvedIndex = classified.kind === 'corrupt' ? setAsideCorruptIndex(p) : classified

  if (load.kind === 'absent') {
    indexCache.delete(p)
    return load
  }
  if (load.kind === 'unavailable') return recordUnavailable(p, hit, mtimeMs, size, load)

  indexCache.set(p, { mtimeMs, size, at: Date.now(), load })
  return load
}

async function loadIndexAsync(s: Settings): Promise<ResolvedIndex> {
  const root = brainRelDir() // one partition for the whole read: the cache key and the file read can never disagree
  const indexRel = join(root, INDEX_REL)
  const p = join(brainDir(s, root), INDEX_REL)
  const hit = indexCache.get(p)
  const gateway = storageAt(resolveMeetingsFolder(s))
  const fileClass = (await classifyAll(gateway, [indexRel])).get(indexRel)
  if (!fileClass || fileClass.status === 'missing') {
    indexCache.delete(p)
    return { kind: 'absent' }
  }
  if (!('version' in fileClass)) {
    return recordUnavailable(p, hit, -1, -1, { kind: 'unavailable', cause: 'io', detail: fileClass.status })
  }
  const { mtimeMs, size } = fileClass.version
  if (hit && hit.mtimeMs === mtimeMs && hit.size === size && !ioRetryDue(hit)) return hit.load
  if (fileClass.status !== 'ok') {
    return recordUnavailable(p, hit, mtimeMs, size, { kind: 'unavailable', cause: 'io', detail: fileClass.status })
  }
  const read = await gateway.read(indexRel)
  if (read.status === 'missing') {
    indexCache.delete(p)
    return { kind: 'absent' }
  }
  if (read.status !== 'ok') {
    return recordUnavailable(p, hit, mtimeMs, size, { kind: 'unavailable', cause: 'io', detail: read.status })
  }
  const classified = classifyIndexBytes(read.bytes)
  // D8-9: quarantine only the bytes that were classified. If the file changed since (another device synced a
  // valid index), leave it alone and report io, uncached, so the next poll reads the new file.
  if (classified.kind === 'corrupt' && (await indexVersionChanged(gateway, root, read.version))) {
    indexCache.delete(p)
    return { kind: 'unavailable', cause: 'io', detail: 'changed' }
  }
  const load: ResolvedIndex = classified.kind === 'corrupt' ? setAsideCorruptIndex(p) : classified
  if (load.kind === 'absent') {
    indexCache.delete(p)
    return load
  }
  if (load.kind === 'unavailable') return recordUnavailable(p, hit, mtimeMs, size, load)
  indexCache.set(p, { mtimeMs, size, at: Date.now(), load })
  return load
}

/** The index, or an empty stand-in when there is none or it is read-only (see indexUnavailable). The
 *  stand-in can never be persisted over unreadable bytes: writeIndex refuses. Callers still clone before
 *  mutating (see updateIndex) — an unchanged file serves the same cached object on every call. */
export const readIndex = (s: Settings): BrainIndex => {
  const load = loadIndex(s)
  return load.kind === 'ready' ? load.index : BrainIndexSchema.parse({})
}

export const readIndexAsync = async (s: Settings): Promise<BrainIndex> => {
  const load = await loadIndexAsync(s)
  return load.kind === 'ready' ? load.index : BrainIndexSchema.parse({})
}

export const loadIndexForStatus = readIndexAsync

/** Non-null while an existing index.json cannot be used here: the index is read-only for the session. */
export function indexUnavailable(s: Settings): IndexUnavailableCause | null {
  const load = loadIndex(s)
  return load.kind === 'unavailable' ? load.cause : null
}

export async function indexUnavailableAsync(s: Settings): Promise<IndexUnavailableCause | null> {
  const load = await loadIndexAsync(s)
  return load.kind === 'unavailable' ? load.cause : null
}

export { indexUnavailableMessage }

export async function rebuildUnavailableError(
  s: Settings,
  opts?: { allowPreserveUnreadable?: boolean }
): Promise<string | null> {
  const cause = await indexUnavailableAsync(s)
  if (!cause || (cause === 'undecryptable' && opts?.allowPreserveUnreadable)) return null
  const kept = 'The index was kept, so no data was lost.'
  switch (cause) {
    case 'undecryptable':
    case 'io':
      return `Make sure this device can read the existing index (keychain/local key unlocked, file downloaded), then retry. ${kept} Nothing was changed.`
    case 'unsupported':
      return `${indexUnavailableMessage(cause)} ${kept} Update Métis, then retry.`
    case 'corrupt-kept':
      // The bytes may not have been set aside (rename failed) or the copy cap was hit: never purge them.
      return `${indexUnavailableMessage(cause)} ${kept} Remove older damaged-index copies (index.corrupt-auto-*) from the .brain folder or fix its permissions, then retry.`
  }
}

/** Fail-closed write: never replaces bytes this process could not fully decode. */
export async function writeIndex(s: Settings, v: BrainIndex): Promise<void> {
  const blocked = indexUnavailable(s)
  if (blocked) throw new BrainIndexUnavailableError(blocked)
  await writeJson(s, INDEX_REL, v)
  indexCache.delete(join(brainDir(s), INDEX_REL))
}

// ── Typed accessors ──────────────────────────────────────────────────────────
export const readGraph = (s: Settings): BrainGraph =>
  readJson(s, 'graph.json', (v) => BrainGraphSchema.parse(v)) ?? BrainGraphSchema.parse({})
export const loadGraph = async (s: Settings): Promise<BrainGraph> => {
  const loaded = await loadJson(s, 'graph.json', (v) => BrainGraphSchema.parse(v))
  return loaded.status === 'ok' && loaded.value ? loaded.value : BrainGraphSchema.parse({})
}
export const writeGraph = (s: Settings, v: BrainGraph): Promise<void> => writeJson(s, 'graph.json', v)

export const readMeetingExtraction = (s: Settings, fileSlug: string): MeetingExtraction | null =>
  readJson(s, join('meetings', `${fileSlug}.json`), (v) => MeetingExtractionSchema.parse(v))
export const loadMeetingExtraction = async (s: Settings, fileSlug: string): Promise<MeetingExtraction | null> => {
  const loaded = await loadJson(s, join('meetings', `${fileSlug}.json`), (v) => MeetingExtractionSchema.parse(v))
  return loaded.status === 'ok' ? loaded.value : null
}
export const writeMeetingExtraction = (s: Settings, fileSlug: string, v: MeetingExtraction): Promise<void> =>
  writeJson(s, join('meetings', `${fileSlug}.json`), v)

export const readPerson = (s: Settings, slug: string): PersonEntity | null =>
  readJson(s, join('entities', 'person', `${slug}.json`), (v) => migratePerson(PersonEntitySchema.parse(v), slug))
export const loadPerson = async (s: Settings, slug: string): Promise<PersonEntity | null> => {
  const loaded = await loadJson(s, join('entities', 'person', `${slug}.json`), (v) =>
    migratePerson(PersonEntitySchema.parse(v), slug)
  )
  return loaded.status === 'ok' ? loaded.value : null
}
export const writePerson = async (s: Settings, slug: string, v: PersonEntity): Promise<void> => {
  ensureV1Backup(s)
  await writeJson(s, join('entities', 'person', `${slug}.json`), v)
  // Receipt Mode match-key cache — alias edits must not wait on directory mtime (ask-path latency).
  invalidateMatchKeyDir(join(brainDir(s), 'entities', 'person'))
}

export const readAccount = (s: Settings, slug: string): AccountEntity | null =>
  readJson(s, join('entities', 'account', `${slug}.json`), (v) => migrateAccount(AccountEntitySchema.parse(v), slug))
export const loadAccount = async (s: Settings, slug: string): Promise<AccountEntity | null> => {
  const loaded = await loadJson(s, join('entities', 'account', `${slug}.json`), (v) =>
    migrateAccount(AccountEntitySchema.parse(v), slug)
  )
  return loaded.status === 'ok' ? loaded.value : null
}
export const loadAccountsBatch = async (s: Settings, slugs: readonly string[]): Promise<AccountEntity[]> => {
  if (slugs.length === 0) return []
  const rels = slugs.map((slug) => join('entities', 'account', `${slug}.json`))
  const slugByRel = new Map(rels.map((rel, i) => [rel, slugs[i] as string]))
  const loaded = await loadJsonBatch(s, rels, (v, rel) =>
    migrateAccount(AccountEntitySchema.parse(v), slugByRel.get(rel) ?? '')
  )
  return loaded.filter((a): a is AccountEntity => a !== null)
}
export const writeAccount = async (s: Settings, slug: string, v: AccountEntity): Promise<void> => {
  ensureV1Backup(s)
  await writeJson(s, join('entities', 'account', `${slug}.json`), v)
  invalidateMatchKeyDir(join(brainDir(s), 'entities', 'account'))
}

export const readDeal = (s: Settings, slug: string): DealEntity | null =>
  readJson(s, join('entities', 'deal', `${slug}.json`), (v) => migrateDeal(DealEntitySchema.parse(v), slug))
export const loadDeal = async (s: Settings, slug: string): Promise<DealEntity | null> => {
  const loaded = await loadJson(s, join('entities', 'deal', `${slug}.json`), (v) =>
    migrateDeal(DealEntitySchema.parse(v), slug)
  )
  return loaded.status === 'ok' ? loaded.value : null
}
export const writeDeal = async (s: Settings, slug: string, v: DealEntity): Promise<void> => {
  ensureV1Backup(s)
  await writeJson(s, join('entities', 'deal', `${slug}.json`), v)
  invalidateMatchKeyDir(join(brainDir(s), 'entities', 'deal'))
}

const ENTITY_NAMES_CAP = 500
/**
 * Canonical people/account NAMES ONLY, merged and deduped — feeds the renderer's ASR entity-casing bias
 * (brain:entityNames), which refreshes opportunistically on mount, not in response to a user action. That
 * makes this gateway-backed (M2-0031): a cloud-only or kernel-blocked entity file must be classified and
 * skipped, never opened on the main thread, or a mount racing a stuck sync device freezes the whole app.
 */
export async function loadEntityDisplayNames(s: Settings): Promise<{ names: string[] }> {
  const [personSlugs, accountSlugs] = await Promise.all([loadEntitySlugs(s, 'person'), loadEntitySlugs(s, 'account')])
  const entries = [
    ...personSlugs.map((slug) => ({ kind: 'person' as const, slug, rel: join('entities', 'person', `${slug}.json`) })),
    ...accountSlugs.map((slug) => ({
      kind: 'account' as const,
      slug,
      rel: join('entities', 'account', `${slug}.json`)
    }))
  ].slice(0, ENTITY_NAMES_CAP * 2)
  if (entries.length === 0) return { names: [] }
  const root = brainRelDir()
  const baseDir = brainDir(s, root)
  const gateway = storageAt(resolveMeetingsFolder(s))
  const paths = entries.map((e) => join(root, e.rel))
  const genBefore = _writeGen
  const classes = await classifyAll(gateway, paths)
  const names = new Set<string>()
  const CHUNK = 16
  for (let offset = 0; offset < entries.length && names.size < ENTITY_NAMES_CAP; offset += CHUNK) {
    const batch = entries.slice(offset, offset + CHUNK)
    const parsed = await Promise.all(
      batch.map(async (entry, i) => {
        const path = paths[offset + i] as string
        const p = join(baseDir, entry.rel)
        const fileClass = classes.get(path)
        if (!fileClass || fileClass.status === 'missing') {
          deleteJsonCacheKey(p)
          return null
        }
        if (!('version' in fileClass)) return null
        const { mtimeMs, ctimeMs, size } = fileClass.version
        const hit = jsonCache.get(p)
        if (hit && hit.mtimeMs === mtimeMs && hit.ctimeMs === ctimeMs && hit.size === size) {
          touchJsonCache(p, hit)
          return hit.value as { name?: string } | null
        }
        if (fileClass.status !== 'ok') return null
        const read = await gateway.read(path)
        if (read.status !== 'ok') return null
        try {
          const decoded = decodeSavedResult(read.bytes)
          if (!decoded.ok) {
            deleteJsonCacheKey(p)
            return null
          }
          const value =
            entry.kind === 'person'
              ? migratePerson(PersonEntitySchema.parse(JSON.parse(decoded.text)), entry.slug)
              : migrateAccount(AccountEntitySchema.parse(JSON.parse(decoded.text)), entry.slug)
          if (_writeGen === genBefore) touchJsonCache(p, { mtimeMs, ctimeMs, size, value })
          return value
        } catch {
          deleteJsonCacheKey(p)
          return null
        }
      })
    )
    for (const entity of parsed) {
      if (entity?.name) {
        names.add(entity.name)
        if (names.size >= ENTITY_NAMES_CAP) break
      }
    }
  }
  return { names: Array.from(names) }
}

/**
 * Set a deal's outcome (open/won/lost): the human closes the loop the LLM never may (see DealEntitySchema.outcome
 * in shared/brain.ts). Returns the updated entity, or null when no deal has that slug. A changed outcome also
 * clears a recorded decision (see clearDealDecisionOnOutcomeChange).
 *
 * MQA-085: takes `withEntityLock` like settleCommitment: the read-deal, mutate, write-deal round trip races an
 * in-flight ingest merge over the same file, and an unlocked "mark won" would be overwritten by the job's older
 * snapshot. Its only caller is the brain:setDealOutcome IPC handler, never the lane, so there is no re-entrancy.
 */
export async function setDealOutcome(
  s: Settings,
  dealSlug: string,
  outcome: DealEntity['outcome'],
  resolveDeal?: DealKeyResolver
): Promise<DealEntity | null> {
  return withEntityLock(async () => {
    const read = readDeal(s, dealSlug)
    if (!read) return null
    await clearDealDecisionOnOutcomeChange(s, dealSlug, outcome !== read.outcome, resolveDeal)
    await recordDealOutcomeMark(s, dealSlug, outcome) // D8-2: the human mark is durable first
    const deal = cloneEntity(read)
    deal.outcome = outcome
    await writeDeal(s, dealSlug, deal)
    return deal
  })
}

/** List entity slugs of a kind (file basenames sans .json). Sorted: readdirSync order is
 *  platform/filesystem-dependent, and readAliasMap iterates this — a stable order makes alias-key
 *  collision resolution (last write wins) deterministic across machines and runs. */
export function listEntities(s: Settings, kind: 'person' | 'account' | 'deal'): string[] {
  const dir = join(brainDir(s), 'entities', kind)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => basename(f, '.json'))
    .sort()
}

export async function loadEntitySlugs(s: Settings, kind: 'person' | 'account' | 'deal'): Promise<string[]> {
  return (
    (await listBrainNames(s, join('entities', kind)))
      ?.filter((f) => f.endsWith('.json'))
      .map((f) => basename(f, '.json'))
      .sort() ?? []
  )
}

export function listMeetingExtractions(s: Settings): string[] {
  const dir = join(brainDir(s), 'meetings')
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => basename(f, '.json'))
}

export async function loadMeetingExtractionSlugs(s: Settings): Promise<string[] | null> {
  const names = await listBrainNames(s, 'meetings')
  return names?.filter((f) => f.endsWith('.json')).map((f) => basename(f, '.json')) ?? null
}

/**
 * MQA-230: remove ONE meeting's stored extraction (.brain/meetings/<slug>.json) — the deleted meeting's
 * own derived cleartext (verbatim quotes, commitments, numeric facts). Needs no provider, so the delete
 * flow can run it synchronously instead of leaving this file to the deferred source refresh, which
 * no-ops for as long as no provider is usable. Best-effort like purgeBrain: never throws, returns
 * whether the file is gone (absent counts as gone — there is nothing left to erase).
 */
export function removeMeetingExtraction(s: Settings, fileSlug: string): { gone: boolean } {
  const p = join(brainDir(s), 'meetings', `${fileSlug}.json`)
  try {
    rmSync(p, { force: true })
  } catch {
    /* fall through to the existence check — a locked file reports gone:false */
  }
  deleteJsonCacheKey(p)
  return { gone: !existsSync(p) }
}

function hashBytes(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

function fsyncFilePath(p: string): void {
  const fd = openSync(p, 'r+')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function fsyncDirectoryIfSupported(p: string): void {
  if (process.platform === 'win32') return
  const fd = openSync(p, 'r')
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function preservedIndexDir(settings: Settings): string {
  return join(resolveMeetingsFolder(settings), brainPreservedRelDir())
}

function preservedIndexPath(settings: Settings, id: string): string {
  if (id !== basename(id) || !id.endsWith('.json') || !id.startsWith('index.')) {
    throw new Error('invalid preserved index id')
  }
  return join(preservedIndexDir(settings), id)
}

function isPreservedIndexName(name: string): boolean {
  return name.startsWith('index.') && name.endsWith('.json')
}

function preservedIndexRestorable(path: string): boolean {
  try {
    return classifyIndexBytes(readFileSync(path)).kind === 'ready'
  } catch {
    return false
  }
}

export function listPreservedBrainIndexes(settings: Settings): PreservedBrainIndexCopy[] {
  const dir = preservedIndexDir(settings)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter(isPreservedIndexName)
    .map((id): PreservedBrainIndexCopy | null => {
      try {
        const st = statSync(join(dir, id))
        if (!st.isFile()) return null
        return { id, createdAt: st.mtimeMs, size: st.size, restorable: preservedIndexRestorable(join(dir, id)) }
      } catch {
        return null
      }
    })
    .filter((copy): copy is PreservedBrainIndexCopy => copy !== null)
    .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
}

export function currentBrainIndexIsReadable(settings: Settings): boolean {
  try {
    return classifyIndexBytes(readFileSync(join(brainDir(settings), INDEX_REL))).kind === 'ready'
  } catch {
    return false
  }
}

function preserveCurrentIndexBeforeRestore(settings: Settings): void {
  const current = join(brainDir(settings), INDEX_REL)
  if (!existsSync(current)) return
  const preserveDir = preservedIndexDir(settings)
  const preservePath = join(
    preserveDir,
    `index.before-restore-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(3).toString('hex')}.json`
  )
  mkdirSync(preserveDir, { recursive: true })
  copyFileSync(current, preservePath, constants.COPYFILE_EXCL)
  fsyncFilePath(preservePath)
  fsyncDirectoryIfSupported(preserveDir)
}

export function restorePreservedBrainIndex(
  settings: Settings,
  id: string,
  opts: { allowReplaceReadable: boolean }
): { ok: boolean; error?: 'not-found' | 'not-restorable' | 'current-readable' | 'failed' } {
  let source: string
  try {
    source = preservedIndexPath(settings, id)
  } catch {
    return { ok: false, error: 'not-found' }
  }
  let sourceBytes: Buffer
  try {
    sourceBytes = readFileSync(source)
  } catch {
    return { ok: false, error: 'not-found' }
  }
  if (classifyIndexBytes(sourceBytes).kind !== 'ready') return { ok: false, error: 'not-restorable' }
  if (!opts.allowReplaceReadable && currentBrainIndexIsReadable(settings))
    return { ok: false, error: 'current-readable' }

  const root = brainDir(settings)
  const target = join(root, INDEX_REL)
  const tmp = join(root, `index.restore-${randomBytes(6).toString('hex')}.tmp`)
  try {
    mkdirSync(root, { recursive: true })
    preserveCurrentIndexBeforeRestore(settings)
    writeFileSync(tmp, sourceBytes, { flag: 'wx' })
    fsyncFilePath(tmp)
    renameSync(tmp, target)
    fsyncDirectoryIfSupported(root)
    indexCache.delete(target)
    _writeGen += 1
    return { ok: true }
  } catch {
    try {
      rmSync(tmp, { force: true })
    } catch {
      /* best-effort cleanup */
    }
    return { ok: false, error: 'failed' }
  }
}

export function deletePreservedBrainIndex(
  settings: Settings,
  id: string
): { ok: boolean; error?: 'not-found' | 'failed' } {
  let path: string
  try {
    path = preservedIndexPath(settings, id)
  } catch {
    return { ok: false, error: 'not-found' }
  }
  if (!existsSync(path)) return { ok: false, error: 'not-found' }
  try {
    rmSync(path, { force: true })
    return existsSync(path) ? { ok: false, error: 'failed' } : { ok: true }
  } catch {
    return { ok: false, error: 'failed' }
  }
}

function assertRebuildKeyContextAllowsPreserve(indexBytes: Buffer): void {
  const kind = envelopeKeyKind(indexBytes)
  if (kind === 'keychain') {
    if (process.env.ASKTOTO_LOCAL_KEYSTORE === '1' || !isKeychainAvailable()) {
      throw new BrainIndexRebuildError(BRAIN_INDEX_ERROR_CODE.keystoreUnavailable)
    }
    return
  }
  if (kind === 'file' && fileKeyState() === 'locked') {
    throw new BrainIndexRebuildError(BRAIN_INDEX_ERROR_CODE.keystoreUnavailable)
  }
}

function preserveUnreadableIndexBeforeRebuild(settings: Settings): void {
  const root = brainDir(settings)
  const indexPath = join(root, INDEX_REL)
  let indexBytes: Buffer
  try {
    indexBytes = readFileSync(indexPath)
  } catch (e) {
    if (errnoCode(e) === 'ENOENT') return
    throw new BrainIndexRebuildError(BRAIN_INDEX_ERROR_CODE.keystoreUnavailable)
  }
  const load = classifyIndexBytes(indexBytes)
  if (load.kind !== 'unavailable') return
  if (load.cause === 'unsupported') throw new BrainIndexRebuildError(BRAIN_INDEX_ERROR_CODE.unsupportedVersion)
  if (load.cause === 'io') throw new BrainIndexRebuildError(BRAIN_INDEX_ERROR_CODE.keystoreUnavailable)
  if (load.cause !== 'undecryptable') return
  assertRebuildKeyContextAllowsPreserve(indexBytes)

  const classifiedHash = hashBytes(indexBytes)
  const preserveDir = preservedIndexDir(settings)
  const preservePath = join(preserveDir, `index.unreadable-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  try {
    mkdirSync(preserveDir, { recursive: true })
    copyFileSync(indexPath, preservePath, constants.COPYFILE_EXCL)
    fsyncFilePath(preservePath)
    fsyncDirectoryIfSupported(preserveDir)
    if (hashBytes(readFileSync(preservePath)) !== classifiedHash) {
      throw new Error('preserved copy hash mismatch')
    }
  } catch {
    throw new BrainIndexRebuildError(BRAIN_INDEX_ERROR_CODE.preserveFailed)
  }

  let currentBytes: Buffer
  try {
    currentBytes = readFileSync(indexPath)
  } catch {
    throw new BrainIndexRebuildError(BRAIN_INDEX_ERROR_CODE.keystoreUnavailable)
  }
  if (hashBytes(currentBytes) !== classifiedHash)
    throw new BrainIndexRebuildError(BRAIN_INDEX_ERROR_CODE.changedDuringRebuild)
  const rechecked = classifyIndexBytes(currentBytes)
  if (rechecked.kind === 'ready' || rechecked.kind === 'corrupt')
    throw new BrainIndexRebuildError(BRAIN_INDEX_ERROR_CODE.readableAgain)
  if (rechecked.kind === 'unavailable' && rechecked.cause === 'unsupported') {
    throw new BrainIndexRebuildError(BRAIN_INDEX_ERROR_CODE.unsupportedVersion)
  }
}

// Human-authored root files a rebuild keeps (correction journal, human marks, deal decisions, erasure suppression list,
// Keep apart answers). Each is escrowed to a sibling `<root>.<stem>-preserve.json` across the wipe and restored after it.
const REBUILD_KEPT_ROOT_FILES = ['corrections.json', HUMAN_MARKS_FILE, DEAL_DECISIONS_FILE, ...BRAIN_ROOT_KEPT_FILES]

/**
 * Erase the entire `.brain/` store: every meeting extraction, entity file, the graph, and the index.
 *
 * Part of "Delete all Métis data": the brain IS the knowledge graph now, and it holds the most sensitive derived
 * data (named people, verbatim commitment quotes, stance trails). A wipe that leaves it on disk would break the
 * dialog's promise. Best-effort: never throws, so a locked file can't abort the surrounding meeting wipe.
 *
 * `preserveCorrections` (Task MI-2): brain:rebuildAll purges the DERIVED store and re-extracts everything, but the
 * human correction journal is not derived data. It is the record replayCorrections() needs, so a rebuild that
 * destroyed it would resurrect every merged-away entity. Delete all leaves this false on purpose: it promises
 * that everything goes. The journal's raw bytes are copied as they sit on disk, never re-encrypted.
 */
export function purgeBrain(
  settings: Settings,
  opts: { mode: 'rebuild'; preserveCorrections: boolean } | { mode: 'erase' }
): { ok: boolean } {
  const root = brainDir(settings)
  if (opts.mode === 'rebuild') preserveUnreadableIndexBeforeRebuild(settings)
  const escrowOf = (name: string): string => `${root}.${basename(name, '.json')}-preserve.json`
  const kept: string[] = []
  // A rebuild leaves the plain-text folder: our pages are already gone, the rest is the person's.
  const inPlace = opts.mode === 'rebuild' ? [OKF_DIR_NAME, OKF_MANIFEST_FILE] : []
  const rootNames = (): string[] => (existsSync(root) ? readdirSync(root) : [])
  const restoreKept = (): void => {
    mkdirSync(root, { recursive: true })
    for (const name of kept) {
      if (!existsSync(escrowOf(name))) continue
      cpSync(escrowOf(name), join(root, name))
      rmSync(escrowOf(name), { force: true })
    }
  }
  try {
    if (opts.mode === 'rebuild' && opts.preserveCorrections) {
      for (const name of REBUILD_KEPT_ROOT_FILES) {
        if (!existsSync(join(root, name))) continue
        cpSync(join(root, name), escrowOf(name))
        kept.push(name)
      }
    }
    const preservedDir = preservedIndexDir(settings)
    noteStorePurge() // work pinned before this wipe may not write into whatever replaces the store
    const names = rootNames()
    const stays = names.some((n) => inPlace.includes(n))
    const doomed = stays ? names.filter((n) => !inPlace.includes(n)).map((n) => join(root, n)) : [root]
    for (const path of doomed) rmSync(path, { recursive: true, force: true })
    if (opts.mode === 'erase') rmSync(preservedDir, { recursive: true, force: true })
    resetMatchKeyCacheForTests() // Receipt Mode must not match against a wiped corpus
    _writeGen += 1 // the cached alias map described the wiped entities
    if (kept.length > 0) restoreKept()
    // Success means nothing but what was meant to stay remains.
    const remaining = rootNames()
    const clean =
      remaining.every((n) => kept.includes(n) || inPlace.includes(n)) && kept.every((n) => remaining.includes(n))
    const gone = remaining.length > 0 || !existsSync(root)
    return { ok: clean && gone && (opts.mode !== 'erase' || !existsSync(preservedDir)) }
  } catch (e) {
    console.warn('[brain] purgeBrain: could not remove', root, e)
    // MI-2.5 Fix F: a mid-wipe failure (OneDrive/AV holding a file open partway through the recursive
    // delete) must never leave the correction journal recoverable ONLY under the escrow sibling name —
    // restore it into `root` here regardless of how far the failed wipe got (root may be fully gone,
    // partially emptied, or untouched). Best-effort and never throws out of this already-failing path;
    // the caller still gets `ok: false` either way and must abort rather than proceed with a rebuild atop
    // an unverified store.
    try {
      restoreKept()
    } catch (restoreErr) {
      console.warn('[brain] purgeBrain: could not restore preserved human files after failed wipe', restoreErr)
    }
    return { ok: false }
  }
}

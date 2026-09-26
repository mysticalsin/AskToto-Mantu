import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  renameSync,
  statSync,
  cpSync,
  writeFileSync
} from 'node:fs'
import { join, basename } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { Settings } from '@shared/ipc'
import { invalidateMatchKeyDir, resetMatchKeyCacheForTests } from './match-key-cache'
import {
  BrainIndexSchema,
  BrainGraphSchema,
  PersonEntitySchema,
  AccountEntitySchema,
  DealEntitySchema,
  MeetingExtractionSchema,
  type BrainIndex,
  type BrainGraph,
  type PersonEntity,
  type AccountEntity,
  type DealEntity,
  type MeetingExtraction,
  type Confidence,
  type ProvenantField
} from '@shared/brain'
import { resolveMeetingsFolder, readSavedFile, writeSaved, decodeSavedResult } from '../transcripts'
import { mainLog } from '../logger'
import { readInstallIdentity, peekInstallId } from '../license/install'

/**
 * Brain store — plain JSON files under `<meetings folder>/.brain/`.
 *
 * Lives NEXT TO the transcripts on purpose: it inherits the user's folder choice, OneDrive sync (so
 * Dust agents can read it as vault context), and — critically — the same at-rest encryption setting.
 * When encryptTranscripts is on, every brain file is written through the same ATKENC envelope as the
 * transcripts themselves (writeSaved/readSavedFile handle both forms transparently).
 */

export function brainDir(settings: Settings): string {
  return join(resolveMeetingsFolder(settings), '.brain')
}

// Windows reserved device names — a path whose basename (before the first '.') case-insensitively
// matches one of these fails to open at all, even for a tmp file, regardless of extension.
const WIN_RESERVED_NAMES = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9'
])

export function slugify(s: string): string {
  const full = s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // strip diacritics so "L'Oréal" and "L'Oreal" share a slug
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  // Two distinct long names that share an identical 60-char prefix would otherwise collide onto the
  // same slug and silently merge their entity files. Only truncate when needed, and disambiguate the
  // truncation with a short content hash so different long names still map to different slugs.
  const base =
    full.length > 60
      ? `${full.slice(0, 51)}-${createHash('sha256').update(full).digest('hex').slice(0, 8)}`
      : full
  // A slug that's a bare Windows reserved device name (CON, AUX, NUL, COM1-9, LPT1-9) can't be opened
  // as a file on Windows — not even the intermediate .tmp writeSaved creates, since the reserved check
  // is on the basename before the first '.'. Suffix deterministically so the slug stays stable.
  if (base && WIN_RESERVED_NAMES.has(base)) return `${base}-x`
  if (base) return base
  // A name written entirely in a non-Latin script (Chinese, Cyrillic, Arabic, pure emoji) or one
  // that's blank/whitespace-only collapses the ASCII pass above to '' — falling back to a fixed
  // 'unknown' would silently merge every such distinct entity into one shared file (a real
  // cross-account confidentiality bug for a tool whose job is per-account isolation). Instead, hash
  // the NFKC-normalized original name: deterministic (same name → same slug every time) and
  // collision-resistant (different names → different slugs) without ever touching the ASCII path above.
  const hash = createHash('sha256').update(s.normalize('NFKC')).digest('hex').slice(0, 8)
  return `x-${hash}`
}

/** Ledger identity for a commitment is its normalized TEXT — a promise re-spoken in a later meeting
 *  ("I'll send the deck", again) is the same obligation, not a second open row. The earliest-dated
 *  row wins (pushUnique keeps the first), so aging starts from when the promise was first made.
 *  Normalizes Unicode form (NFKC, so visually-identical composed/decomposed text matches), strips
 *  trailing sentence punctuation (a re-spoken "Send the deck." vs "send the deck" is one obligation),
 *  then case-folds and collapses whitespace. Lives here (beside slugify) rather than in ingest.ts so
 *  the correction engine (corrections.ts) can match commitments by the same key without a
 *  corrections.ts <-> ingest.ts import cycle (ingest.ts re-exports it for backward compatibility). */
export const commitmentKey = (text: string): string =>
  text
    .normalize('NFKC')
    .trim()
    .replace(/[.!?…]+$/u, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()

/** Push `item` onto `arr` only if no existing element shares its `key` — the de-dup primitive every
 *  compounding entity array (meetings, commitments, signals, aliases, graph edges...) is built with.
 *  Exported for the same reason as commitmentKey above: corrections.ts's entity-merge logic reuses the
 *  exact same de-dup semantics ingest.ts's mergeExtraction uses, instead of a second implementation. */
export const pushUnique = <T>(arr: T[], item: T, key: (t: T) => string): void => {
  if (!arr.some((x) => key(x) === key(item))) arr.push(item)
}

/** One entry in a ProvenantField's `superseded` history — see the ProvenantField doc comment in
 *  shared/brain.ts. Lives here (not ingest.ts) for the same import-cycle reason as commitmentKey/
 *  pushUnique above: corrections.ts's human-pin logic needs the identical history bookkeeping
 *  ingest.ts's mergeProvenant uses, and ingest.ts itself needs applyCorrections/readAliasMap FROM
 *  corrections.ts — so this shared piece has to sit below both, not inside either. */
// MI-4 review (mixed-tier superseded permutation): `confidence` is OPTIONAL so every entry ever written
// to disk before this field existed still parses — see the INFERRED fallback in `confOf` below, not a
// migration. Threading it through means `laterEntry`'s ordering key can finally match `outranks`'s
// (confidence tier first, then date, then source_file) instead of silently ignoring confidence — see
// `laterEntry`'s own doc comment for why the mismatch was a real bug, not just an inconsistency.
export type SupersededEntry<T> = { value: T; date: string; source_file: string; confidence?: Confidence }

// Legacy entries written before this field existed (and any caller that still omits it) carry no
// confidence slot at all — treated as the WEAKEST tier (INFERRED) for ordering purposes, never assumed
// EXTRACTED. This is a read-time interpretation only (no on-disk migration): an old entry simply loses
// every ordering tie-break to a same-value entry that DOES carry an explicit EXTRACTED confidence, which
// is the conservative, fail-safe default.
const confOf = <T>(e: SupersededEntry<T>): Confidence => e.confidence ?? 'INFERRED'

// MI-4 review fix: previously ordered by (date, source_file) ALONE, ignoring confidence entirely — a
// total order that could disagree with `outranks` (the SAME-named winner-selection order every merge
// path uses), so a mixed-confidence, same-value superseded set could keep the WRONG (weaker-confidence)
// sighting depending on which one happened to have a later date. Delegating to `outranks` here makes
// this the same single ordering key everywhere: confidence tier first, then date, then source_file.
const laterEntry = <T>(a: SupersededEntry<T>, b: SupersededEntry<T>): boolean =>
  outranks(
    { date: a.date, source_file: a.source_file, confidence: confOf(a) },
    { date: b.date, source_file: b.source_file, confidence: confOf(b) }
  )

// Date-comparison caveat (applies to `outranks` and `laterEntry`): comparison is lexical — correct for
// same-precision ISO-8601 strings, but a bare date sorts BELOW a full timestamp of the same day
// ("2026-01-15" < "2026-01-15T10:00:00Z"). ingestExtraction stamps whatever precision the transcript
// frontmatter carries, so mixed-precision same-day meetings resolve deterministically, though not
// strictly chronologically within the day.
//
// `outranks` is a TOTAL order for every case merge ever hits EXCEPT one: two candidates tied on
// (confidence tier, date, source_file) but carrying DIFFERENT values. That can only happen via
// sequential, index-guarded re-ingestion of a changed extraction for the exact same source_file+date
// (never via shuffled/parallel backfill, which always sees distinct source_file values) — a case this
// codebase never actually produces, so the tie is unreachable in practice, not merely unhandled.
//
// Lives here (with laterEntry/pushSuperseded) rather than in ingest.ts for the same import-cycle reason
// as everything else in this block: ingest.ts's mergeProvenant AND corrections.ts's merge-time provenance
// fold both rank machine-extracted candidates by this one order, and corrections.ts cannot import from
// ingest.ts.
export function outranks(
  a: { date: string; source_file: string; confidence: Confidence },
  b: { date: string; source_file: string; confidence: Confidence }
): boolean {
  const at = a.confidence === 'EXTRACTED' ? 1 : 0
  const bt = b.confidence === 'EXTRACTED' ? 1 : 0
  if (at !== bt) return at > bt
  if (a.date !== b.date) return a.date > b.date
  return a.source_file > b.source_file
}

/** Append `entry` to a field's superseded history, deduped per value (keeping the max-(confidence tier,
 *  date, source_file) sighting — MI-4: the same `outranks` order winner selection uses, via `laterEntry`
 *  above), never containing the current value, sorted by that same key descending and capped at 10. Used
 *  by BOTH ingest.ts's mergeProvenant (rank-gated: the incoming candidate only wins if it `outranks` what's
 *  held) and corrections.ts's field-pin (unconditional: a human pin always wins) — the two are genuinely
 *  different operations that happen to share this one history primitive. */
export function pushSuperseded<T>(
  list: SupersededEntry<T>[],
  entry: SupersededEntry<T>,
  currentValue: T,
  valuesEqual: (a: T, b: T) => boolean
): SupersededEntry<T>[] {
  const out: SupersededEntry<T>[] = []
  for (const e of [...list, entry]) {
    if (valuesEqual(e.value, currentValue)) continue // superseded holds only values DIFFERENT from current
    const i = out.findIndex((x) => valuesEqual(x.value, e.value))
    if (i === -1) out.push(e)
    else if (laterEntry(e, out[i])) out[i] = e // one entry per value — its most recent sighting
  }
  return out.sort((a, b) => (laterEntry(a, b) ? -1 : laterEntry(b, a) ? 1 : 0)).slice(0, 10)
}

/** Default value-equality for provenant fields whose value is a plain string/enum/nullable-enum
 *  (role, org, sector, stage, win_likelihood_band, close_date). */
export const eqStrict = <T>(a: T, b: T): boolean => a === b
/** Value-equality for the `velocity` provenant field's {signal, evidence} object shape. */
export const eqVelocity = (a: { signal: string; evidence: string }, b: { signal: string; evidence: string }): boolean =>
  a.signal === b.signal && a.evidence === b.evidence
/** Value-equality for the deal `amount` provenant field's {value, currency} object shape (MI-4). Lives
 *  here (not duplicated in ingest.ts/corrections.ts) for the same reason eqStrict/eqVelocity do — both
 *  modules' amount merges (mergeProvenant's extraction-time merge, pinProvenant's human-pin) need the
 *  identical equality rule so a value-identical re-confirmation is never miscounted as a change. */
export const eqAmount = (a: { value: number; currency: string }, b: { value: number; currency: string }): boolean =>
  a.value === b.value && a.currency === b.currency

function ensureDirs(settings: Settings): string {
  const root = brainDir(settings)
  for (const d of [root, join(root, 'meetings'), join(root, 'entities', 'person'), join(root, 'entities', 'account'), join(root, 'entities', 'deal')]) {
    if (!existsSync(d)) mkdirSync(d, { recursive: true })
  }
  return root
}

// Per-file parse cache validated by (mtimeMs, size), mirroring the proven pattern in recall.ts (readCache).
// Three independent pollers (Mantu Intelligence dashboard status, RecallView's brain badge, the full
// brainRead dataset) hit these same index/graph/entity files every 3-10s — without this, every poll
// re-read + decrypted + JSON.parsed + zod-validated every file from scratch. A stat() replaces that full
// round trip when the file is unchanged; any mtime/size change (including our own writes, see writeJson
// below) re-reads. Corrupt/absent files cache `null` too, so they stop costing repeated reads.
const jsonCache = new Map<string, { mtimeMs: number; size: number; value: unknown }>()
const JSON_CACHE_MAX = 2000 // safety valve — see recall.ts's identical guard

/** Bumps on every writeJson. Receipt Mode's match-key cache must not rely on directory mtime alone:
 *  a same-ms rewrite (alias added to an existing entity) can leave mtime unchanged on a busy disk. */
let _writeGen = 0
export function brainWriteGeneration(): number {
  return _writeGen
}

// Exported (unchanged otherwise) so the correction engine (src/main/brain/corrections.ts) can read/write
// brain-relative JSON that doesn't fit a strict entity schema — a merged-away entity's tombstone
// ({schema_version, id, merged_into}) and the `.brain/corrections.json` journal itself both go through
// these, inheriting the exact same cache/encryption semantics as every typed accessor below.
export function readJson<T>(settings: Settings, rel: string, parse: (v: unknown) => T): T | null {
  const p = join(brainDir(settings), rel)
  let mtimeMs: number
  let size: number
  try {
    const st = statSync(p)
    mtimeMs = st.mtimeMs
    size = st.size
  } catch {
    jsonCache.delete(p)
    return null
  }
  const hit = jsonCache.get(p)
  if (hit && hit.mtimeMs === mtimeMs && hit.size === size) return hit.value as T
  let value: T | null
  try {
    value = parse(JSON.parse(readSavedFile(p)))
  } catch {
    value = null // corrupt/undecryptable file — callers treat as absent; ingest will rewrite it
  }
  if (jsonCache.size >= JSON_CACHE_MAX) jsonCache.clear()
  jsonCache.set(p, { mtimeMs, size, value })
  return value
}

export async function writeJson(settings: Settings, rel: string, value: unknown): Promise<void> {
  ensureDirs(settings)
  const p = join(brainDir(settings), rel)
  await writeSaved(p, JSON.stringify(value, null, 2), !!settings.encryptTranscripts)
  // Invalidate rather than pre-populate: `value` here is the pre-serialize object, not necessarily
  // byte-identical to what a fresh parse() of the written JSON would yield (zod defaults/transforms) —
  // and relying on mtime alone risks a same-mtime rapid write-then-read on low-resolution filesystems.
  jsonCache.delete(p)
  _writeGen += 1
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
/** readJson's cache returns the SAME object reference on a repeat read of an unchanged file (keyed by
 *  path+mtime+size, not by caller) — mutating it in place silently edits every other holder of that
 *  reference, and leaves the cache advertising a value that was never persisted if the write then fails.
 *  Every read-modify-write below and in corrections.ts clones first, so it only ever owns the copy it
 *  writes. Lives here beside withEntityLock: the mutations that need it span store.ts, ingest.ts and
 *  corrections.ts, and corrections.ts cannot import from ingest.ts (see the lock's own note). */
export function cloneEntity<T>(entity: T): T {
  return JSON.parse(JSON.stringify(entity)) as T
}

let entityMutationLock: Promise<void> = Promise.resolve()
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

// ── v1 → v2 lazy migration (B2) ──────────────────────────────────────────────
//
// A v1 entity file has role/org/sector/stage/win_likelihood_band/velocity as plain values with zero
// per-field provenance. Rather than replacing those fields in place (see the ProvenantField doc comment
// in shared/brain.ts for why that would break buildBrainContext/mars.ts/BrainView.tsx), v2 keeps them
// exactly as they are and adds a `<field>_provenance` sidecar the first time each file is read. The
// sidecar is synthesized HONESTLY, never fabricated:
//   - source_file: '' — we genuinely don't know which meeting first asserted the value; inventing one
//     would be a fabricated citation, so it stays empty (an honest "unknown" sentinel).
//   - date: the entity's EARLIEST known meeting date — the best available lower bound for when this
//     value could first have been true — or '' if the entity has no dated meetings at all.
//   - confidence: reuses the field's own REAL historical confidence where one already existed on disk
//     (AccountEntity.sector_confidence); everything else (role/org/stage/band/velocity) never had a
//     per-field confidence in v1, so it gets 'INFERRED' — honest because we cannot claim EXTRACTED-grade
//     provenance for a value that was never tagged as such.
//   - state: 'extracted' — the normal merge/date-gate rules apply to it going forward.
// Migration never fires for a field whose plain value is absent (null/''/the bland velocity default) —
// there is nothing to attach honest provenance to.

function earliestDate(meetings: Array<{ date: string }>): string {
  const dates = meetings.map((m) => m.date).filter(Boolean).sort()
  return dates[0] ?? ''
}

function migrateField<T>(
  value: T,
  meetings: Array<{ date: string }>,
  confidence: Confidence = 'INFERRED',
  quote?: string
): ProvenantField<T> {
  return { value, source_file: '', date: earliestDate(meetings), quote, confidence, state: 'extracted', superseded: [] }
}

function migratePerson(p: PersonEntity, slug: string): PersonEntity {
  p.id = p.id || slug
  p.aliases ??= []
  if (!p.role_provenance && p.role) p.role_provenance = migrateField(p.role, p.meetings)
  if (!p.org_provenance && p.account) p.org_provenance = migrateField(p.account, p.meetings)
  return p
}

function migrateAccount(a: AccountEntity, slug: string): AccountEntity {
  a.id = a.id || slug
  a.aliases ??= []
  if (!a.sector_provenance) a.sector_provenance = migrateField(a.sector, a.meetings, a.sector_confidence)
  return a
}

function migrateDeal(d: DealEntity, slug: string): DealEntity {
  d.id = d.id || slug
  d.aliases ??= []
  if (!d.stage_provenance && d.stage) d.stage_provenance = migrateField(d.stage, d.meetings)
  if (!d.win_likelihood_band_provenance && d.win_likelihood_band) {
    d.win_likelihood_band_provenance = migrateField(d.win_likelihood_band, d.meetings, 'INFERRED', d.band_evidence || undefined)
  }
  if (!d.velocity_provenance && d.velocity.signal !== 'no-hard-date-found') {
    d.velocity_provenance = migrateField(d.velocity, d.meetings)
  }
  return d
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
    console.warn('[brain] could not create .brain.backup-v1 safety copy before v2 migration — will retry on the next write:', e)
    // Deliberately NOT memoized and NOT re-thrown: a v1 safety net failing must not permanently block
    // every future correction/entity write until a human intervenes (a hard-refuse would do exactly
    // that, since OneDrive/AV holds are often transient) — the next write's own ensureV1Backup call
    // retries the copy from scratch instead.
  }
}

// ── Typed accessors ──────────────────────────────────────────────────────────

// MQA-175: one quarantine attempt per path per process. The rename below normally makes the primary
// absent (so this never fires twice anyway); the set only bounds the case where the rename itself keeps
// failing — a OneDrive/AV hold on the file — so a 3-10s poller cannot spin on it or spam the log. The
// next launch retries from scratch. W0-HERMETIC also routes the "foreign install, never touch it" branch
// through this same set, for the identical anti-spam reason (see quarantineUnusableIndex below).
const indexQuarantineAttempted = new Set<string>()

// W0-HERMETIC — plaintext (never encrypted) sidecar recording which install last wrote a GOOD
// index.json. Deliberately NOT read/written through readJson/writeJson: those transparently encrypt via
// writeSaved when settings.encryptTranscripts is on, and this sidecar must stay plaintext — it reveals
// only "which install wrote this," never meeting content. `installId` is the stable, non-secret,
// per-device UUID license/install.ts already persists at <userData>/identity.json — per-device, never
// inside the synced `.brain` folder, so it's exactly the right "which real instance is this" signal with
// zero new secret material.
interface IndexOwner {
  installId: string
  updatedAt: string
}

// W0-HERMETIC round 2 (validator finding V6) — this sidecar lives inside the synced `.brain` folder,
// which other parties (another device, a Dust agent, anything else with OneDrive write access) can write
// to. Before this schema, `readIndexOwner` accepted ANY string as `installId` and it was later
// interpolated verbatim into a `mainLog.warn(...)` call (quarantineUnusableIndex / writeIndex below) —
// a multiline or crafted string could forge additional log lines. `installId` is always minted by
// license/install.ts's `IdentityFileSchema` (`z.string().uuid()`), so anything that doesn't parse as a
// UUID cannot be a real installId and is rejected here, matching that schema exactly.
const IndexOwnerSchema = z.object({
  installId: z.string().uuid(),
  updatedAt: z.string().min(1)
})

function indexOwnerPath(s: Settings): string {
  return join(brainDir(s), 'index.owner.json')
}

function readIndexOwner(s: Settings): IndexOwner | null {
  try {
    const raw = JSON.parse(readFileSync(indexOwnerPath(s), 'utf8')) as unknown
    const parsed = IndexOwnerSchema.safeParse(raw)
    return parsed.success ? parsed.data : null // malformed (incl. a non-UUID installId) — treated the
    // same as absent (no ownership record), and never reaches a log line.
  } catch {
    return null // absent, or unreadable — no ownership record (pre-fix install, or first run)
  }
}

function writeIndexOwner(s: Settings, installId: string): void {
  const p = indexOwnerPath(s)
  try {
    ensureDirs(s)
    const tmp = `${p}.tmp-${randomBytes(6).toString('hex')}`
    writeFileSync(tmp, JSON.stringify({ installId, updatedAt: new Date().toISOString() }, null, 2), 'utf8')
    renameSync(tmp, p)
  } catch (e) {
    mainLog.warn('[brain] could not stamp index.owner.json:', e)
  }
}

// W0-HERMETIC round 1 (validator finding #2) — "this device's installId" resolved and memoised exactly
// ONCE per process, then reused by both the read side (quarantineUnusableIndex, via peekThisInstallId)
// and the write side (writeIndexOwner, via resolveThisInstallId). Two problems this fixes together:
//
// 1. `readInstallIdentity()` persists a freshly-minted identity.json the first time it finds none — a
//    side effect that must never fire on a plain READ (quarantineUnusableIndex runs inside readIndex).
//    peekThisInstallId() only ever consults a non-writing peek, never readInstallIdentity(), so a read
//    that never goes through a write in this process can never create identity.json as a side effect.
// 2. If userData can never be written, `readInstallIdentity()` hands back a brand-new `randomUUID()` on
//    EVERY call — so without memoisation, writeIndexOwner would stamp a different id on every write, and
//    quarantineUnusableIndex's own comparison call would mint yet another id that could never match what
//    was just stamped, misreading this device's own (merely torn) index.json as foreign and leaving it
//    quarantined forever. Caching the FIRST resolved value (even an unpersisted, in-memory-only one) for
//    the rest of the process's life keeps every call in this process — read or write — comparing against
//    the same id, so a device whose storage is unwritable still heals its own corruption correctly; it
//    just can't be told apart from a fresh device across a restart, which is the best any device with
//    unwritable storage can offer.
let cachedInstallId: string | undefined // undefined = not yet resolved in this process

/** Read-side: never writes. `null` means nothing has been persisted for this device yet (and nothing
 *  resolved earlier in this process either) — which the caller must read as "this device has never
 *  stamped anything, so any owner sidecar it finds cannot be its own." */
function peekThisInstallId(): string | null {
  if (cachedInstallId !== undefined) return cachedInstallId
  const peeked = peekInstallId()
  if (peeked) cachedInstallId = peeked // a value already durably persisted by SOME process — safe to cache
  return peeked
}

/** Write-side: may persist (writeIndex is already writing index.json in the same call). Resolves through
 *  the same cache as peekThisInstallId, so whatever this call stamps is exactly what a same-process read
 *  will compare against next, even before — or if never — anything actually reaches disk. */
function resolveThisInstallId(): string {
  if (cachedInstallId === undefined) cachedInstallId = readInstallIdentity().installId
  return cachedInstallId
}

/**
 * MQA-175 — preserve an `index.json` that can never produce an index on this device, and let the app
 * carry on with a rebuildable empty one.
 *
 * Same protocol as the corrections journal's own corrupt-input handling (corrections.ts: quarantine
 * under a `<name>.corrupt-<ISO>.json` sibling, log it, never delete), with one deliberate difference
 * that follows from what the two files ARE: corrections.json is irreplaceable human input, so an
 * undecryptable one is refused TRANSIENTLY and left untouched. index.json is DERIVED state — every byte
 * of it is rebuildable from the transcripts — and leaving it in place meant every single read paid to
 * decrypt the same poison again, forever, with no trace of why the brain looked empty.
 *
 * Nothing is destroyed: the bytes are renamed, not removed, so a file that is merely intact-elsewhere
 * (encrypted under another device's keychain on a shared OneDrive `.brain`) can still be recovered by
 * hand. That is strictly better than the previous behaviour, which silently read it as an empty index
 * and then OVERWROTE it on the next ingest.
 *
 * W0-HERMETIC — before touching anything, check the plaintext `index.owner.json` sidecar (stamped by
 * writeIndex below): no record (first run, or a pre-fix install) or a record matching THIS device's own
 * installId means the file really is our own — genuinely corrupt or, for "no record", the safe
 * backward-compatible default — so proceed with the rename exactly as before. A record naming a
 * DIFFERENT installId means the file is intact on another device sharing this synced `.brain` folder
 * (this device's mocked/foreign keychain simply can't open it) — renaming it would force that other
 * device to silently lose its live index on its own next read. Never touch the file in that case: log a
 * metadata-only warning and let the caller fall back to an in-memory-only empty index for this session.
 * The own-vs-foreign comparison uses peekThisInstallId() (never writes — see its own doc comment) rather
 * than readInstallIdentity(), so this READ path can never create identity.json as a side effect.
 */
function quarantineUnusableIndex(s: Settings): void {
  const p = join(brainDir(s), 'index.json')
  if (indexQuarantineAttempted.has(p)) return
  let buf: Buffer
  try {
    buf = readFileSync(p)
  } catch {
    return // absent, or transiently unreadable — nothing to preserve, and never a corruption
  }
  if (buf.length === 0) return // torn to zero bytes: no content to preserve, treated as an empty index

  const owner = readIndexOwner(s)
  if (owner && owner.installId !== peekThisInstallId()) {
    indexQuarantineAttempted.add(p) // one warning per process — never rename, and never re-check, again this run
    mainLog.warn(
      `[brain] index.json belongs to another install (${owner.installId}) — leaving it untouched and using an in-memory-only index for this session`
    )
    return
  }

  indexQuarantineAttempted.add(p)
  const decoded = decodeSavedResult(buf)
  const to = join(brainDir(s), `index.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  try {
    renameSync(p, to)
    jsonCache.delete(p)
    mainLog.warn(
      `[brain] index.json was ${decoded.ok ? 'unparseable' : `undecryptable (${decoded.reason})`} — preserved to ${to}; the brain index will be rebuilt from the transcripts`
    )
  } catch (e) {
    mainLog.warn('[brain] could not set aside an unusable index.json:', e)
  }
}

// W0-HERMETIC round 2 (validator findings V3/V4/V5) — session-scoped, IN-MEMORY ONLY view of the index
// for a `.brain` folder currently stuck in "foreign owner, and the on-disk file is unusable to this
// device" mode (see isIndexForeignAndUnusable below). Design §5.3: "return an in-memory index for this
// session ... so the app keeps working." Never written to or read from disk, and never cleared mid-process
// (a session that starts in this mode stays in it until restart, same as quarantineUnusableIndex's own
// one-warning-per-process convention) — nothing here survives, or needs to survive, past this run.
//
// Without this, every mutation writeIndex declined to persist was simply dropped: startBackfill's
// `already` bookkeeping and countUnextractedMeetings both derive from readIndex's return value, and
// reconcileMeetingsInBackground's 60s tick calls them repeatedly, so a session that never got to persist
// would requeue and re-attempt the ENTIRE meeting corpus forever, every tick, instead of once.
const sessionOnlyIndex = new Map<string, BrainIndex>()

export const readIndex = (s: Settings): BrainIndex => {
  const idx = readJson(s, 'index.json', (v) => BrainIndexSchema.parse(v))
  if (idx) return idx
  // null means absent OR unusable — readJson collapses both.
  const p = join(brainDir(s), 'index.json')
  // W0-HERMETIC round 3 (validator finding F1) — sessionOnlyIndex shadows a file this device could not
  // read a moment ago; it must never survive that file becoming ABSENT (purged, deleted, or never
  // written). Absent means the foreign/unusable bytes the shadow stood in for are simply gone — serving
  // the shadow here would resurrect exactly the state a purge (rebuild, "Delete all Métis data") or a
  // meeting delete just erased. Only when the file still EXISTS but remains unreadable does the shadow
  // still stand for something real.
  if (!existsSync(p)) {
    sessionOnlyIndex.delete(p)
    return BrainIndexSchema.parse({})
  }
  const sessionIdx = sessionOnlyIndex.get(p)
  if (sessionIdx) return sessionIdx // round 2 (V5) — serve this session's own in-memory mutations first
  quarantineUnusableIndex(s) // only the genuinely-unusable, not-foreign-and-unusable case renames anything
  return BrainIndexSchema.parse({})
}
// W0-HERMETIC round 1 (validator finding #1) — one warning per path per process; a background backfill
// can call writeIndex once per ingested meeting, and a foreign .brain folder doesn't need a fresh log
// line on every single one of them.
const indexForeignWriteWarned = new Set<string>()

// W0-HERMETIC round 2 (validator findings V3/V4) — the round-1 gate blocked writeIndex on OWNERSHIP
// alone, which silently froze every future write the first time ANY foreign owner stamp existed, even
// when this device reads the current index.json just fine. Two real cases hit that: multi-device users
// running `encryptTranscripts: false` (the documented opt-out for Dust pipelines, where every device's
// index really is mutually readable and last-writer-wins is the correct, pre-round-1 behaviour), and any
// single device whose own `identity.json` was regenerated (userData wiped, the index.ts profile
// migration's own-documented "worst case is a fresh profile", or a corrupt identity.json) — for that
// device the sidecar now permanently reads as "foreign" even though nothing about the shared file
// changed, and a blocked write can never restamp itself back into being "ours" again.
//
// The fix mirrors quarantineUnusableIndex's OWN read-side gate exactly: block a write only when the
// owner is foreign AND the CURRENT on-disk index.json is unusable to this device — i.e. precisely the
// state quarantineUnusableIndex itself declined to touch. Foreign-but-readable falls through to the
// normal write-and-restamp path below, unchanged from before round 1 ever existed.
// W0-HERMETIC round 3 (validator finding F2) — split out of isIndexForeignAndUnusable so the write gate
// below can ask "can THIS DEVICE actually read what's on disk right now" independently of what the owner
// sidecar currently claims. The sidecar is what makes a foreign file's unreadability EXPECTED (someone
// else's keychain), but the device's own readability is ground truth either way, and — unlike the
// sidecar — it cannot itself be torn, regenerated, or removed by a third party mid-session.
function isIndexUnusableHere(s: Settings): boolean {
  const p = join(brainDir(s), 'index.json')
  let buf: Buffer
  try {
    buf = readFileSync(p)
  } catch {
    return false // absent (or transiently unreadable) — nothing on disk to protect; let the write proceed
  }
  if (buf.length === 0) return false // torn to zero bytes — no content to protect either
  // Same collapse readIndex/readJson already use: null means this device cannot parse/decrypt it.
  return readJson(s, 'index.json', (v) => BrainIndexSchema.parse(v)) === null
}

function isIndexForeignAndUnusable(s: Settings): boolean {
  const owner = readIndexOwner(s)
  if (!owner || owner.installId === peekThisInstallId()) return false
  return isIndexUnusableHere(s)
}

export const writeIndex = async (s: Settings, v: BrainIndex): Promise<void> => {
  // W0-HERMETIC round 1/2 — quarantineUnusableIndex (above) already refuses to touch an index.json that
  // is foreign-owned AND unusable to this device when READING it; without this same gate here, the very
  // next writeIndex (every ingest/backfill routes through this — see ingest.ts's updateIndex) would
  // silently overwrite that untouched foreign file in place, with no copy kept — undoing MQA-175's
  // "never destroy, always preserve a recoverable copy" guarantee and breaking design §5.3's "never
  // persisted, never overwriting the real file". A foreign owner whose file this device CAN read falls
  // through to the normal write below instead (round 2 V3/V4) — see isIndexForeignAndUnusable's own
  // comment for why blocking on ownership alone was wrong.
  const p = join(brainDir(s), 'index.json')
  if (isIndexForeignAndUnusable(s)) {
    if (!indexForeignWriteWarned.has(p)) {
      indexForeignWriteWarned.add(p)
      mainLog.warn('[brain] index.json belongs to another install and is unusable here — skipping write, keeping this session in-memory-only')
    }
    // Round 2 (V5) — keep the caller's mutation visible to THIS session (readIndex, and everything that
    // derives from it: countUnextractedMeetings, startBackfill's `already` set, the 60s reconcile tick)
    // instead of dropping it, per design §5.3. Nothing here ever reaches disk, and index.owner.json is
    // not restamped either — nothing shared is touched until a user explicitly takes ownership (future
    // Settings-surfaced action, out of this task's scope).
    sessionOnlyIndex.set(p, v)
    return
  }
  // W0-HERMETIC round 3 (validator finding F2) — the check above only blocks while the owner sidecar is
  // CURRENTLY, VALIDLY foreign. That sidecar lives in the same synced folder as index.json and can go
  // missing, get torn, or get rewritten between an earlier readIndex (which found it foreign-and-unusable
  // and correctly left the file untouched) and this write — isIndexForeignAndUnusable would then read as
  // false even though the on-disk bytes are exactly as unreadable to this device as they were a moment
  // ago. Never let a vanished/changed owner record read as permission to overwrite bytes this device still
  // cannot parse: preserve them first (same corrupt-file protocol quarantineUnusableIndex uses on the read
  // side) so the fresh write below can never destroy a live index with no copy kept (probe P3).
  if (isIndexUnusableHere(s)) {
    const to = join(brainDir(s), `index.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
    try {
      renameSync(p, to)
      jsonCache.delete(p)
      mainLog.warn(
        `[brain] index.json was unreadable here and its ownership could not be confirmed at write time — preserved to ${to} before writing a fresh index`
      )
    } catch (e) {
      mainLog.warn('[brain] could not preserve an unreadable index.json before writing:', e)
    }
  }
  await writeJson(s, 'index.json', v)
  sessionOnlyIndex.delete(p) // the file is usable/ours again — stop shadowing it with stale in-memory state
  // W0-HERMETIC — stamp ownership only on index.json itself (see quarantineUnusableIndex's gate above),
  // not on writeGraph/entity writes, which don't need it.
  writeIndexOwner(s, resolveThisInstallId())
}

export const readGraph = (s: Settings): BrainGraph =>
  readJson(s, 'graph.json', (v) => BrainGraphSchema.parse(v)) ?? BrainGraphSchema.parse({})
export const writeGraph = (s: Settings, v: BrainGraph): Promise<void> => writeJson(s, 'graph.json', v)

export const readMeetingExtraction = (s: Settings, fileSlug: string): MeetingExtraction | null =>
  readJson(s, join('meetings', `${fileSlug}.json`), (v) => MeetingExtractionSchema.parse(v))
export const writeMeetingExtraction = (s: Settings, fileSlug: string, v: MeetingExtraction): Promise<void> =>
  writeJson(s, join('meetings', `${fileSlug}.json`), v)

export const readPerson = (s: Settings, slug: string): PersonEntity | null =>
  readJson(s, join('entities', 'person', `${slug}.json`), (v) => migratePerson(PersonEntitySchema.parse(v), slug))
export const writePerson = async (s: Settings, slug: string, v: PersonEntity): Promise<void> => {
  ensureV1Backup(s)
  await writeJson(s, join('entities', 'person', `${slug}.json`), v)
  // Receipt Mode match-key cache — alias edits must not wait on directory mtime (ask-path latency).
  invalidateMatchKeyDir(join(brainDir(s), 'entities', 'person'))
}

export const readAccount = (s: Settings, slug: string): AccountEntity | null =>
  readJson(s, join('entities', 'account', `${slug}.json`), (v) => migrateAccount(AccountEntitySchema.parse(v), slug))
export const writeAccount = async (s: Settings, slug: string, v: AccountEntity): Promise<void> => {
  ensureV1Backup(s)
  await writeJson(s, join('entities', 'account', `${slug}.json`), v)
  invalidateMatchKeyDir(join(brainDir(s), 'entities', 'account'))
}

export const readDeal = (s: Settings, slug: string): DealEntity | null =>
  readJson(s, join('entities', 'deal', `${slug}.json`), (v) => migrateDeal(DealEntitySchema.parse(v), slug))
export const writeDeal = async (s: Settings, slug: string, v: DealEntity): Promise<void> => {
  ensureV1Backup(s)
  await writeJson(s, join('entities', 'deal', `${slug}.json`), v)
  invalidateMatchKeyDir(join(brainDir(s), 'entities', 'deal'))
}

/**
 * Set a deal's outcome (open/won/lost) — the human closes the loop the LLM never may (see the
 * DealEntitySchema.outcome doc comment in shared/brain.ts). Returns the updated entity, or null when
 * the slug doesn't match any deal on disk (deleted, mistyped, or never ingested).
 *
 * MQA-085: takes `withEntityLock` for the same reason settleCommitment does — this is a
 * read-deal → mutate → write-deal round trip over the very file an in-flight ingest merge reads at the
 * top of mergeExtraction and writes back at the bottom, awaiting writeAccount in between. Unlocked, a
 * "mark won" landing in that window is overwritten by the job's older snapshot and the deal silently
 * reverts to 'open'. Its only caller is the brain:setDealOutcome IPC handler, never the lane itself, so
 * there is no re-entrancy risk.
 */
export async function setDealOutcome(
  s: Settings,
  dealSlug: string,
  outcome: DealEntity['outcome']
): Promise<DealEntity | null> {
  return withEntityLock(async () => {
    const read = readDeal(s, dealSlug)
    if (!read) return null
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

export function listMeetingExtractions(s: Settings): string[] {
  const dir = join(brainDir(s), 'meetings')
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => basename(f, '.json'))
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
  jsonCache.delete(p)
  return { gone: !existsSync(p) }
}

/**
 * Erase the entire `.brain/` store — every meeting extraction, entity file, the graph, and the index.
 *
 * Part of "Delete all Métis data": the brain IS the knowledge graph now (the old userData/graph
 * artifacts are legacy), and it holds the most sensitive derived data — named people, verbatim
 * commitment quotes, stance trails. A wipe that leaves it on disk would break the dialog's promise
 * that "every transcript, note, and the knowledge graph" is removed. Best-effort: never throws, so a
 * locked file can't abort the surrounding meeting wipe. Returns whether the directory is gone.
 *
 * `preserveCorrections` (Task MI-2): brain:rebuildAll purges the DERIVED store and re-extracts
 * everything, but the human correction journal (`.brain/corrections.json`) is not derived data — it's
 * the record of explicit human actions the rebuild's own replayCorrections() step depends on to
 * reproduce the live-corrected state. A rebuild that let this wipe destroy the journal would replay
 * nothing and resurrect every misheard/merged-away entity the journal had already fixed — exactly the
 * divergence the correction engine exists to prevent. recallDeleteAll's full-erasure call site leaves
 * this false on purpose: that flow's explicit promise is "every transcript, note, and the knowledge
 * graph" gone, corrections included. Copies the journal's raw on-disk bytes (respects encryption,
 * mirroring ensureV1Backup's cpSync convention above) rather than decrypting/re-encrypting it.
 */
export function purgeBrain(settings: Settings, opts: { preserveCorrections?: boolean } = {}): { ok: boolean } {
  const root = brainDir(settings)
  // W0-HERMETIC round 3 (validator finding F1) — a purge (brain:rebuildAll's performStartRebuild, or
  // "Delete all Métis data") must not let this session's in-memory shadow of a foreign-owned index (see
  // sessionOnlyIndex above) survive it: readIndex would keep serving that stale ledger once index.json is
  // absent, so a rebuild replays entries for meetings whose extraction files this very call deletes,
  // persisting them as `ok` on disk with nothing behind them (countUnextractedMeetings wrongly stays 0),
  // and a "Delete all" re-persists the filenames of meetings the user just erased. Clearing here — before
  // the wipe is even attempted — also resets this path's one-shot quarantine/foreign-write-warned guards,
  // since whatever replaces this `.brain` folder is not the same on-disk file they were tracking.
  // readIndex's own existsSync(p) check above is the second, independent layer of the same fix: even if a
  // future caller reached sessionOnlyIndex some other way, an absent index.json can never serve it.
  const indexPath = join(root, 'index.json')
  sessionOnlyIndex.delete(indexPath)
  indexQuarantineAttempted.delete(indexPath)
  indexForeignWriteWarned.delete(indexPath)
  const journalPath = join(root, 'corrections.json')
  const preserveTo = `${root}.corrections-preserve.json`
  let preserve = false
  try {
    preserve = !!opts.preserveCorrections && existsSync(journalPath)
    if (preserve) cpSync(journalPath, preserveTo)
    if (existsSync(root)) rmSync(root, { recursive: true, force: true })
    resetMatchKeyCacheForTests() // Receipt Mode must not match against a wiped corpus
    if (preserve) {
      mkdirSync(root, { recursive: true })
      cpSync(preserveTo, journalPath)
      rmSync(preserveTo, { force: true })
      // Everything except the restored journal is confirmed gone; the journal's presence here is
      // deliberate, not a failed wipe — success means "nothing but the preserved file remains".
      const remaining = readdirSync(root)
      return { ok: remaining.length === 1 && remaining[0] === 'corrections.json' }
    }
    return { ok: !existsSync(root) }
  } catch (e) {
    console.warn('[brain] purgeBrain: could not remove', root, e)
    // MI-2.5 Fix F: a mid-wipe failure (OneDrive/AV holding a file open partway through the recursive
    // delete) must never leave the correction journal recoverable ONLY under the escrow sibling name —
    // restore it into `root` here regardless of how far the failed wipe got (root may be fully gone,
    // partially emptied, or untouched). Best-effort and never throws out of this already-failing path;
    // the caller still gets `ok: false` either way and must abort rather than proceed with a rebuild atop
    // an unverified store.
    if (preserve) {
      try {
        if (existsSync(preserveTo)) {
          if (!existsSync(root)) mkdirSync(root, { recursive: true })
          cpSync(preserveTo, journalPath)
          rmSync(preserveTo, { force: true })
        }
      } catch (restoreErr) {
        console.warn('[brain] purgeBrain: could not restore preserved journal after failed wipe', restoreErr)
      }
    }
    return { ok: false }
  }
}

import { mkdir, rename } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { Settings } from '@shared/ipc'
import { DealDecisionSchema, type DealDecision } from '@shared/brain-decision'
import { classifyAll, storageAt } from '../infra/storage/meetings-storage'
import { mainLog } from '../logger'
import { assertMemoryOpen } from '../memory-partition/memory-access'
import { brainDir, brainRelDir } from './brain-root'
import { readHumanMarks } from './human-marks'
import { decodeSavedResult, resolveMeetingsFolder, writeSaved } from '../transcripts'

/**
 * Deal decisions sidecar: `.brain/deal-decisions.json`.
 *
 * The result, decided date, reason and cited meetings of a deal are human decisions with no home in the
 * derived entity files, which a rebuild rewrites. Same shape of solution as human-marks.ts: purgeBrain keeps
 * the file across a rebuild of THIS build.
 *
 * Older builds: one that predates this file ignores it when reading, but its own rebuild keeps only
 * corrections.json and human-marks.json, so rebuilding on such a build deletes this file. The outcome survives
 * through the legacy human mark (setDealDecision writes both); the reason, the dates and the cited meetings do
 * not. An older build also does not scrub this file when a meeting is deleted or a person is forgotten, so on a
 * folder shared with an older build those deletions do not reach decision reasons until a current build runs a
 * retraction again.
 *
 * Forward compatibility: an envelope version other than 1 is another build's file and reads as unavailable
 * (never set aside). Entries are validated one by one: an entry this build cannot read is skipped on read and
 * kept verbatim when the file is written back, and unknown fields of a valid entry survive a rewrite.
 *
 * Deliberately imports nothing from store.ts, so store.ts's purgeBrain can name the file without a cycle.
 * Callers hold withEntityLock, which is what serializes read-modify-write of this file. Only the locked path
 * (readDealDecisions / readDealDecisionsFile) may set a corrupt file aside; readDealDecisionsReadOnly never does.
 */
export const DEAL_DECISIONS_FILE = 'deal-decisions.json'

/** The file as stored: every entry kept as read, valid or not. */
export interface DealDecisionsFile {
  v: 1
  decisions: Record<string, unknown>
}
export interface DealDecisions {
  v: 1
  decisions: Record<string, DealDecision>
}

const EnvelopeSchema = z.object({ v: z.literal(1), decisions: z.record(z.string(), z.unknown()) })

const emptyFile = (): DealDecisionsFile => ({ v: 1, decisions: {} })

const decisionsPath = (s: Settings): string => join(brainDir(s), DEAL_DECISIONS_FILE)

const NOT_READABLE = 'Deal decisions are not readable on this device yet.'

type DecisionsRead = { status: 'ok'; file: DealDecisionsFile } | { status: 'unavailable' } | { status: 'invalid' }

async function readDecisions(s: Settings): Promise<DecisionsRead> {
  const gateway = storageAt(resolveMeetingsFolder(s))
  const rel = join(brainRelDir(), DEAL_DECISIONS_FILE)
  const fileClass = (await classifyAll(gateway, [rel])).get(rel)
  if (!fileClass || fileClass.status === 'missing') return { status: 'ok', file: emptyFile() }
  if (!('version' in fileClass) || fileClass.status !== 'ok') return { status: 'unavailable' }
  const read = await gateway.read(rel)
  if (read.status === 'missing') return { status: 'ok', file: emptyFile() }
  if (read.status !== 'ok') return { status: 'unavailable' }
  try {
    const decoded = decodeSavedResult(read.bytes)
    if (!decoded.ok) return { status: 'invalid' }
    const json: unknown = JSON.parse(decoded.text)
    // A well-formed envelope of another version belongs to another build: unavailable, not corrupt.
    if (json && typeof json === 'object' && 'v' in json && json.v !== 1) return { status: 'unavailable' }
    return { status: 'ok', file: EnvelopeSchema.parse(json) }
  } catch {
    return { status: 'invalid' }
  }
}

/** The entries this build can read; the rest stay in the raw file. */
function validEntries(file: DealDecisionsFile): Record<string, DealDecision> {
  const out: Record<string, DealDecision> = {}
  for (const [slug, raw] of Object.entries(file.decisions)) {
    const parsed = DealDecisionSchema.safeParse(raw)
    if (parsed.success) out[slug] = parsed.data
  }
  return out
}

/** The stored file with every entry as read. A file that is not readable here yet (cloud-only, another device's
 *  key, another build's version) is an error so a caller never mistakes it for "no decisions". A corrupt file is
 *  set aside and reads as empty, so call this only from the locked write path. */
export async function readDealDecisionsFile(s: Settings): Promise<DealDecisionsFile> {
  const read = await readDecisions(s)
  if (read.status === 'ok') return read.file
  if (read.status === 'unavailable') throw new Error(NOT_READABLE)
  const aside = join(dirname(decisionsPath(s)), `deal-decisions.corrupt-${Date.now()}.json`)
  await rename(decisionsPath(s), aside)
  mainLog.error('[brain] deal-decisions.json was unreadable; kept as a deal-decisions.corrupt-* copy')
  return emptyFile()
}

/** Current decisions (valid entries only), locked write path semantics: see readDealDecisionsFile. */
export async function readDealDecisions(s: Settings): Promise<DealDecisions> {
  return { v: 1, decisions: validEntries(await readDealDecisionsFile(s)) }
}

/** Current decisions for a read-only caller (the dashboard): never renames anything. A file that is corrupt or
 *  not readable here is an error, which the caller reports as "unavailable". */
export async function readDealDecisionsReadOnly(s: Settings): Promise<DealDecisions> {
  const read = await readDecisions(s)
  if (read.status !== 'ok') throw new Error(NOT_READABLE)
  return { v: 1, decisions: validEntries(read.file) }
}

export async function writeDealDecisionsFile(s: Settings, file: DealDecisionsFile): Promise<void> {
  assertMemoryOpen() // never create a store for an owner that is not verified and active
  await mkdir(dirname(decisionsPath(s)), { recursive: true })
  await writeSaved(decisionsPath(s), JSON.stringify(file, null, 2), !!s.encryptTranscripts)
}

/** Maps a stored decision key to the live deal slug it belongs to now (through the alias map of a merge). Passed in
 *  by the caller: deal-decisions.ts cannot import corrections.ts without a cycle through store.ts. */
export type DealKeyResolver = (key: string) => string

/**
 * Record (or, for null, clear) a deal's decision. Call BEFORE mutating the entity file. Every entry that resolves
 * to this deal goes first, so the reason of a deal merged into this one cannot come back after a clear. The new
 * decision is stored under the live key only. Without a resolver only the exact key is matched.
 */
export async function recordDealDecision(
  s: Settings,
  dealSlug: string,
  decision: DealDecision | null,
  resolve: DealKeyResolver = (key) => key
): Promise<void> {
  const file = await readDealDecisionsFile(s)
  let changed = false
  for (const key of Object.keys(file.decisions)) {
    if (key !== dealSlug && resolve(key) !== dealSlug) continue
    delete file.decisions[key]
    changed = true
  }
  if (decision !== null) {
    file.decisions[dealSlug] = decision
    changed = true
  }
  if (changed) await writeDealDecisionsFile(s, file)
}

/**
 * The plain open/won/lost control carries no reason or date, so a changed outcome invalidates a recorded decision.
 * The human marks are read first, always: unavailable ones must stop the save before any decision is deleted. A
 * decisions file this device cannot read is left alone (the dashboard hides a decision that disagrees with the
 * outcome), so the click still goes through. The caller holds withEntityLock.
 */
export async function clearDealDecisionOnOutcomeChange(
  s: Settings,
  dealSlug: string,
  outcomeChanged: boolean,
  resolve?: DealKeyResolver
): Promise<void> {
  await readHumanMarks(s)
  if (!outcomeChanged) return
  const readable = await readDealDecisionsFile(s).then(
    () => true,
    () => false
  )
  if (readable) await recordDealDecision(s, dealSlug, null, resolve)
  else mainLog.warn('[brain] deal decisions were not readable here; the outcome changed without clearing them')
}

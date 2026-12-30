import { access, readdir, readFile, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { Settings } from '@shared/ipc'
import { CorrectionEntrySchema } from '@shared/brain'
import { storageAt } from '../infra/storage/meetings-storage'
import { decodeSavedResult, resolveMeetingsFolder, writeSaved } from '../transcripts'
import { savedMeeting } from './agenda-confidential'
import type { Withdrawal } from './agenda-covered'
import { retractFromAgendaMemory } from './agenda-memory'
import { brainDir, brainPreservedRelDir } from './brain-root'
import { readMeetingFlag, readOwnFile } from './confidential-flags'
import { removeDatedCopies } from './foundation/follow'
import { purgeOkfMirror } from './okf-mirror'
import type { HumanMarks } from './human-marks'
import {
  scrubDealDecisions,
  scrubHumanMarks,
  scrubRawItem,
  type DealDecisionsScrubInput,
  type JournalScope
} from './retract-journal'

/**
 * Scrub or remove the OTHER copies of a retracted meeting's derived data (BRAIN-S1): quarantined and merged
 * conflict copies of the journal, damaged-index and human-marks copies set aside inside `.brain/`, the copies
 * kept in `.brain-preserved/`, the rebuild escrow files beside the root, and the one-time `.brain.backup-v1`
 * snapshot.
 *
 * Policy, per copy:
 *  - decodes and parses  -> edited in place with the same scrubbing the live file gets (atomic tmp + rename);
 *  - decodes but is damaged (not JSON) -> deleted when it still mentions the meeting, otherwise left alone;
 *  - cannot be decoded here (another device's key, a placeholder) -> left untouched and counted `unverifiable`:
 *    its content cannot be inspected, and deleting evidence this device cannot read would destroy data that may
 *    be intact elsewhere. The receipt says so.
 *  - the plain-text Second-Brain folder: its generated pages are removed (okf-mirror.ts);
 *  - the v1 backup is a plaintext-equivalent snapshot of the whole old store in a shape no scrubber targets:
 *    deleted outright when any file in it cites the meeting, or cannot be read.
 *  - the dated copies Reorganize made: deleted on every removal (foundation/follow.ts).
 */

export interface CopiesOutcome {
  /** Copies edited in place. */
  scrubbed: number
  /** Copies deleted because they could not be edited safely. */
  deleted: number
  /** Copies this device cannot read, left untouched. */
  unverifiable: number
  /** Second-Brain files left to the person (their own, linked, unknown cloud-only). Never blocks. */
  untouched: number
  /** The v1 backup directory was removed. */
  backupDeleted: boolean
  /** The agenda memory still holds covered text: the retraction is not finished. */
  agendaFailed: boolean
  /** A dated copy from Reorganize is still there: the removal is not finished. */
  copyHeld: boolean
}

const mentions = (text: string, needles: string[]): boolean => {
  const lower = text.toLowerCase()
  return needles.some((n) => lower.includes(n))
}

const COPY_NAME = /^(?:\d+-)?(corrections|index|human-marks|deal-decisions)[.\-( ].*\.json$/
const LIVE_NAMES = new Set(['corrections.json', 'index.json', 'human-marks.json', 'deal-decisions.json'])

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false
  )

const namesIn = (dir: string): Promise<string[]> => readdir(dir).catch(() => [])

async function listCopies(s: Settings): Promise<string[]> {
  const out: string[] = []
  const root = brainDir(s)
  const addDir = async (dir: string, all: boolean): Promise<void> => {
    for (const name of await namesIn(dir)) {
      if (LIVE_NAMES.has(name) && dir === root) continue
      if (!name.endsWith('.json') || (!all && !COPY_NAME.test(name))) continue
      out.push(join(dir, name))
    }
  }
  await addDir(root, false)
  await addDir(join(resolveMeetingsFolder(s), brainPreservedRelDir()), true)
  // Rebuild escrow files sit beside the root, one per file store.ts keeps across a rebuild: `<root>.<stem>-preserve.json`.
  for (const name of await namesIn(dirname(root))) {
    if (name.startsWith(`${basename(root)}.`) && name.endsWith('-preserve.json')) out.push(join(dirname(root), name))
  }
  return out
}

type CopyKind = 'corrections' | 'index' | 'human-marks' | 'deal-decisions'

const kindOf = (path: string): CopyKind | null => {
  const m = /^(?:\d+-)?(corrections|index|human-marks|deal-decisions)[.\-( ]/.exec(basename(path))
  if (m) return m[1] as CopyKind
  const escrow = /\.(corrections|human-marks|deal-decisions)-preserve\.json$/.exec(basename(path))
  return escrow ? (escrow[1] as CopyKind) : null
}

function scrubParsed(kind: CopyKind, raw: unknown, scope: JournalScope): { value: unknown; changed: boolean } | null {
  if (kind === 'corrections') {
    if (!Array.isArray(raw)) return null
    let changed = false
    const value = raw.map((item) => {
      const parsed = CorrectionEntrySchema.safeParse(item)
      const r = scrubRawItem(item, scope, parsed.success ? parsed.data : undefined)
      if (r.tombstoned || r.redacted) changed = true
      return r.item
    })
    return { value, changed }
  }
  if (!raw || typeof raw !== 'object') return null
  if (kind === 'index') {
    const idx = raw as { ingested?: Record<string, unknown> }
    if (!idx.ingested || typeof idx.ingested !== 'object' || !(scope.file in idx.ingested))
      return { value: raw, changed: false }
    const { [scope.file]: _removed, ...rest } = idx.ingested
    return { value: { ...idx, ingested: rest }, changed: true }
  }
  if (kind === 'deal-decisions') {
    const file = raw as { v?: unknown; decisions?: unknown }
    if (file.v !== 1 || !file.decisions || typeof file.decisions !== 'object') return null
    const r = scrubDealDecisions(file as DealDecisionsScrubInput, scope)
    return { value: r.decisions, changed: r.removed + r.redacted > 0 }
  }
  const marks = raw as Partial<HumanMarks>
  if (marks.v !== 1 || !marks.dealOutcomes || !marks.commitmentStatus) return null
  const r = scrubHumanMarks(marks as HumanMarks, scope)
  return { value: r.marks, changed: r.removed > 0 }
}

async function scrubOne(
  s: Settings,
  path: string,
  scope: JournalScope,
  needles: string[],
  out: CopiesOutcome
): Promise<void> {
  const kind = kindOf(path)
  if (!kind) return
  let buf: Buffer
  try {
    buf = await readFile(path)
  } catch {
    out.unverifiable += 1
    return
  }
  if (buf.length === 0) return
  const decoded = decodeSavedResult(buf)
  if (!decoded.ok) {
    out.unverifiable += 1
    return
  }
  let raw: unknown
  try {
    raw = JSON.parse(decoded.text)
  } catch {
    if (mentions(decoded.text, needles)) {
      await rm(path, { force: true })
      out.deleted += 1
    }
    return
  }
  const result = scrubParsed(kind, raw, scope)
  if (!result) {
    if (mentions(decoded.text, needles)) {
      await rm(path, { force: true })
      out.deleted += 1
    }
    return
  }
  if (!result.changed) return
  await writeSaved(path, JSON.stringify(result.value, null, 2), !!s.encryptTranscripts)
  out.scrubbed += 1
}

/** Sync conflict copies and crash-left temp files of the agenda memory. Nothing reads them; calendar sync rebuilds
 *  the live file. */
const AGENDA_COPY = /^agenda-memory(?!\.json$).*\.(json|tmp)$/
/** How such a file starts when Métis wrote it: the encrypted envelope, or the plain store. */
const AGENDA_START = /^(ATKENC[12]\n|\s*\{\s*"(schema_version|updated_at|records)")/

/** Removes those copies, and the one a rebuild that was cut short left beside the folder, each only after it was read and
 *  recognised. Returns how many could not be read. */
async function dropAgendaCopies(root: string): Promise<number> {
  const beside = dirname(root)
  const escrow = `${basename(root)}.agenda-memory-preserve.json`
  const copies = [
    ...(await namesIn(root)).filter((name) => AGENDA_COPY.test(name)).map((name) => ({ dir: root, name })),
    ...(await namesIn(beside)).filter((name) => name === escrow).map((name) => ({ dir: beside, name }))
  ]
  let unread = 0
  for (const { dir, name } of copies) {
    const read = await storageAt(dir).read(name)
    if (read.status !== 'ok') {
      unread += 1
      continue
    }
    const head = read.bytes.subarray(0, 40).toString('latin1')
    if (!head || AGENDA_START.test(head)) await rm(join(dir, name), { force: true })
  }
  return unread
}

/** Takes the text of `file` (and of meetings no longer stored) out of the agenda memory and drops its copies. */
export async function scrubAgenda(s: Settings, file: string, why: Withdrawal = 'gone'): Promise<number> {
  const unread = await dropAgendaCopies(brainDir(s))
  const text = why === 'confidential' ? await readOwnFile(resolveMeetingsFolder(s), file) : null
  const dropped = await retractFromAgendaMemory(s, file, why, text === null ? undefined : savedMeeting(text))
  if (unread > 0) throw new Error('An agenda memory copy could not be read.')
  return dropped
}

/** Before a meeting is deleted. When nothing has read it yet, only its own file says that it is confidential. */
export async function hideEventIfConfidential(s: Settings, file: string): Promise<void> {
  if (!(await readMeetingFlag(resolveMeetingsFolder(s), file))) return
  await scrubAgenda(s, file, 'confidential').catch(() => undefined)
}

/** True when any file under `dir` cites a needle or cannot be read (the backup is then not worth keeping). */
async function backupIsTainted(dir: string, needles: string[], names: string[]): Promise<boolean> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (await backupIsTainted(full, needles, names)) return true
      continue
    }
    if (names.includes(entry.name)) return true
    try {
      const decoded = decodeSavedResult(await readFile(full))
      if (!decoded.ok) return true
      if (mentions(decoded.text, needles)) return true
    } catch {
      return true
    }
  }
  return false
}

/**
 * @param needles lower-case substrings that identify the meeting inside a copy that cannot be parsed: its file key,
 *   the removed commitments and the deleted entities' names (at least 4 characters each)
 * @param extractionFile the `<slug>.json` name of the meeting's stored extraction
 */
export async function scrubCopies(
  s: Settings,
  scope: JournalScope,
  needles: string[],
  extractionFile: string,
  /** When the meeting is only read again, nothing is taken away for good. */
  why: Withdrawal = 'gone'
): Promise<CopiesOutcome> {
  const out: CopiesOutcome = {
    scrubbed: 0,
    deleted: 0,
    unverifiable: 0,
    untouched: 0,
    backupDeleted: false,
    agendaFailed: false,
    copyHeld: false
  }
  for (const path of await listCopies(s)) {
    try {
      await scrubOne(s, path, scope, needles, out)
    } catch {
      out.unverifiable += 1
    }
  }
  // Before the Second-Brain purge, so a rebuild that follows cannot read the meeting's text back.
  try {
    out.scrubbed += await scrubAgenda(s, scope.file, why)
  } catch {
    out.unverifiable += 1
    out.agendaFailed = true
  }
  try {
    const mirror = await purgeOkfMirror(brainDir(s))
    out.deleted += mirror.deleted
    out.unverifiable += mirror.unverifiable
    out.untouched += mirror.untouched
  } catch {
    out.unverifiable += 1
  }
  const backup = `${brainDir(s)}.backup-v1`
  try {
    const present = await stat(backup).then(
      (st) => st.isDirectory(),
      () => false
    )
    if (present && (await backupIsTainted(backup, needles, [extractionFile]))) {
      await rm(backup, { recursive: true, force: true })
      out.backupDeleted = !(await exists(backup))
      if (out.backupDeleted) out.deleted += 1
    }
  } catch {
    out.unverifiable += 1
  }
  if (why !== 'read again') {
    try {
      const dated = await removeDatedCopies(brainDir(s))
      out.deleted += dated.removed
      out.copyHeld = dated.held > 0
    } catch {
      out.copyHeld = true
    }
  }
  return out
}

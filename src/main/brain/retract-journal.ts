import { createHash } from 'node:crypto'
import type { Settings } from '@shared/ipc'
import {
  AccountEntitySchema,
  DealEntitySchema,
  PersonEntitySchema,
  type CorrectionEntry,
  type EntityKind,
  type ProvenantField
} from '@shared/brain'
import { isRetractedTombstone, RETRACTED_KIND } from './conflict-copy-fence'
import { commitmentKey, slugify } from './entity-values'
import { withoutGraphEnds } from './merge-undo'
import {
  newTally,
  reduceAccountToHuman,
  reduceDealToHuman,
  reducePersonToHuman,
  retractAccount,
  retractDeal,
  retractField,
  retractPerson
} from './retract-entity'
import type { HumanMarks } from './human-marks'
import { journalToWrite, readCorrectionsJournalSafe } from './corrections'
import { writeJson } from './store'

/**
 * Scrub the correction journal and the human marks of content that came from a retracted meeting (BRAIN-S1).
 *
 * The journal is the human record that survives every rebuild, so a rebuild cannot be trusted to forget a deleted
 * meeting: a merge snapshot carries full copies of both entities (replay restores it into the survivor), a
 * `commitment_reject` carries the verbatim promise, a rename names the entity. Each entry is either
 *  - redacted in place: its snapshot loses the retracted meeting's items (a merge/unmerge stays usable), or
 *  - replaced by a content-free tombstone `{ seq, at, kind: 'retracted' }`. A tombstone is a kind this build's
 *    CorrectionEntrySchema does not know, so the existing forward-compat path (parseJournalFile) carries it verbatim
 *    through every rewrite at the same `seq`: sequencing stays intact, replay ignores it, and an older build keeps
 *    the whole journal readable instead of quarantining it.
 */

export interface JournalTombstone {
  seq: number
  at: string
  kind: typeof RETRACTED_KIND
}

/** Short fingerprint: the pending-retraction record and the scope hold these, never an entity id or a promise. */
export const fp = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 24)
export const deadFp = (kind: EntityKind, id: string): string => fp(`${kind}:${id}`)
export const keyFp = (text: string): string => fp(`commitment:${commitmentKey(text)}`)

export interface JournalScope {
  /** The retracted meeting's file key. */
  file: string
  /** deadFp() of every entity deleted by the retraction. */
  dead: ReadonlySet<string>
  /** keyFp() of every commitment the retraction removed. */
  removedKeys: ReadonlySet<string>
  /** keyFp() of every commitment a surviving meeting still states: its reject/mark stays. */
  survivingKeys: ReadonlySet<string>
  /**
   * Person erasure (BRAIN-S4): true for a journal item whose text names the forgotten person. Such an item becomes a
   * content-free tombstone whatever its kind. Absent for a meeting retraction, which never uses it.
   */
  matches?: (json: string) => boolean
  /**
   * Maps a deal key stored in the decisions sidecar to the deal it belongs to now (through the alias map of a merge),
   * so an entry kept under a merged-away key follows its surviving deal. Absent: the stored key is used as is.
   */
  resolveDeal?: (key: string) => string
}

const gone = (scope: JournalScope, text: string): boolean => {
  const k = keyFp(text)
  return scope.removedKeys.has(k) && !scope.survivingKeys.has(k)
}

/** A dead merge side's surface forms, to be removed from the surviving entity's aliases. */
export interface DeadForms {
  kind: EntityKind
  fromId: string
  intoId: string
  forms: string[]
}

export interface ScrubResult {
  item: unknown
  tombstoned: boolean
  redacted: boolean
  deadForms?: DeadForms
}

const keep = (item: unknown): ScrubResult => ({ item, tombstoned: false, redacted: false })
const tombstone = (e: { seq: number; at: string }, extra?: DeadForms): ScrubResult => ({
  item: { seq: e.seq, at: e.at, kind: RETRACTED_KIND } satisfies JournalTombstone,
  tombstoned: true,
  redacted: false,
  ...(extra ? { deadForms: extra } : {})
})

const isDead = (scope: JournalScope, kind: EntityKind, id: string): boolean =>
  scope.dead.has(deadFp(kind, id)) || scope.dead.has(deadFp(kind, slugify(id)))

/** Does this parsed-or-not value still mention the retracted meeting? (Safety net for shapes we cannot parse.) */
const mentions = (value: unknown, file: string): boolean =>
  JSON.stringify(value ?? null).includes(JSON.stringify(file).slice(1, -1))

function scrubSnapshotSide(
  kind: EntityKind,
  side: unknown,
  scope: JournalScope
): { side: unknown; dead: boolean; touched: boolean; forms: string[] } | null {
  const tally = newTally()
  if (kind === 'person') {
    const parsed = PersonEntitySchema.safeParse(side)
    if (!parsed.success) return null
    const r = retractPerson(parsed.data, scope.file, tally)
    const dead = isDead(scope, kind, parsed.data.id) || (r.touched && !r.supported && !r.humanKept)
    const out = r.humanKept ? reducePersonToHuman(r.entity) : r.entity
    return { side: out, dead, touched: r.touched, forms: [parsed.data.name, parsed.data.id, ...parsed.data.aliases] }
  }
  if (kind === 'account') {
    const parsed = AccountEntitySchema.safeParse(side)
    if (!parsed.success) return null
    const r = retractAccount(parsed.data, scope.file, tally)
    const dead = isDead(scope, kind, parsed.data.id) || (r.touched && !r.supported && !r.humanKept)
    const out = r.humanKept ? reduceAccountToHuman(r.entity) : r.entity
    return { side: out, dead, touched: r.touched, forms: [parsed.data.name, parsed.data.id, ...parsed.data.aliases] }
  }
  const parsed = DealEntitySchema.safeParse(side)
  if (!parsed.success) return null
  const r = retractDeal(parsed.data, scope.file, tally)
  const dead = isDead(scope, kind, parsed.data.id) || (r.touched && !r.supported && !r.humanKept)
  const out = r.humanKept ? reduceDealToHuman(r.entity) : r.entity
  return { side: out, dead, touched: r.touched, forms: [parsed.data.name, parsed.data.id, ...parsed.data.aliases] }
}

function scrubOldField(old: unknown, file: string): { value: unknown; changed: boolean } {
  if (!old || typeof old !== 'object' || !('source_file' in old) || !('superseded' in old))
    return { value: old, changed: false }
  const tally = newTally()
  const next = retractField(old as ProvenantField<unknown>, file, tally)
  const changed = tally.fields + tally.history > 0
  return { value: next ?? null, changed }
}

/** Scrub one typed journal entry. Pure. */
export function scrubJournalEntry(entry: CorrectionEntry, scope: JournalScope): ScrubResult {
  switch (entry.kind) {
    case 'entity_rename':
      return isDead(scope, entry.payload.kind, entry.payload.id) ? tombstone(entry) : keep(entry)
    case 'entity_unmerge':
      return keep(entry)
    case 'commitment_reject': {
      return gone(scope, entry.payload.text) ? tombstone(entry) : keep(entry)
    }
    case 'field_update': {
      if (isDead(scope, entry.payload.kind, entry.payload.id)) return tombstone(entry)
      const old = entry.snapshot?.oldField
      const scrubbed = scrubOldField(old, scope.file)
      if (!scrubbed.changed) return keep(entry)
      return { item: { ...entry, snapshot: { oldField: scrubbed.value } }, tombstoned: false, redacted: true }
    }
    case 'field_dismiss':
      // Feature 001: a dismissal is a human mark like a pin. It goes with its entity; otherwise it stays, so a value
      // the reviewer rejected is not suggested again after the rebuild a retraction triggers.
      return isDead(scope, entry.payload.kind, entry.payload.id) ? tombstone(entry) : keep(entry)
    case 'entity_merge': {
      const { kind, fromId, intoId } = entry.payload
      if (isDead(scope, kind, fromId) && isDead(scope, kind, intoId)) return tombstone(entry)
      const snap = entry.snapshot
      if (!snap) return mentions(entry, scope.file) ? tombstone(entry) : keep(entry)
      const from = scrubSnapshotSide(kind, snap.fromEntity, scope)
      const into = scrubSnapshotSide(kind, snap.intoEntity, scope)
      if (!from || !into) return mentions(entry, scope.file) ? tombstone(entry) : keep(entry)
      const fromDead = from.dead || isDead(scope, kind, fromId)
      const intoDead = into.dead || isDead(scope, kind, intoId)
      if (fromDead || intoDead) {
        const deadForms = fromDead && !intoDead ? { kind, fromId, intoId, forms: from.forms } : undefined
        return tombstone(entry, deadForms)
      }
      // What Undo would put back on other records is dropped when it cites the meeting.
      const citedByUndo = mentions(snap.undo, scope.file)
      const saved = withoutGraphEnds(snap.undo, (node) => {
        const [type, ...slug] = node.split(':')
        if (type === 'meeting') return node === `meeting:${slugify(scope.file)}`
        return (type === 'person' || type === 'account' || type === 'deal') && isDead(scope, type, slug.join(':'))
      })
      if (!from.touched && !into.touched && !citedByUndo && !saved.changed) return keep(entry)
      return {
        item: {
          ...entry,
          snapshot: { fromEntity: from.side, intoEntity: into.side, ...(citedByUndo ? {} : { undo: saved.undo }) }
        },
        tombstoned: false,
        redacted: true
      }
    }
  }
}

/** Scrub any raw journal item. Typed entries go through scrubJournalEntry; an unrecognized item that still mentions
 *  the retracted meeting cannot be edited safely, so it becomes a tombstone as well. */
export function scrubRawItem(item: unknown, scope: JournalScope, parsed?: CorrectionEntry): ScrubResult {
  if (isRetractedTombstone(item)) return keep(item)
  if (scope.matches?.(JSON.stringify(item ?? null))) {
    const seq = (item as { seq?: unknown } | null)?.seq
    const at = (item as { at?: unknown } | null)?.at
    return tombstone({ seq: typeof seq === 'number' ? seq : 0, at: typeof at === 'string' ? at : '' })
  }
  if (parsed) return scrubJournalEntry(parsed, scope)
  const seq = (item as { seq?: unknown } | null)?.seq
  const at = (item as { at?: unknown } | null)?.at
  if (mentions(item, scope.file))
    return tombstone({ seq: typeof seq === 'number' ? seq : 0, at: typeof at === 'string' ? at : '' })
  return keep(item)
}

export interface MarksScrub {
  marks: HumanMarks
  removed: number
}

/** Drop the human marks (deal outcome, commitment status) that belong to deleted deals or removed commitments. */
export function scrubHumanMarks(marks: HumanMarks, scope: JournalScope): MarksScrub {
  const next: HumanMarks = { v: 1, dealOutcomes: {}, commitmentStatus: {} }
  let removed = 0
  for (const [slug, mark] of Object.entries(marks.dealOutcomes)) {
    if (isDead(scope, 'deal', slug)) removed += 1
    else next.dealOutcomes[slug] = mark
  }
  for (const [key, mark] of Object.entries(marks.commitmentStatus)) {
    const sep = key.indexOf('::')
    const dealSlug = mark.dealSlug ?? (sep > -1 ? key.slice(0, sep) : '')
    const ckey = sep > -1 ? key.slice(sep + 2) : key
    const drop =
      (dealSlug !== '' && isDead(scope, 'deal', dealSlug)) ||
      (mark.personSlug !== undefined && isDead(scope, 'person', mark.personSlug)) ||
      gone(scope, ckey)
    if (drop) removed += 1
    else next.commitmentStatus[key] = mark
  }
  return { marks: next, removed }
}

/** The deal decisions sidecar as stored (deal-decisions.ts): entries stay unparsed so an entry this build cannot
 *  read is carried through verbatim. */
export interface DealDecisionsScrubInput {
  v: 1
  decisions: Record<string, unknown>
}

export interface DecisionsScrub {
  decisions: DealDecisionsScrubInput
  /** Entries dropped: the deal is deleted, or (person erasure) the entry names the person. */
  removed: number
  /** Entries kept but edited: the retracted meeting is no longer cited as evidence. */
  redacted: number
}

/**
 * Scrub the deal decisions: drop the entry of a deleted deal, and for a person erasure the whole entry whose text
 * names the person (its reason is free text the human wrote about the call); otherwise remove the retracted
 * meeting from the entry's cited evidence. An entry that cannot be read here is only dropped when its deal is dead
 * or it names the person.
 */
export function scrubDealDecisions(file: DealDecisionsScrubInput, scope: JournalScope): DecisionsScrub {
  const next: DealDecisionsScrubInput = { v: 1, decisions: {} }
  let removed = 0
  let redacted = 0
  for (const [slug, entry] of Object.entries(file.decisions)) {
    const live = scope.resolveDeal?.(slug) ?? slug
    if (isDead(scope, 'deal', slug) || isDead(scope, 'deal', live) || scope.matches?.(JSON.stringify(entry ?? null))) {
      removed += 1
      continue
    }
    const evidence = (entry as { evidence?: unknown } | null)?.evidence
    if (Array.isArray(evidence) && evidence.includes(scope.file)) {
      redacted += 1
      next.decisions[slug] = { ...(entry as object), evidence: evidence.filter((e) => e !== scope.file) }
    } else next.decisions[slug] = entry
  }
  return { decisions: next, removed, redacted }
}

export interface JournalOutcome {
  /** false when the live journal could not be read or edited safely (corrupt, locked, another device's key). */
  ok: boolean
  tombstoned: number
  redacted: number
  deadForms: DeadForms[]
}

/** Scrub the live journal (its OneDrive conflict copies are merged into it by the gate first). Idempotent. */
export async function scrubLiveJournal(s: Settings, scope: JournalScope): Promise<JournalOutcome> {
  const gate = await readCorrectionsJournalSafe(s)
  if (!gate.ok) return { ok: false, tombstoned: 0, redacted: 0, deadForms: [] }
  const typed: unknown[] = []
  const unrecognized: Array<{ index: number; item: unknown }> = []
  let tombstoned = 0
  let redacted = 0
  let changed = false
  const deadForms: DeadForms[] = []
  for (const entry of gate.entries) {
    const r = scrubRawItem(entry, scope, entry)
    if (r.deadForms) deadForms.push(r.deadForms)
    if (r.tombstoned) {
      tombstoned += 1
      changed = true
      unrecognized.push({ index: entry.seq, item: r.item })
    } else {
      if (r.redacted) {
        redacted += 1
        changed = true
      }
      typed.push(r.item)
    }
  }
  for (const u of gate.unrecognized) {
    const r = scrubRawItem(u.item, scope)
    if (r.tombstoned) {
      tombstoned += 1
      changed = true
      unrecognized.push({ index: u.index, item: r.item })
    } else unrecognized.push(u)
  }
  if (changed) await writeJson(s, 'corrections.json', journalToWrite(typed as CorrectionEntry[], unrecognized))
  return { ok: true, tombstoned, redacted, deadForms }
}

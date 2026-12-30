import { access, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import type { AccountEntity, BrainIndex, DealEntity, EntityKind, PersonEntity } from '@shared/brain'
import { auditLog, mainLog } from '../logger'
import { auditMeetingRef } from '../audit-meeting-ref'
import { meetingWithdrawn } from '../infra/meeting-withdrawn'
import { readSavedFile, resolveMeetingsFolder } from '../transcripts'
import { slugify } from './entity-values'
import { readDealDecisionsFile, writeDealDecisionsFile } from './deal-decisions'
import { readHumanMarks, writeMarks } from './human-marks'
import { invalidateMatchKeyDir } from './match-key-cache'
import {
  publishEntity,
  publishIndexes,
  publishMeetingCard,
  readConfidentialMeetings,
  removeFromWiki,
  removeMeetingCard,
  wikiDir
} from './publish'
import { type CleanupProtection, cleanupProtection, protector } from './cleanup-protection'
import { removePagesCiting } from './wiki-files'
import { extractionSlug } from './inputs'
import { pruneGraph } from './retract-graph'
import { scrubCopies } from './retract-copies'
import { holdingOkfRuns, okfLeftBehind } from './okf-mirror'
import { aliasMapForRemoval } from './alias-map-load'
import { anyUnseen, isRecord, type StoredFile } from './unseen-files'
import { readMeetingFlag } from './confidential-flags'
import { meetingKeyOf } from './confidential-sources'
import { resolveEntitySlug } from './corrections'
import { followRecords } from './foundation/follow'
import {
  newTally,
  reduceAccountToHuman,
  reduceDealToHuman,
  reducePersonToHuman,
  retractAccount,
  retractDeal,
  retractPerson,
  type RetractedEntity
} from './retract-entity'
import {
  deadFp,
  keyFp,
  scrubDealDecisions,
  scrubHumanMarks,
  scrubLiveJournal,
  type JournalScope
} from './retract-journal'
import {
  brainDir,
  listEntities,
  listMeetingExtractions,
  readAccount,
  readDeal,
  readGraph,
  readJson,
  readMeetingExtraction,
  readPerson,
  removeMeetingExtraction,
  usableIndexAsync,
  withEntityLock,
  writeAccount,
  writeDeal,
  writeGraph,
  writeJson,
  writePerson
} from './store'

/**
 * Per-meeting retraction (BRAIN-S1): remove everything derived from ONE meeting, immediately and deterministically,
 * with no LLM and no provider. Deleting a meeting used to remove only its extraction file and then ask for a full LLM
 * rebuild, which is refused while no provider is usable, so the entity files, the correction journal, the human
 * marks, the graph, the backups and the published wiki pages kept the meeting's quotes, commitments and signals.
 *
 * What it does, in one pass under the entity lock (every step is idempotent, so a crash is finished by running it
 * again; a pending record in `.brain/retract-pending.json` keeps the meeting key and fingerprints, never content):
 *  1. entities (person, account, deal): items citing only this meeting go, superseded values from another meeting
 *     are restored, an entity no surviving meeting supports is deleted (a human-pinned one keeps its human fields);
 *  2. merge tombstones whose target is gone are deleted; account people/deal lists lose the deleted entities;
 *  3. the correction journal and human marks lose what came from the meeting (retract-journal.ts);
 *  4. the brain graph is pruned (retract-graph.ts);
 *  5. backup, preserved, quarantine and escrow copies are scrubbed or deleted (retract-copies.ts);
 *  6. the published wiki pages of every affected entity and the meeting card are regenerated or removed.
 * The index ledger row and the extraction file stay with exciseDeletedMeeting (ingest.ts), which calls this first.
 * The full LLM rebuild stays available and optional: correctness no longer depends on it.
 */

export type RetractReason = 'delete' | 'confidential' | 'import-cancel' | 'reclassify' | 'policy'

export interface RetractionCounts {
  items: number
  fields: number
  refs: number
  history: number
  entities_deleted: number
  entities_reduced: number
  entities_updated: number
  tombstones_removed: number
  journal_tombstoned: number
  journal_redacted: number
  marks_removed: number
  graph_nodes: number
  graph_edges: number
  copies_scrubbed: number
  copies_deleted: number
  copies_unverifiable: number
  second_brain_untouched: number
  wiki_pages: number
  extractions: number
}

export interface RetractionReceipt {
  /** false when a step could not run (journal corrupt or unreadable here): the pending record is kept for a retry. */
  complete: boolean
  counts: RetractionCounts
  /** Lower-cased names of deleted entities plus the file key, to prune index lint warnings that mention them. */
  warningNeedles: string[]
}

interface PendingItem {
  at: string
  reason: RetractReason
  dead: string[]
  removed: string[]
  /** Set for a cleanup of old guesses: what it must not touch, so a resume after a quit spares the same records. */
  cleanup?: CleanupProtection
  /** Lower-cased names of deleted entities, kept only until the retraction completes (lint warning pruning). */
  names?: string[]
}
interface Pending {
  v: 1
  items: Record<string, PendingItem>
}

const PENDING_REL = 'retract-pending.json'
const KINDS = ['person', 'account', 'deal'] as const
type Entity = PersonEntity | AccountEntity | DealEntity
type Store = Record<EntityKind, Map<string, Entity>>

/** What several retractions in one batch share, so each file is read once. */
interface Batch {
  store: Store
  /** Per stored extraction: its meeting and the fingerprints of its promises. */
  extractions?: Map<string, { source: string; keys: string[] }>
}

function readExtractions(s: Settings): NonNullable<Batch['extractions']> {
  const out: NonNullable<Batch['extractions']> = new Map()
  for (const slug of listMeetingExtractions(s)) {
    const x = readMeetingExtraction(s, slug)
    if (x) out.set(slug, { source: x.source_file ?? '', keys: x.commitments.map((c) => keyFp(c.text)) })
  }
  return out
}

const emptyCounts = (): RetractionCounts => ({
  items: 0,
  fields: 0,
  refs: 0,
  history: 0,
  entities_deleted: 0,
  entities_reduced: 0,
  entities_updated: 0,
  tombstones_removed: 0,
  journal_tombstoned: 0,
  journal_redacted: 0,
  marks_removed: 0,
  graph_nodes: 0,
  graph_edges: 0,
  copies_scrubbed: 0,
  copies_deleted: 0,
  copies_unverifiable: 0,
  second_brain_untouched: 0,
  wiki_pages: 0,
  extractions: 0
})

function readPending(s: Settings): Pending {
  return (
    readJson<Pending>(s, PENDING_REL, (v) => {
      const p = v as Partial<Pending>
      if (p?.v !== 1 || !p.items || typeof p.items !== 'object') throw new Error('invalid pending record')
      return p as Pending
    }) ?? { v: 1, items: {} }
  )
}

async function writePending(s: Settings, pending: Pending): Promise<void> {
  if (Object.keys(pending.items).length > 0) return writeJson(s, PENDING_REL, pending)
  await rm(join(brainDir(s), PENDING_REL), { force: true })
}

/** Meeting keys whose retraction was started and not finished (a crash, a locked journal), with their reason. */
export function pendingRetractions(s: Settings): Array<{ file: string; reason: RetractReason }> {
  return Object.entries(readPending(s).items).map(([file, item]) => ({ file, reason: item.reason }))
}

export type UpdateIndex = (s: Settings, mutate: (idx: BrainIndex) => void) => Promise<void>

/** Finish retractions an earlier run left half done. `excise` is exciseDeletedMeeting (extraction + ledger row). */
export async function resumePendingRetractions(
  s: Settings,
  excise: (s: Settings, file: string) => Promise<unknown>,
  updateIndex: UpdateIndex
): Promise<number> {
  const pending = Object.entries(readPending(s).items)
  for (const [file, item] of pending) {
    if (item.reason === 'confidential' || isCalledOff(item)) await resumeFlagged(s, file, item, updateIndex)
    else if (item.reason === 'reclassify') await resumeReclassified(s, file, Date.parse(item.at), updateIndex)
    else if (item.reason === 'policy') await retractMeeting(s, file, { reason: 'policy' })
    else await excise(s, file)
  }
  return pending.length
}

/** The flag in the meeting's file decides about a removal it began, at every start again. When the file does not say, a
 *  removal that was called off here waits, and any other is finished. */
async function resumeFlagged(s: Settings, file: string, begun: PendingItem, updateIndex: UpdateIndex): Promise<void> {
  const folder = resolveMeetingsFolder(s)
  const looked = await readMeetingFlag(folder, file, { download: true }) // outside the lock: a download takes long
  const calledOff = isCalledOff(begun)
  const next = await withEntityLock(async (): Promise<'remove' | 'file again' | null> => {
    const item = readPending(s).items[file]
    if (item?.reason !== begun.reason || item.at !== begun.at) return null // decided anew since that look
    const flagged = (await readMeetingFlag(folder, file)) ?? looked // the file itself may have changed since
    if (flagged ?? !calledOff) return 'remove'
    if (flagged === null) return null
    if (!calledOff) await fileAgainInstead(s, file)
    return 'file again'
  })
  if (next === 'remove') await retractMeeting(s, file, { reason: 'confidential' })
  else if (next === 'file again') await resumeReclassified(s, file, Number.NEGATIVE_INFINITY, updateIndex)
}

/**
 * A meeting read again since its retraction began holds old and new facts that nothing tells apart. All of them go,
 * save what a person entered meanwhile, and its row with them: the next pass files it again from the stored reading,
 * without a model. That waits until every record answers, and so does a meeting whose row cannot be asked: taking the
 * facts out alone would leave a meeting that counts as read and has none.
 */
async function resumeReclassified(s: Settings, file: string, began: number, updateIndex: UpdateIndex): Promise<void> {
  const look = await usableIndexAsync(s)
  if ('unavailable' in look) return
  if ((look.index.ingested[file]?.at ?? 0) <= began) {
    await retractMeeting(s, file, { reason: 'reclassify' })
    return
  }
  const again = (key: string): Promise<void> => fileAgain(s, key, updateIndex)
  await retractMeetings(s, [file], 'reclassify', again, () => cleanupProtection(s))
}

/** Has the next pass file the meeting again. Rejects when the index did not take that, since it drops a change while it
 *  gives no answer: the retraction's record must stay then. */
async function fileAgain(s: Settings, file: string, updateIndex: UpdateIndex): Promise<void> {
  let taken = false
  await updateIndex(s, (idx) => {
    delete idx.ingested[file]
    idx.backfillRequested = true
    idx.revision += 1
    taken = true
  })
  if (!taken) throw new Error('the index gave no answer')
}

/** A reclassify begun at this time stands for a removal called off: the meeting is filed again whatever its row says. */
const CALLED_OFF = 0
const isCalledOff = ({ reason, at }: PendingItem): boolean => reason === 'reclassify' && Date.parse(at) === CALLED_OFF

/** From here on no start finishes the removal: some of the facts may be gone already, so the meeting is filed again. */
async function fileAgainInstead(s: Settings, file: string): Promise<void> {
  const { items } = readPending(s)
  const item: PendingItem = { ...items[file], reason: 'reclassify', at: new Date(CALLED_OFF).toISOString() }
  await writePending(s, { v: 1, items: { ...items, [file]: item } })
}

/** The confidential flag was taken away before the retraction it began was finished. Says whether one was begun. */
export const callOffConfidentialRetraction = (s: Settings, file: string, updateIndex: UpdateIndex): Promise<boolean> =>
  withEntityLock(async () => {
    if (readPending(s).items[file]?.reason !== 'confidential') return false
    await fileAgainInstead(s, file)
    try {
      await fileAgain(s, file, updateIndex)
      await clearPending(s, file)
    } catch (error) {
      mainLog.warn(`[brain] an unflagged meeting is filed again at the next start: ${String(error)}`)
    }
    return true
  })

function loadStore(s: Settings): Store {
  const out: Store = { person: new Map(), account: new Map(), deal: new Map() }
  for (const slug of listEntities(s, 'person')) {
    const e = readPerson(s, slug)
    if (e) out.person.set(slug, e)
  }
  for (const slug of listEntities(s, 'account')) {
    const e = readAccount(s, slug)
    if (e) out.account.set(slug, e)
  }
  for (const slug of listEntities(s, 'deal')) {
    const e = readDeal(s, slug)
    if (e) out.deal.set(slug, e)
  }
  return out
}

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false
  )

const entityPath = (s: Settings, kind: EntityKind, slug: string): string =>
  join(brainDir(s), 'entities', kind, `${slug}.json`)

const meetingFiles = (e: Entity): Set<string> => new Set(e.meetings.map((m) => m.file))

/** Entity files the store does not hold: tombstones are returned, a damaged file naming the meeting is deleted, and one
 *  that gave no answer is noted. */
async function sweepUnparsed(
  s: Settings,
  kind: EntityKind,
  live: Map<string, Entity>,
  file: string,
  c: RetractionCounts,
  unseen: StoredFile[]
) {
  const tombstones: Array<{ slug: string; target: string }> = []
  for (const slug of listEntities(s, kind)) {
    if (live.has(slug)) continue
    let text = ''
    try {
      text = readSavedFile(entityPath(s, kind, slug))
    } catch {
      unseen.push([kind, slug])
      continue
    }
    if (!text) continue
    let raw: { merged_into?: unknown } | undefined
    try {
      raw = JSON.parse(text) as { merged_into?: unknown }
      if (typeof raw.merged_into === 'string') {
        tombstones.push({ slug, target: raw.merged_into })
        continue
      }
    } catch {
      /* damaged JSON: handled below */
    }
    if (!text.includes(file)) continue
    if (isRecord(kind, raw, slug)) {
      unseen.push([kind, slug]) // not damaged: it gave no answer when the store was read
      continue
    }
    await rm(entityPath(s, kind, slug), { force: true })
    c.entities_deleted += 1
  }
  return tombstones
}

/** The wiki entity pages whose entity no longer exists. */
async function sweepOrphanWikiPages(s: Settings, store: Store): Promise<Array<[EntityKind, string]>> {
  const dirs: Record<EntityKind, string> = { person: 'people', account: 'accounts', deal: 'deals' }
  const orphans: Array<[EntityKind, string]> = []
  for (const kind of KINDS) {
    const dir = join(wikiDir(s), dirs[kind])
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      if (!name.endsWith('.md')) continue
      const id = name.slice(0, -3)
      if (!store[kind].has(id)) orphans.push([kind, id])
    }
  }
  return orphans
}

function commitmentKeysOf(e: Entity): string[] {
  return 'commitments' in e ? e.commitments.map((c) => c.text) : []
}

function pruneAccountLists(
  store: Store,
  touched: Set<string>,
  deadNames: Record<EntityKind, Set<string>>
): Set<string> {
  const changed = new Set<string>()
  const people = new Map<string, PersonEntity>()
  for (const p of (store.person as Map<string, PersonEntity>).values())
    for (const n of [p.name, p.id, ...p.aliases]) people.set(slugify(n), p)
  const deals = new Map<string, DealEntity>()
  for (const d of (store.deal as Map<string, DealEntity>).values())
    for (const n of [d.name, d.id, ...d.aliases]) deals.set(slugify(n), d)
  const shared = (a: Set<string>, b: Set<string>): boolean => [...a].some((m) => b.has(m))
  for (const [slug, entity] of store.account) {
    const acc = entity as AccountEntity
    const strict = touched.has(`account:${slug}`)
    const mine = meetingFiles(acc)
    const keep = (name: string, kind: 'person' | 'deal', index: Map<string, PersonEntity | DealEntity>): boolean => {
      const key = slugify(name)
      if (deadNames[kind].has(key)) return false
      if (!strict) return true
      const hit = index.get(key)
      return !!hit && shared(meetingFiles(hit), mine)
    }
    const nextPeople = acc.people.filter((n) => keep(n, 'person', people))
    const nextDeals = acc.deals.filter((n) => keep(n, 'deal', deals))
    if (nextPeople.length !== acc.people.length || nextDeals.length !== acc.deals.length) {
      store.account.set(slug, { ...acc, people: nextPeople, deals: nextDeals })
      changed.add(`account:${slug}`)
    }
  }
  return changed
}

async function retractLocked(
  s: Settings,
  file: string,
  reason: RetractReason,
  counts: RetractionCounts,
  batch: Batch = { store: loadStore(s) },
  cleanup?: CleanupProtection
): Promise<{
  complete: boolean
  store: Store
  changed: Set<string>
  deleted: Array<[EntityKind, string]>
  needles: string[]
}> {
  const pending = readPending(s)
  const prior = pending.items[file]
  const item: PendingItem = prior ?? { at: new Date().toISOString(), reason, dead: [], removed: [] }
  // A later retraction for another reason (the person deletes the meeting) spares nothing.
  if (item.reason !== reason) {
    delete item.cleanup
    item.reason = reason
  }
  if (cleanup) item.cleanup = cleanup
  await writePending(s, { v: 1, items: { ...pending.items, [file]: item } })

  const { store } = batch
  const protect = item.cleanup ? protector(store, item.cleanup) : undefined
  const names = await aliasMapForRemoval(s) // before any merge entry is tombstoned: decisions kept under a merged-away key
  const tally = newTally()
  const dead = new Set(item.dead)
  const touched = new Set<string>()
  const changed = new Set<string>()
  const deleted: Array<[EntityKind, string]> = []
  const deadNames: Record<EntityKind, Set<string>> = { person: new Set(), account: new Set(), deal: new Set() }
  const needles = [file.toLowerCase(), ...(item.names ?? [])]

  const retract = (kind: EntityKind, entity: Entity): RetractedEntity<Entity> =>
    kind === 'person'
      ? retractPerson(entity as PersonEntity, file, tally)
      : kind === 'account'
        ? retractAccount(entity as AccountEntity, file, tally)
        : retractDeal(entity as DealEntity, file, tally)
  const reduce = (kind: EntityKind, entity: Entity): Entity =>
    kind === 'person'
      ? reducePersonToHuman(entity as PersonEntity)
      : kind === 'account'
        ? reduceAccountToHuman(entity as AccountEntity)
        : reduceDealToHuman(entity as DealEntity)

  for (const kind of KINDS) {
    for (const [slug, entity] of [...store[kind]]) {
      const protection = protect?.(kind, slug, entity)
      if (protection === 'hold') continue
      const r = retract(kind, entity)
      if (!r.touched) continue
      touched.add(`${kind}:${slug}`)
      if (r.supported) {
        store[kind].set(slug, r.entity)
        changed.add(`${kind}:${slug}`)
      } else if (r.humanKept || protection === 'keep') {
        store[kind].set(slug, reduce(kind, r.entity))
        changed.add(`${kind}:${slug}`)
        counts.entities_reduced += 1
      } else {
        store[kind].delete(slug)
        deleted.push([kind, slug])
        dead.add(deadFp(kind, slug))
        dead.add(deadFp(kind, entity.id || slug))
        deadNames[kind].add(slugify(entity.name))
        needles.push(entity.name.toLowerCase())
        counts.entities_deleted += 1
      }
    }
  }
  for (const c of pruneAccountLists(store, touched, deadNames)) changed.add(c)

  // The meeting's own stored extraction names the promises it made, even where an entity never held them.
  const removed = new Set(item.removed)
  const surviving = new Set<string>()
  let extractionSeen = false
  batch.extractions ??= readExtractions(s)
  for (const x of batch.extractions.values()) {
    const own = x.source === file
    extractionSeen ||= own
    for (const key of x.keys) (own ? removed : surviving).add(key)
  }
  counts.extractions = extractionSeen ? 1 : 0
  for (const k of tally.commitmentKeys) removed.add(keyFp(k))
  for (const kind of KINDS)
    for (const e of store[kind].values()) for (const t of commitmentKeysOf(e)) surviving.add(keyFp(t))
  item.dead = [...dead]
  item.names = needles.slice(1)
  item.removed = [...removed]
  await writePending(s, { v: 1, items: { ...readPending(s).items, [file]: item } })

  const scope: JournalScope = {
    file,
    dead,
    // The cleanup never scrubs what a person wrote about a promise, not even in an old copy.
    removedKeys: item.cleanup ? new Set() : removed,
    survivingKeys: surviving,
    resolveDeal: (key) => resolveEntitySlug(names.map, 'deal', key)
  }
  let complete = names.complete
  // Nothing a person entered is about a record the cleanup removes, so their own files stay untouched.
  const journal = item.cleanup
    ? { ok: true, tombstoned: 0, redacted: 0, deadForms: [] }
    : await scrubLiveJournal(s, scope)
  if (journal.ok) {
    counts.journal_tombstoned = journal.tombstoned
    counts.journal_redacted = journal.redacted
    for (const gone of journal.deadForms) {
      // The merged-away entity existed only because of this meeting: its tombstone file and graph node go too.
      dead.add(deadFp(gone.kind, gone.fromId))
      await rm(entityPath(s, gone.kind, gone.fromId), { force: true })
      counts.tombstones_removed += 1
      const forms = new Set(gone.forms.map((f) => slugify(f)))
      const entity = store[gone.kind].get(gone.intoId)
      if (!entity) continue
      const aliases = entity.aliases.filter((a) => !forms.has(slugify(a)))
      if (aliases.length === entity.aliases.length) continue
      store[gone.kind].set(gone.intoId, { ...entity, aliases } as Entity)
      changed.add(`${gone.kind}:${gone.intoId}`)
    }
  } else complete = false
  if (!item.cleanup)
    try {
      const marks = scrubHumanMarks(await readHumanMarks(s), scope)
      if (marks.removed > 0) await writeMarks(s, marks.marks)
      counts.marks_removed = marks.removed
    } catch (error) {
      mainLog.warn(`[brain] human marks could not be scrubbed after a retraction: ${String(error)}`)
      complete = false
    }
  if (!item.cleanup)
    try {
      const decisions = scrubDealDecisions(await readDealDecisionsFile(s), scope)
      if (decisions.removed + decisions.redacted > 0) await writeDealDecisionsFile(s, decisions.decisions)
    } catch (error) {
      mainLog.warn(`[brain] deal decisions could not be scrubbed after a retraction: ${String(error)}`)
      complete = false
    }

  for (const key of changed) {
    const [kind, slug] = [key.slice(0, key.indexOf(':')) as EntityKind, key.slice(key.indexOf(':') + 1)]
    const entity = store[kind].get(slug)
    if (!entity) continue
    if (kind === 'person') await writePerson(s, slug, entity as PersonEntity)
    else if (kind === 'account') await writeAccount(s, slug, entity as AccountEntity)
    else await writeDeal(s, slug, entity as DealEntity)
    counts.entities_updated += 1
  }
  for (const [kind, slug] of deleted) {
    await rm(entityPath(s, kind, slug), { force: true })
    invalidateMatchKeyDir(join(brainDir(s), 'entities', kind))
  }
  // Merge tombstones whose target is gone, and damaged entity files that name the meeting.
  const unseen: StoredFile[] = []
  for (const kind of KINDS) {
    const tombs = await sweepUnparsed(s, kind, store[kind], file, counts, unseen)
    const next = new Map(tombs.map((t) => [t.slug, t.target]))
    for (const t of tombs) {
      let end = t.target
      for (let hops = 0; next.has(end) && hops < 16; hops += 1) end = next.get(end) as string
      if (store[kind].has(end) || (!next.has(end) && (await exists(entityPath(s, kind, end))))) continue
      await rm(entityPath(s, kind, t.slug), { force: true })
      counts.tombstones_removed += 1
    }
    invalidateMatchKeyDir(join(brainDir(s), 'entities', kind))
  }
  if (await anyUnseen(s, unseen)) complete = false // the record may still hold the meeting

  const meetingsOf = new Map<string, Set<string>>()
  const sectorOf = new Map<string, string>()
  for (const kind of KINDS) for (const [slug, e] of store[kind]) meetingsOf.set(`${kind}:${slug}`, meetingFiles(e))
  for (const [slug, a] of store.account)
    if (touched.has(`account:${slug}`)) sectorOf.set(`account:${slug}`, (a as AccountEntity).sector)
  const isDead = (nodeId: string): boolean => {
    const i = nodeId.indexOf(':')
    const kind = nodeId.slice(0, i)
    return (kind === 'person' || kind === 'account' || kind === 'deal') && dead.has(deadFp(kind, nodeId.slice(i + 1)))
  }
  const pruned = pruneGraph(readGraph(s), { file, isDead, meetingsOf, sectorOf })
  counts.graph_nodes = pruned.removedNodes
  counts.graph_edges = pruned.removedEdges
  if (pruned.removedNodes + pruned.removedEdges + deleted.length > 0) await writeGraph(s, pruned.graph)

  const damaged = [file, ...tally.commitmentKeys, ...needles].map((n) => n.toLowerCase()).filter((n) => n.length >= 4)
  const removal = item.reason !== 'reclassify'
  const fileGone = removal && item.reason !== 'confidential'
  const copies = await scrubCopies(s, scope, damaged, `${extractionSlug(file)}.json`, removal, fileGone)
  if (copies.agendaFailed || copies.copyHeld) complete = false
  // A confidential meeting keeps its transcript and nothing derived from it, the stored extraction included.
  if (reason === 'confidential' && !removeMeetingExtraction(s, extractionSlug(file)).gone) complete = false
  // One of our second-brain pages that could not be removed still holds the meeting: keep the record, so it is retried.
  if (okfLeftBehind(brainDir(s)) > 0) complete = false
  counts.copies_scrubbed = copies.scrubbed
  counts.copies_deleted = copies.deleted
  counts.copies_unverifiable = copies.unverifiable
  counts.second_brain_untouched = copies.untouched

  counts.items = tally.items
  counts.fields = tally.fields
  counts.refs = tally.refs
  counts.history = tally.history
  return { complete, store, changed, deleted, needles }
}

async function clearPending(s: Settings, file: string): Promise<void> {
  const left = readPending(s)
  delete left.items[file]
  await writePending(s, left)
}

/** Republish what the retraction touched: regenerate the affected entity pages and indexes, remove the rest.
 *  Returns how many wiki files that may hold the meeting could not be checked or removed. */
async function refreshWiki(
  s: Settings,
  files: readonly string[],
  run: { store: Store; changed: Set<string>; deleted: Array<[EntityKind, string]> },
  counts: RetractionCounts
): Promise<number> {
  let failed = 0
  const note = (ok: boolean): void => {
    if (!ok) failed += 1
  }
  const gone = run.deleted.map(([kind, id]) => `${kind}:${id}`)
  failed += await followRecords(brainDir(s), { write: !!s.publishBrainPages, changed: run.changed, gone })
  for (const [kind, id] of run.deleted) note(await removeFromWiki(s, kind, id))
  for (const [kind, id] of await sweepOrphanWikiPages(s, run.store)) {
    const removed = await removeFromWiki(s, kind, id, id) // a copy of a page is not an orphan
    note(removed)
    if (removed) counts.wiki_pages += 1
  }
  counts.wiki_pages += run.deleted.length
  if (!s.publishBrainPages) {
    for (const key of run.changed) {
      const i = key.indexOf(':')
      note(await removeFromWiki(s, key.slice(0, i) as EntityKind, key.slice(i + 1)))
    }
    for (const file of files) note(await removeMeetingCard(s, file))
    return failed
  }
  const confidential = await readConfidentialMeetings(s)
  for (const key of run.changed) {
    const i = key.indexOf(':')
    note(await publishEntity(s, key.slice(0, i) as EntityKind, key.slice(i + 1), confidential))
    counts.wiki_pages += 1
  }
  // A deleted or confidential-flagged meeting gets no card: publishMeetingCard unlinks it in both cases.
  // Its result is not counted: a deleted or unreadable transcript has no card to write, and the sweep after this
  // checks what is left.
  for (const file of files) await publishMeetingCard(s, file, confidential)
  await publishIndexes(s, confidential)
  return failed
}

/** Pages count as left over, so the record stays and the refresh is tried again. */
function pagesNotRefreshed(error: unknown): number {
  mainLog.warn(`[brain] wiki refresh after a retraction did not finish: ${String(error)}`)
  return 1
}

/** Drop lint warnings that name the retracted meeting or a deleted entity (they are recomputed by the next lint). */
export function pruneWarnings(warnings: string[], needles: readonly string[]): string[] {
  const usable = needles.filter((n) => n.length >= 3)
  return warnings.filter((w) => !usable.some((n) => w.toLowerCase().includes(n)))
}

/** The organizer is held off for the whole retraction, so nothing is written back while it runs. */
export const retractMeeting = holdingOkfRuns(retract)

async function retract(
  s: Settings,
  rawFile: string,
  opts: { reason?: RetractReason } = {}
): Promise<RetractionReceipt> {
  const file = meetingKeyOf(rawFile)
  const reason = opts.reason ?? 'delete'
  // Saved answers made from meetings go with it. A reclassified meeting is only read again.
  if (reason !== 'reclassify') await meetingWithdrawn()
  const counts = emptyCounts()
  let complete = false
  let needles = [file.toLowerCase()]
  try {
    // A profile with no brain store has nothing derived: do not create one just to find that out.
    if (await exists(brainDir(s))) {
      const run = await withEntityLock(() => retractLocked(s, file, reason, counts))
      needles = run.needles
      let pagesLeft = await refreshWiki(s, [file], run, counts).catch(pagesNotRefreshed)
      // Last, so a renamed or conflict copy of a page cannot keep the meeting, nor one that was not written again.
      if (reason === 'delete' || reason === 'confidential') pagesLeft += await removePagesCiting(s, file)
      // The record goes only now, so a quit or a failure before this point is finished at the next start. A page left
      // over does not hold the record of a reclassified meeting (see retractBatch): reading it again writes its pages.
      complete = run.complete && (pagesLeft === 0 || reason === 'reclassify')
      if (complete) await withEntityLock(() => clearPending(s, file))
    } else complete = true
  } catch (error) {
    mainLog.warn(
      `[brain] retraction of a meeting did not finish: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  // Content-free receipt: an opaque date stamp for the meeting and a count per store, never a name or a quote.
  auditLog('brain.meeting_retracted', { meetingRef: auditMeetingRef(file), reason, complete, ...counts })
  return { complete, counts, warningNeedles: needles }
}

/**
 * Several meetings at once, for cleanup jobs: the entity files and stored extractions are read once and the wiki is
 * refreshed once. `settled` runs under the entity lock for each meeting whose retraction is complete, and has it read
 * or filed again; the rest stay pending.
 */
export const retractMeetings = holdingOkfRuns(retractBatch)

async function retractBatch(
  s: Settings,
  files: readonly string[],
  reason: RetractReason,
  settled: (file: string) => void | Promise<void>,
  /** Read under the entity lock, so nothing a person enters meanwhile is missed. null: remove nothing. */
  protection: () => Promise<CleanupProtection | null>
): Promise<void> {
  if (reason !== 'reclassify' && files.length) await meetingWithdrawn()
  if (!(await exists(brainDir(s)))) {
    for (const file of files) await settled(file)
    return
  }
  const counts = emptyCounts()
  const changed = new Set<string>()
  const deleted: Array<[EntityKind, string]> = []
  const done: string[] = []
  const store = await withEntityLock(async () => {
    const batch: Batch = { store: loadStore(s) }
    const cleanup = await protection()
    if (!cleanup) return batch.store
    for (const file of files) {
      let complete = false
      try {
        const run = await retractLocked(s, file, reason, counts, batch, cleanup)
        for (const key of run.changed) changed.add(key)
        deleted.push(...run.deleted)
        complete = run.complete
        if (complete) {
          await settled(file)
          done.push(file)
          // Its promises no longer count as stated by a surviving meeting.
          for (const [slug, x] of batch.extractions ?? []) if (x.source === file) batch.extractions?.delete(slug)
        }
      } catch (error) {
        mainLog.warn(`[brain] retraction of a meeting did not finish: ${String(error)}`)
      }
      auditLog('brain.meeting_retracted', { meetingRef: auditMeetingRef(file), reason, complete })
    }
    return batch.store
  })
  const pagesLeft = await refreshWiki(s, files, { store, changed, deleted }, counts).catch(pagesNotRefreshed)
  // A deletion's record stays while a page of ours may still hold the meeting, so the next start retries it. A
  // reclassified meeting is read again, and a late retry would take the new reading back out: its record goes now.
  // removePagesCiting is not run here: this cleanup holds some records back, and their pages must stay.
  if (reason === 'delete' && pagesLeft > 0) return
  await withEntityLock(async () => {
    for (const file of done) await clearPending(s, file)
  })
}

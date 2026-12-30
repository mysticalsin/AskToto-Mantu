import { createHash } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { Settings } from '@shared/ipc'
import {
  type AccountEntity,
  type DealEntity,
  type EntityKind,
  type MeetingExtraction,
  type PersonEntity
} from '@shared/brain'
import { auditLog, mainLog } from '../logger'
import { readSavedFile, resolveMeetingsFolder } from '../transcripts'
import { aliasMapForRemoval, AliasMapUnavailableError } from './alias-map-load'
import { resolveEntitySlug } from './corrections'
import { followRecords } from './foundation/follow'
import { slugify } from './entity-values'
import {
  addSuppressedFirstNames,
  addSuppressedForms,
  erasureFinished,
  SuppressionListUnreadableError
} from './forget-suppress'
import {
  clearFirstNames,
  counterpartNames,
  firstNameOf,
  fold,
  makeMatcher,
  nameWords,
  namesAlone,
  scrubAlone,
  scrubEntity,
  scrubExtractionOf,
  type Matcher
} from './forget-scrub'
import { readMeetingFields } from '../features/meetings/meeting-document'
import { readDealDecisionsFile, writeDealDecisionsFile } from './deal-decisions'
import { readHumanMarks, writeMarks } from './human-marks'
import { updateIndex } from './ingest'
import { forgetPersonFromAgendaMemory } from './agenda-memory'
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
import { removeGeneratedPage } from './wiki-files'
import { scrubCopies } from './retract-copies'
import { commitmentKey } from './entity-values'
import {
  deadFp,
  keyFp,
  scrubDealDecisions,
  scrubHumanMarks,
  scrubLiveJournal,
  type JournalScope
} from './retract-journal'
import { pruneGraph } from './retract-graph'
import { anyUnseen, type StoredFile } from './unseen-files'
import { isUsersEntry } from './who-said'
import { SELF_PERSON_SLUG } from './merge-extraction'
import {
  brainDir,
  countBrainRemoval,
  indexUnavailableAsync,
  listEntities,
  listMeetingExtractions,
  readAccount,
  readDeal,
  readGraph,
  readMeetingExtraction,
  readPerson,
  withEntityLock,
  writeAccount,
  writeDeal,
  writeGraph,
  writeMeetingExtraction,
  writePerson
} from './store'

// The rule Forget applies to a stored extraction lives with the other pure helpers; re-exported here as Forget's own.
export { scrubExtractionOf } from './forget-scrub'

/**
 * "Forget a person" (enterprise plan S4): erase ONE data subject from everything the brain derived, on request.
 *
 * Under the entity lock, in this order (every step is idempotent, so a failed run is finished by running it again;
 * the person's own entity file is deleted LAST, because it is what names the forms to look for):
 *  1. the suppression list learns the person's name forms (salted hashes), so re-extraction cannot bring them back;
 *  A first name used alone counts in the meetings they took part in where nobody else goes by it (forget-scrub.ts).
 *  2. every stored meeting extraction loses what mentions them: people, commitments, signals, quotes, the opportunity
 *     block's items, recruiting evidence when they are the candidate, and the call metrics of a call that had them
 *     as its only counterpart (the rule is `scrubExtractionOf` in forget-scrub.ts, given the transcript when it is still
 *     on disk, the same call the suppression gate makes on every later write);
 *  3. every OTHER entity (accounts, deals, people) loses the items and list entries that mention them;
 *  4. the correction journal and the human marks, then every journal / index / marks copy (conflict copies, preserved
 *     copies, escrow, the v1 backup), through S1's scrubbers: an entry naming them becomes a content-free tombstone;
 *  5. the graph node and its edges, and the notes in the index that name them; 6. the published wiki pages;
 *  7. their entity file and merge tombstones, then the wiki indexes. A wiki failure keeps the entity and reports
 *     complete:false, so running the erasure again finishes it.
 * The receipt is counts and a short hash of the entity id, never a name. The meeting TRANSCRIPTS are the user's own
 * records and are not touched here: delete a meeting to delete its transcript.
 */

const SENTINEL_FILE = '\u0000person-erasure'
const KINDS = ['person', 'account', 'deal'] as const

export interface ForgetCounts {
  extractions: number
  items: number
  entities: number
  journal: number
  marks: number
  copies: number
  graph: number
  wiki_pages: number
  /** Saved copies that could not be read, so they may still name the person. Absent when there are none. */
  unverifiable?: number
}

export type ForgetResult =
  | { ok: true; found: true; complete: boolean; idHash: string; counts: ForgetCounts }
  | { ok: true; found: false; idHash: string }
  | { ok: false; error: string }

const emptyCounts = (): ForgetCounts => ({
  extractions: 0,
  items: 0,
  entities: 0,
  journal: 0,
  marks: 0,
  copies: 0,
  graph: 0,
  wiki_pages: 0
})

/** A short, unsalted hash of the entity id: enough for a person to match a receipt line, not a way back to the name. */
export const personIdHash = (id: string): string =>
  createHash('sha256').update(`person:${id}`).digest('hex').slice(0, 12)

function tombstonePointingAt(s: Settings, slug: string): string[] {
  const out: string[] = []
  for (const other of listEntities(s, 'person')) {
    if (other === slug) continue
    try {
      const raw = JSON.parse(readSavedFile(join(brainDir(s), 'entities', 'person', `${other}.json`))) as {
        merged_into?: unknown
      }
      if (raw.merged_into === slug) out.push(other)
    } catch {
      /* not a readable tombstone */
    }
  }
  return out
}

/** The transcript of a stored extraction when it is still on disk: it says who the counterparts were once `people` cannot. */
function transcriptOf(s: Settings, x: MeetingExtraction): string | undefined {
  if (!x.source_file) return undefined
  try {
    return readSavedFile(join(resolveMeetingsFolder(s), x.source_file))
  } catch {
    return undefined // the transcript was deleted; the stored people list is all the rule has
  }
}

/** A turn for the windows after every few meetings or records: reading thousands in one go stops the whole app. The
 *  entity lock is held, so nothing else writes them meanwhile. */
function giveWay(): () => Promise<void> {
  let done = 0
  return async () => {
    done += 1
    if (done % 10 === 0) await new Promise<void>((resolve) => setImmediate(resolve))
  }
}

/**
 * The meetings, by file, where the person's first name alone can only mean them, with the names for each: they took part
 * and nobody else there goes by it. None while a person record gives no answer: it may be somebody of that name.
 */
async function firstNameMeetings(
  s: Settings,
  person: PersonEntity,
  own: ReadonlySet<string>,
  isHers: Matcher,
  transcript: (x: MeetingExtraction) => string | undefined
): Promise<Map<string, { alone: Matcher; date: string; names: string[] }>> {
  const out = new Map<string, { alone: Matcher; date: string; names: string[] }>()
  const names = [...new Set([person.name, ...person.aliases].map(firstNameOf).filter((n) => n !== null))]
  if (names.length === 0) return out
  const pause = giveWay()
  // Only somebody with one of these words in their name can make it unclear.
  const others: Array<{ names: string[]; files: Set<string>; named: Matcher }> = []
  const unread: StoredFile[] = []
  for (const other of listEntities(s, 'person')) {
    await pause()
    if (own.has(other)) continue
    const record = readPerson(s, other)
    if (!record) {
      unread.push(['person', other])
      continue
    }
    const called = [record.name, ...record.aliases]
    if (isHers(record.name) || !called.some((n) => nameWords(n).some((w) => names.includes(fold(w))))) continue
    others.push({ names: called, files: new Set(record.meetings.map((mt) => mt.file)), named: makeMatcher(called) })
  }
  if (await anyUnseen(s, unread)) return out
  const took = new Set(person.meetings.map((mt) => mt.file))
  const userName = s.profile?.name ?? ''
  for (const fileSlug of listMeetingExtractions(s)) {
    await pause()
    const x = readMeetingExtraction(s, fileSlug)
    if (!x?.source_file) continue
    const file = x.source_file
    const said = transcript(x)
    const labels = said === undefined ? [] : counterpartNames(said)
    if (!took.has(file) && ![...x.people.map((p) => p.name), ...labels].some(isHers)) continue
    const written = `${JSON.stringify(x)}\n${said ?? ''}`
    const folded = fold(written)
    if (!names.some((n) => folded.includes(n))) continue
    const present = others.filter((o) => o.files.has(file) || o.named(written)).flatMap((o) => o.names)
    const meeting = { x, transcript: said, others: present, isHers, userName }
    const meant = names.filter(clearFirstNames((w) => names.includes(w), meeting))
    if (meant.length === 0) continue
    const date = said === undefined ? '' : readMeetingFields(said).date
    out.set(file, { alone: namesAlone((w) => meant.includes(w)), date, names: meant })
  }
  return out
}

export async function forgetPerson(s: Settings, rawId: string): Promise<ForgetResult> {
  const requested = String(rawId ?? '').trim()
  if (!requested) return { ok: false, error: 'No person given.' }
  try {
    return await withEntityLock(() => forgetLocked(s, requested))
  } catch (error) {
    mainLog.warn(`[brain] forget person failed: ${error instanceof Error ? error.message : String(error)}`)
    return { ok: false, error: 'The person could not be fully erased. Nothing was lost; try again.' }
  } finally {
    countBrainRemoval() // however far it got: the last step removes files and writes nothing after them
  }
}

async function forgetLocked(s: Settings, requested: string): Promise<ForgetResult> {
  const names = await aliasMapForRemoval(s)
  const slug = resolveEntitySlug(names.map, 'person', requested)
  const person = readPerson(s, slug) ?? readPerson(s, slugify(requested))
  if (!person) {
    if (!names.complete) throw new AliasMapUnavailableError() // a silent record may be this person's: not "unknown"
    // A previous run may have deleted the entity and then failed to refresh the wiki indexes; finish that here.
    if (s.publishBrainPages) await publishIndexes(s).catch(() => undefined)
    return { ok: true, found: false, idHash: personIdHash(slugify(requested)) }
  }
  const id = person.id || slug
  // The user's own ledger is named "You": erasing that word would erase nearly every record.
  if (id === SELF_PERSON_SLUG || isUsersEntry(person, s))
    return { ok: false, error: 'This is your own list of promises, not a contact.' }
  const counts = emptyCounts()
  const tombIds = tombstonePointingAt(s, id)
  const forms = [person.name, id, slug, ...person.aliases, ...tombIds]
  const m = makeMatcher(forms)
  const files = new Set<string>()
  const changed = new Set<string>()
  // The entity names its meetings, so a retry (whose extractions are already scrubbed) still refreshes their cards.
  for (const mt of person.meetings) files.add(mt.file)

  // 1. Suppress first, so a concurrent ingest cannot resurrect while the rest runs.
  try {
    await addSuppressedForms(s, forms, [id, slug])
  } catch (error) {
    if (!(error instanceof SuppressionListUnreadableError)) throw error
    // Nothing has been written yet. The receipt names no one: only the short id hash.
    auditLog('brain.person_forgotten', {
      idHash: personIdHash(id),
      complete: false,
      refused: 'suppression_list_unreadable'
    })
    return { ok: false, error: 'Try again shortly.' }
  }

  // Read before anything is removed: who else was in a meeting is what says whether a first name is clear there.
  const transcripts = new Map<string, string | undefined>() // each is read, and decrypted, once
  const transcript = (x: MeetingExtraction): string | undefined => {
    const file = x.source_file ?? ''
    if (!transcripts.has(file)) transcripts.set(file, transcriptOf(s, x))
    return transcripts.get(file)
  }
  const byFirstName = await firstNameMeetings(s, person, new Set([slug, id, ...tombIds]), m, transcript)
  await addSuppressedFirstNames(
    s,
    [...byFirstName.values()].filter((meeting) => meeting.date)
  )

  // 2. Stored meeting extractions.
  const notRead: StoredFile[] = []
  const pause = giveWay()
  for (const fileSlug of listMeetingExtractions(s)) {
    await pause()
    const x = readMeetingExtraction(s, fileSlug)
    if (!x) {
      notRead.push(['meeting', fileSlug])
      continue
    }
    const alone = byFirstName.get(x.source_file ?? '')?.alone
    const r = scrubExtractionOf(x, alone ? (t) => m(t) || alone(t) : m, transcript(x))
    if (r.items === 0) continue
    await writeMeetingExtraction(s, fileSlug, r.x)
    counts.extractions += 1
    counts.items += r.items
    if (x.source_file) files.add(x.source_file)
  }

  // 3. Every other entity.
  const removedKeys = new Set<string>()
  let unscrubbed = false // an entity that could not be rewritten
  const unread: string[] = [] // merged away, or a record that gives no answer: its page may name the person
  for (const c of person.commitments) removedKeys.add(keyFp(c.text))
  const clearFiles = new Set(byFirstName.keys())
  const keptKeys = new Set<string>()
  const byFirstKeys = new Set<string>() // removed for the first name alone: the same words may stand elsewhere
  for (const kind of KINDS) {
    for (const other of listEntities(s, kind)) {
      if (kind === 'person' && (other === slug || tombIds.includes(other))) continue
      await pause()
      const e =
        kind === 'person' ? readPerson(s, other) : kind === 'account' ? readAccount(s, other) : readDeal(s, other)
      if (!e) {
        unread.push(`${kind}:${other}`)
        notRead.push([kind, other])
        continue
      }
      const before = 'commitments' in e ? e.commitments.map((c) => c.text) : []
      const r = scrubEntity(kind, e, m, (record, tally) => scrubAlone(record, byFirstName, tally))
      if (r.kept) unscrubbed = true
      for (const c of 'commitments' in r.e ? r.e.commitments : []) keptKeys.add(keyFp(c.text))
      for (const c of 'commitments' in e ? e.commitments : []) {
        if (clearFiles.has(c.meeting) && !m(c.text)) byFirstKeys.add(keyFp(c.text))
      }
      if (r.items === 0) continue
      if ('commitments' in r.e) {
        const kept = new Set(r.e.commitments.map((c) => commitmentKey(c.text)))
        for (const t of before) if (!kept.has(commitmentKey(t))) removedKeys.add(keyFp(t))
      }
      if (kind === 'person') await writePerson(s, other, r.e as PersonEntity)
      else if (kind === 'account') await writeAccount(s, other, r.e as AccountEntity)
      else await writeDeal(s, other, r.e as DealEntity)
      for (const mt of e.meetings) files.add(mt.file)
      changed.add(`${kind}:${other}`)
      counts.entities += 1
      counts.items += r.items
    }
  }

  if (await anyUnseen(s, notRead)) unscrubbed = true // it may still name the person

  // 4. Journal, marks and copies through S1's scrubbers.
  const dead = new Set<string>([
    deadFp('person', id),
    deadFp('person', slug),
    ...tombIds.map((t) => deadFp('person', t))
  ])
  const scope: JournalScope = {
    file: SENTINEL_FILE,
    dead,
    removedKeys,
    survivingKeys: new Set([...byFirstKeys].filter((key) => keptKeys.has(key))),
    matches: (json) => m(json),
    resolveDeal: (key) => resolveEntitySlug(names.map, 'deal', key)
  }
  const journal = await scrubLiveJournal(s, scope)
  let complete = journal.ok && !unscrubbed && names.complete
  counts.journal = journal.tombstoned + journal.redacted
  try {
    const marks = scrubHumanMarks(await readHumanMarks(s), scope)
    if (marks.removed > 0) await writeMarks(s, marks.marks)
    counts.marks = marks.removed
  } catch (error) {
    mainLog.warn(`[brain] human marks could not be scrubbed after an erasure: ${String(error)}`)
    complete = false
  }
  try {
    const decisions = scrubDealDecisions(await readDealDecisionsFile(s), scope)
    if (decisions.removed + decisions.redacted > 0) await writeDealDecisionsFile(s, decisions.decisions)
  } catch (error) {
    mainLog.warn(`[brain] deal decisions could not be scrubbed after an erasure: ${String(error)}`)
    complete = false
  }
  try {
    await forgetPersonFromAgendaMemory(s, forms)
  } catch (error) {
    mainLog.warn(`[brain] agenda memory could not be scrubbed after an erasure: ${String(error)}`)
    complete = false
  }
  const needles = forms.map((f) => f.toLowerCase()).filter((f) => f.length >= 4)
  const copies = await scrubCopies(s, scope, needles, '__no-extraction__.json')
  counts.copies = copies.scrubbed + copies.deleted
  if (copies.copyHeld) complete = false
  // Not a failure: a permanently unreadable copy would block the erasure for ever. It is reported instead.
  if (copies.unverifiable > 0) counts.unverifiable = copies.unverifiable

  // 5. Graph.
  const personNodes = new Set([id, slug, ...tombIds].map((v) => `person:${v}`))
  const graph = pruneGraph(readGraph(s), {
    file: SENTINEL_FILE,
    isDead: (nodeId) => personNodes.has(nodeId),
    meetingsOf: new Map(),
    sectorOf: new Map()
  })
  counts.graph = graph.removedNodes + graph.removedEdges
  if (counts.graph > 0) await writeGraph(s, graph.graph)
  // "… is linked to multiple accounts": such a note would stand in the index, and on the page, until the next reading.
  try {
    const cause = await indexUnavailableAsync(s)
    // One this version can never read would block the erasure for ever: reported, like an unreadable copy.
    if (cause && cause !== 'io') counts.unverifiable = (counts.unverifiable ?? 0) + 1
    else {
      let asked = false // an index that gives no answer drops the change without a word
      await updateIndex(s, (idx) => {
        asked = true
        idx.warnings = idx.warnings.filter((note) => !m(note))
      })
      complete = asked && complete
    }
  } catch (error) {
    mainLog.warn(`[brain] the notes in the index could not be scrubbed after an erasure: ${String(error)}`)
    complete = false
  }

  // 6. Published wiki pages, whatever happened above. A page that cannot be written again now (nothing says which
  // meetings are confidential, or the names cannot be matched) is removed: none may go on naming the person.
  const confidential = s.publishBrainPages ? await readConfidentialMeetings(s).catch(() => null) : null
  if (s.publishBrainPages && !confidential) complete = false
  try {
    const gone = [...new Set([slug, id, ...tombIds])].map((v) => `person:${v}`)
    const write = !!s.publishBrainPages
    complete = (await followRecords(brainDir(s), { write, changed: [...changed, ...unread], gone })) === 0 && complete
    for (const v of new Set([slug, id, ...tombIds])) {
      const done = await removeFromWiki(s, 'person', v)
      if (done) counts.wiki_pages += 1
      complete = done && complete
    }
    for (const key of [...changed, ...unread]) {
      const i = key.indexOf(':')
      const [kind, page] = [key.slice(0, i) as EntityKind, key.slice(i + 1)]
      const written = confidential && (await publishEntity(s, kind, page, confidential))
      const done = written || (await removeFromWiki(s, kind, page))
      if (done && changed.has(key)) counts.wiki_pages += 1
      complete = done && complete
    }
    for (const file of files) {
      const written = confidential && (await publishMeetingCard(s, file, confidential))
      complete = (written || (await removeMeetingCard(s, file))) && complete
    }
  } catch (error) {
    mainLog.warn(`[brain] wiki pages could not be refreshed after an erasure: ${String(error)}`)
    complete = false
  }
  if (!complete) {
    // Keep the entity: it still names the forms, so running the erasure again can finish the job. The index lists
    // people, so it is written again without them (publish.ts) now, or goes.
    const listed =
      !confidential ||
      (await publishIndexes(s, confidential).then(
        () => false,
        () => true
      ))
    if (s.publishBrainPages && listed) await removeGeneratedPage(join(wikiDir(s), 'index.md'))
    auditLog('brain.person_forgotten', { idHash: personIdHash(id), complete: false, ...counts })
    return { ok: true, found: true, complete: false, idHash: personIdHash(id), counts }
  }

  // 7. The entity itself and its merge tombstones, then the indexes (they list entities, so they follow the delete).
  // A failed index refresh is reported as incomplete; running the erasure again finds no entity and refreshes them.
  for (const v of [slug, id, ...tombIds]) {
    await rm(join(brainDir(s), 'entities', 'person', `${v}.json`), { force: true })
  }
  invalidateMatchKeyDir(join(brainDir(s), 'entities', 'person'))
  // A mark left behind only costs time when pages are written.
  await erasureFinished(s, [id, slug]).catch((error) =>
    mainLog.warn(`[brain] an erasure could not be marked as finished: ${String(error)}`)
  )
  if (s.publishBrainPages) {
    try {
      await publishIndexes(s, confidential ?? undefined)
    } catch (error) {
      mainLog.warn(`[brain] wiki indexes could not be refreshed after an erasure: ${String(error)}`)
      auditLog('brain.person_forgotten', { idHash: personIdHash(id), complete: false, ...counts })
      return { ok: true, found: true, complete: false, idHash: personIdHash(id), counts }
    }
  }

  auditLog('brain.person_forgotten', { idHash: personIdHash(id), complete: true, ...counts })
  return { ok: true, found: true, complete: true, idHash: personIdHash(id), counts }
}

import type { Settings } from '@shared/ipc'
import { isSalesReadable } from '@shared/call-type-visibility'
import { withoutCoaching } from '@shared/brain-coaching-gate'
import { readBrainRetentionPolicy } from './retention-stage'
import { readDealDecisionsReadOnly } from './deal-decisions'
import { readAliasMap, resolveEntitySlug } from './corrections'
import type { DealDecision } from '@shared/brain-decision'
import {
  brainDir,
  brainWriteGeneration,
  loadIndexForStatus,
  loadGraph,
  loadPerson,
  loadAccount,
  loadDeal,
  loadEntitySlugs,
  loadMeetingExtraction,
  loadMeetingExtractionSlugs,
  slugify
} from './store'
import { isUsersEntry, ownLedger } from './who-said'
import { compileBrainOntology, confidentialSetFingerprint, projectCompiledBrainGraph } from './ontology-engine'
import { resolveMemoryAccess } from '../memory-partition/memory-access'
import { resolveMeetingsFolder } from '../transcripts'
import { mapWithConcurrency } from '../infra/concurrency'
import { readConfidentialMeetingsMemo } from './confidential-memo'
import { excludeConfidentialFromEntity } from './context-retention'
import { readAgendaMemory, readAgendaPeopleSummary } from './agenda-memory'
import { askAboutSnapshotFiles, forgetSnapshotFileQuestions } from './snapshot-files'

/** D8-6: at most this many entity or extraction files are read at once, whatever the size of the brain. */
const READ_CONCURRENCY = 16
const MAX_SNAPSHOT_CACHE_ENTRIES = 8

type BrainStatusCounts = { people: number; accounts: number; deals: number; nodes: number; edges: number }
let brainStatusCountsCache: { partitionKey: string; revision: number; counts: BrainStatusCounts } | null = null

const dashboardSnapshotCache = new Map<string, Awaited<ReturnType<typeof computeBrainDashboard>>>()
const dashboardInFlight = new Map<string, Promise<Awaited<ReturnType<typeof computeBrainDashboard>>>>()

export function clearDashboardSnapshotCache(): void {
  dashboardSnapshotCache.clear()
  dashboardInFlight.clear()
  forgetSnapshotFileQuestions()
}

function normalizeGraphSlug(raw: string): string {
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** A turn for the windows between the parts of the answer that are built in one go. A write that lands meanwhile
 *  moves the write generation, so the answer is then not kept. */
const pause = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

function canCacheDashboardSnapshot(): boolean {
  try {
    return typeof brainWriteGeneration === 'function' && typeof brainDir === 'function'
  } catch {
    return false
  }
}

function safeBrainPartitionKey(s: Settings): string {
  try {
    return brainDir(s)
  } catch {
    return resolveMeetingsFolder(s)
  }
}

function safeBrainWriteGen(): number {
  try {
    return brainWriteGeneration()
  } catch {
    return 0
  }
}

/** Status is polled frequently by two windows. Keyed by partition-scoped brainDir (G19) + revision. */
/** The user's own ledger, and an entry an earlier version filed for them, are not people met. */
async function countContacts(s: Settings): Promise<number> {
  const slugs = (await loadEntitySlugs(s, 'person')).filter((slug) => slug !== 'you')
  const user = (s.profile?.name ?? '').trim()
  const own = user ? [slugify(user), slugify(user.split(/\s+/)[0])] : []
  let mine = 0
  for (const slug of slugs.filter((id) => own.includes(id))) {
    const person = await loadPerson(s, slug)
    if (person && isUsersEntry(person, s)) mine++
  }
  return slugs.length - mine
}

export async function brainStatusCounts(s: Settings, revision: number): Promise<BrainStatusCounts> {
  const partitionKey = safeBrainPartitionKey(s)
  if (brainStatusCountsCache?.partitionKey === partitionKey && brainStatusCountsCache.revision === revision) {
    return brainStatusCountsCache.counts
  }
  const graph = await loadGraph(s)
  const counts = {
    people: await countContacts(s),
    accounts: (await loadEntitySlugs(s, 'account')).length,
    deals: (await loadEntitySlugs(s, 'deal')).length,
    nodes: graph.nodes.length,
    edges: graph.edges.length
  }
  const afterKey = safeBrainPartitionKey(s)
  if (afterKey === partitionKey) {
    brainStatusCountsCache = { partitionKey, revision, counts }
  }
  return counts
}

/** The human decisions by deal slug. An unreadable sidecar (cloud-only, another device's key) must not take the
 *  whole dashboard down: it reads as none, flagged so the UI can say they are unavailable rather than absent.
 *  Read-only: the dashboard never sets a file aside, only the locked write path does. */
async function readDecisionsForDashboard(
  s: Settings
): Promise<{ decisions: Record<string, DealDecision>; decisionsUnavailable: boolean }> {
  try {
    return { decisions: (await readDealDecisionsReadOnly(s)).decisions, decisionsUnavailable: false }
  } catch {
    return { decisions: {}, decisionsUnavailable: true }
  }
}

/** Decisions keyed by LIVE deal slug: a key recorded under a merged-away slug follows the merge, a key with no
 *  live deal is dropped, and when two keys land on one deal the later decision wins. */
function decisionsForLiveDeals(
  decisions: Record<string, DealDecision>,
  liveSlugs: readonly string[],
  aliasMap: ReturnType<typeof readAliasMap>
): Record<string, DealDecision> {
  const live = new Set(liveSlugs)
  const out: Record<string, DealDecision> = {}
  for (const [key, decision] of Object.entries(decisions)) {
    const slug = resolveEntitySlug(aliasMap, 'deal', key)
    if (!live.has(slug)) continue
    const kept = out[slug]
    if (!kept || decision.at > kept.at) out[slug] = decision
  }
  return out
}

async function computeBrainDashboard(
  s: Settings,
  partitionKey: string,
  writeGen: number,
  coachingAllowed: boolean,
  confidential: Set<string>
) {
  const [index, graph, personSlugs, accountSlugs, dealSlugs, meetingSlugs, decisionsRead] = await Promise.all([
    loadIndexForStatus(s),
    loadGraph(s),
    loadEntitySlugs(s, 'person'),
    loadEntitySlugs(s, 'account'),
    loadEntitySlugs(s, 'deal'),
    loadMeetingExtractionSlugs(s),
    readDecisionsForDashboard(s)
  ])
  const [people, accounts, deals, meetings] = await Promise.all([
    mapWithConcurrency(personSlugs, READ_CONCURRENCY, (slug) => loadPerson(s, slug)),
    mapWithConcurrency(accountSlugs, READ_CONCURRENCY, (slug) => loadAccount(s, slug)),
    mapWithConcurrency(dealSlugs, READ_CONCURRENCY, (slug) => loadDeal(s, slug)),
    mapWithConcurrency(meetingSlugs ?? [], READ_CONCURRENCY, (slug) => loadMeetingExtraction(s, slug)).then(
      // Recruiting calls live in their own context (D4): never in the sales dashboard.
      (all) => all.filter(isSalesReadable)
    )
  ])
  // Source receipts bind private on-device paths/bytes to ingestion. Keep them Main-only even though the
  // dashboard needs the ordinary meeting refs and extraction fields.
  const stripMeetingReceipt = <T extends { sourceRootId?: string }>(meeting: T) => {
    const { sourceRootId: _sourceRootId, ...visible } = meeting
    return visible
  }
  const publicIndex = {
    ...index,
    ingested: Object.fromEntries(
      Object.entries(index.ingested).map(([key, receipt]) => {
        const { sourceDigest: _sourceDigest, sourceRootId: _sourceRootId, ...visible } = receipt
        return [key, visible]
      })
    )
  }
  const stripEntityReceipts = <T extends { meetings: Array<{ sourceRootId?: string }> }>(entity: T) => ({
    ...entity,
    meetings: entity.meetings.map(stripMeetingReceipt)
  })
  const publicMeetings = meetings
    .filter(
      (meeting): meeting is NonNullable<typeof meeting> =>
        !!meeting && !!index.ingested[meeting.source_file]?.ok && !confidential.has(meeting.source_file)
    )
    .map((meeting) => {
      const { sourceDigest: _sourceDigest, sourceRootId: _sourceRootId, ...visible } = meeting
      return coachingAllowed ? visible : withoutCoaching(visible)
    })
  await pause()
  const agendaHistory = readAgendaMemory(s, { confidential })
  const agendaPeople = readAgendaPeopleSummary(s, { confidential })

  const excludedGraphIds = new Set<string>()
  const addExcludedEntity = (kind: 'person' | 'account' | 'deal', entity: { id?: string; name?: string }): void => {
    const idRaw = (entity.id ?? '').trim()
    const idSlug = idRaw ? normalizeGraphSlug(idRaw) : ''
    const nameSlug = entity.name ? normalizeGraphSlug(entity.name) : ''
    if (idRaw) {
      excludedGraphIds.add(idRaw)
      excludedGraphIds.add(`${kind}:${idRaw}`)
    }
    if (idSlug) {
      excludedGraphIds.add(idSlug)
      excludedGraphIds.add(`${kind}:${idSlug}`)
    }
    if (nameSlug) {
      excludedGraphIds.add(nameSlug)
      excludedGraphIds.add(`${kind}:${nameSlug}`)
    }
  }
  for (const file of confidential) {
    excludedGraphIds.add(file)
    excludedGraphIds.add(`meeting:${file}`)
    const fileSlug = normalizeGraphSlug(file)
    if (fileSlug) {
      excludedGraphIds.add(fileSlug)
      excludedGraphIds.add(`meeting:${fileSlug}`)
    }
  }

  const filterVisible = <
    T extends { id?: string; name?: string; meetings: Array<{ file: string; sourceRootId?: string }> }
  >(
    kind: 'person' | 'account' | 'deal',
    items: Array<T | null | undefined>
  ) => {
    const out: Array<ReturnType<typeof stripEntityReceipts<T>>> = []
    for (const item of items) {
      if (!item) continue
      const filtered = excludeConfidentialFromEntity(
        item as T & { meetings: Array<{ file: string; date: string; title: string }> },
        confidential
      )
      if (!filtered) {
        addExcludedEntity(kind, item)
        continue
      }
      out.push(stripEntityReceipts(filtered as T))
    }
    return out
  }

  // An entry for the user, and statements nobody is named for, were stored by earlier versions: kept on disk,
  // never shown. The promises in the user's entry stay in the list.
  const users = new Set<string>()
  const contacts = people.map((p) => {
    if (!p || !isUsersEntry(p, s)) return p
    users.add(p.name)
    addExcludedEntity('person', p)
    return ownLedger(p)
  })
  const visiblePeople = filterVisible('person', contacts).map((p) => ({
    ...p,
    stance_trail: p.stance_trail.filter((t) => t.said)
  }))
  const visibleAccounts = filterVisible('account', accounts).map((a) => ({
    ...a,
    people: a.people.filter((name) => !users.has(name))
  }))
  const visibleDeals = filterVisible('deal', deals)
  await pause()
  const liveDealSlugs =
    excludedGraphIds.size === 0
      ? dealSlugs
      : dealSlugs.filter((slug) => !excludedGraphIds.has(slug) && !excludedGraphIds.has(`deal:${slug}`))
  const visibleDecisions = decisionsForLiveDeals(decisionsRead.decisions, liveDealSlugs, readAliasMap(s))
  await pause()

  const isExcludedGraphNode = (rawId: string): boolean => {
    if (excludedGraphIds.size === 0) return false
    if (excludedGraphIds.has(rawId)) return true
    const colon = rawId.indexOf(':')
    const bare = colon >= 0 ? rawId.slice(colon + 1) : rawId
    return excludedGraphIds.has(bare) || excludedGraphIds.has(normalizeGraphSlug(bare))
  }

  let filteredGraph = graph
  if (excludedGraphIds.size > 0) {
    const keptEdges = graph.edges.filter((e) => !isExcludedGraphNode(e.from) && !isExcludedGraphNode(e.to))
    const hadEdge = new Set<string>()
    for (const e of graph.edges) {
      hadEdge.add(e.from)
      hadEdge.add(e.to)
    }
    const keptEdgeNodes = new Set<string>()
    for (const e of keptEdges) {
      keptEdgeNodes.add(e.from)
      keptEdgeNodes.add(e.to)
    }
    const keptNodes = graph.nodes.filter(
      (n) => !isExcludedGraphNode(n.id) && (n.type !== 'sector' || !hadEdge.has(n.id) || keptEdgeNodes.has(n.id))
    )
    filteredGraph = { nodes: keptNodes, edges: keptEdges }
  }

  const baseDashboard = {
    index: publicIndex,
    graph: filteredGraph,
    people: visiblePeople,
    accounts: visibleAccounts,
    deals: visibleDeals,
    meetings: publicMeetings,
    decisions: visibleDecisions,
    decisionsUnavailable: decisionsRead.decisionsUnavailable,
    ...(agendaHistory.length > 0 ? { agendaHistory } : {}),
    ...(Object.keys(agendaPeople).length > 0 ? { agendaPeople } : {})
  }

  // Upgrade the underlying graph & ontology index via the native Rust Auto-Ontology engine
  // (G19 partition-pinned, D3 confidential-filtered, writeGen-keyed; < 0.1 ms warm, < 3 ms cold).
  // Never fall back to raw unfiltered `graph` when all entities/meetings are confidential.
  let auditedGraph = filteredGraph
  await pause()
  try {
    const currentPartition = safeBrainPartitionKey(s)
    if (currentPartition === partitionKey) {
      const compiled = await compileBrainOntology(partitionKey, baseDashboard, {
        writeGen,
        confidential,
        excludedIds: excludedGraphIds
      })
      if (compiled.ok) {
        if (compiled.nodes.length > 0 || compiled.edges.length > 0) {
          auditedGraph = projectCompiledBrainGraph(compiled)
        } else if (
          visiblePeople.length === 0 &&
          visibleAccounts.length === 0 &&
          visibleDeals.length === 0 &&
          filteredGraph.nodes.length === 0
        ) {
          auditedGraph = { nodes: [], edges: [] }
        }
      }
    }
  } catch {
    // Non-fatal: dashboard always renders with confidential-filtered graph even if ontology compilation fails.
  }

  return {
    ...baseDashboard,
    graph: auditedGraph
  }
}

export async function readBrainDashboard(s: Settings) {
  // Settle any pending boot/sign-in partition activation before pinning partitionKey so an early
  // dashboard read can never straddle `.brain-closed` -> `.brain` mid-flight.
  await resolveMemoryAccess().catch(() => undefined)
  await askAboutSnapshotFiles(s)
  // Pin partitionKey & writeGen BEFORE reading entity files so a mid-read G19 owner switch
  // can never store owner A's compiled ontology under owner B's cache key.
  const partitionKey = safeBrainPartitionKey(s)
  const writeGen = safeBrainWriteGen()
  const coachingAllowed = readBrainRetentionPolicy(s).coaching
  const confidential = await readConfidentialMeetingsMemo(s).catch(() => new Set<string>())
  const confidentialKey = confidentialSetFingerprint(confidential)
  const cacheable = canCacheDashboardSnapshot()
  const cacheKey = `${partitionKey}\0${writeGen}\0${coachingAllowed ? '1' : '0'}\0${confidentialKey}\0${s.profile?.name ?? ''}`

  if (cacheable) {
    const hit = dashboardSnapshotCache.get(cacheKey)
    if (hit) {
      dashboardSnapshotCache.delete(cacheKey)
      dashboardSnapshotCache.set(cacheKey, hit)
      return hit
    }
    const existing = dashboardInFlight.get(cacheKey)
    if (existing) return existing
  }

  const promise = computeBrainDashboard(s, partitionKey, writeGen, coachingAllowed, confidential)
  if (!cacheable) return promise

  dashboardInFlight.set(cacheKey, promise)
  try {
    const result = await promise
    if (safeBrainPartitionKey(s) === partitionKey && safeBrainWriteGen() === writeGen) {
      if (dashboardSnapshotCache.size >= MAX_SNAPSHOT_CACHE_ENTRIES && !dashboardSnapshotCache.has(cacheKey)) {
        const oldest = dashboardSnapshotCache.keys().next().value
        if (oldest !== undefined) dashboardSnapshotCache.delete(oldest)
      }
      dashboardSnapshotCache.set(cacheKey, result)
    }
    return result
  } finally {
    if (dashboardInFlight.get(cacheKey) === promise) {
      dashboardInFlight.delete(cacheKey)
    }
  }
}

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
  loadMeetingExtractionSlugs
} from './store'
import { compileBrainOntology, projectCompiledBrainGraph } from './ontology-engine'
import { resolveMemoryAccess } from '../memory-partition/memory-access'
import { resolveMeetingsFolder } from '../transcripts'
import { mapWithConcurrency } from '../infra/concurrency'
import { readConfidentialMeetings } from './publish'
import { excludeConfidentialFromEntity } from './context-retention'
import { readAgendaMemory, readAgendaPeopleSummary } from './agenda-memory'

/** D8-6: at most this many entity or extraction files are read at once, whatever the size of the brain. */
const READ_CONCURRENCY = 16

type BrainStatusCounts = { people: number; accounts: number; deals: number; nodes: number; edges: number }
let brainStatusCountsCache: { partitionKey: string; revision: number; counts: BrainStatusCounts } | null = null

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
export async function brainStatusCounts(s: Settings, revision: number): Promise<BrainStatusCounts> {
  const partitionKey = safeBrainPartitionKey(s)
  if (brainStatusCountsCache?.partitionKey === partitionKey && brainStatusCountsCache.revision === revision) {
    return brainStatusCountsCache.counts
  }
  const graph = await loadGraph(s)
  const counts = {
    people: (await loadEntitySlugs(s, 'person')).length,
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

export async function readBrainDashboard(s: Settings) {
  // Settle any pending boot/sign-in partition activation before pinning partitionKey so an early
  // dashboard read can never straddle `.brain-closed` -> `.brain` mid-flight.
  await resolveMemoryAccess().catch(() => undefined)
  // Pin partitionKey & writeGen BEFORE reading entity files so a mid-read G19 owner switch
  // can never store owner A's compiled ontology under owner B's cache key.
  const partitionKey = safeBrainPartitionKey(s)
  const writeGen = safeBrainWriteGen()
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
  const coachingAllowed = readBrainRetentionPolicy(s).coaching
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
  const confidential = await readConfidentialMeetings(s).catch(() => new Set<string>())
  const publicMeetings = meetings
    .filter(
      (meeting): meeting is NonNullable<typeof meeting> =>
        !!meeting && !!index.ingested[meeting.source_file]?.ok && !confidential.has(meeting.source_file)
    )
    .map((meeting) => {
      const { sourceDigest: _sourceDigest, sourceRootId: _sourceRootId, ...visible } = meeting
      return coachingAllowed ? visible : withoutCoaching(visible)
    })
  const agendaHistory = readAgendaMemory(s, { confidential })
  const agendaPeople = readAgendaPeopleSummary(s, { confidential })
  const visiblePeople = people
    .filter((person): person is NonNullable<typeof person> => !!person)
    .map((person) => excludeConfidentialFromEntity(person, confidential))
    .filter((person): person is NonNullable<typeof person> => !!person)
    .map(stripEntityReceipts)
  const visibleAccounts = accounts
    .filter((account): account is NonNullable<typeof account> => !!account)
    .map((account) => excludeConfidentialFromEntity(account, confidential))
    .filter((account): account is NonNullable<typeof account> => !!account)
    .map(stripEntityReceipts)
  const visibleDeals = deals
    .filter((deal): deal is NonNullable<typeof deal> => !!deal)
    .map((deal) => excludeConfidentialFromEntity(deal, confidential))
    .filter((deal): deal is NonNullable<typeof deal> => !!deal)
    .map(stripEntityReceipts)
  const visibleDecisions = decisionsForLiveDeals(decisionsRead.decisions, dealSlugs, readAliasMap(s))

  const baseDashboard = {
    index: publicIndex,
    graph,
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
  let auditedGraph = graph
  try {
    const currentPartition = safeBrainPartitionKey(s)
    if (currentPartition === partitionKey) {
      const compiled = await compileBrainOntology(partitionKey, baseDashboard, {
        writeGen,
        confidential
      })
      if (compiled.ok && (compiled.nodes.length > 0 || compiled.edges.length > 0)) {
        auditedGraph = projectCompiledBrainGraph(compiled)
      }
    }
  } catch {
    // Non-fatal: dashboard always renders even if ontology compilation fails.
  }

  return {
    ...baseDashboard,
    graph: auditedGraph
  }
}

import type { Settings } from '@shared/ipc'
import { isSalesReadable } from '@shared/call-type-visibility'
import { withoutCoaching } from '@shared/brain-coaching-gate'
import { readBrainRetentionPolicy } from './retention-stage'
import {
  loadIndexForStatus,
  loadGraph,
  loadPerson,
  loadAccount,
  loadDeal,
  loadEntitySlugs,
  loadEntitySlugsOrNull,
  loadMeetingExtraction,
  loadMeetingExtractionSlugs
} from './store'
import { resolveMeetingsFolder } from '../transcripts'
import { mapWithConcurrency } from '../infra/concurrency'

/** Plain-language reason the dashboard shows when the brain folders cannot be listed right now. */
export const BRAIN_UNREADABLE_COPY =
  "Mantu Intelligence couldn't read your brain just now. Nothing was changed. Try again in a moment."

/** D8-6: at most this many entity or extraction files are read at once, whatever the size of the brain. */
const READ_CONCURRENCY = 16

type BrainStatusCounts = { people: number; accounts: number; deals: number; nodes: number; edges: number }
let brainStatusCountsCache: { folder: string; revision: number; counts: BrainStatusCounts } | null = null

/** Status is polled frequently by two windows. Re-scan graph/entity directories only after a revision change. */
export async function brainStatusCounts(s: Settings, revision: number): Promise<BrainStatusCounts> {
  const folder = resolveMeetingsFolder(s)
  if (brainStatusCountsCache?.folder === folder && brainStatusCountsCache.revision === revision) {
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
  brainStatusCountsCache = { folder, revision, counts }
  return counts
}

export async function readBrainDashboard(s: Settings) {
  const [index, graph, personSlugs, accountSlugs, dealSlugs, meetingSlugs] = await Promise.all([
    loadIndexForStatus(s),
    loadGraph(s),
    loadEntitySlugsOrNull(s, 'person'),
    loadEntitySlugsOrNull(s, 'account'),
    loadEntitySlugsOrNull(s, 'deal'),
    loadMeetingExtractionSlugs(s)
  ])
  // A folder the storage gateway could not list is "cannot read", not "nothing there": fail the read so the screen
  // says it could not read the brain and offers Try again, instead of showing "not enough data yet" (STRESS-D1).
  if (!personSlugs || !accountSlugs || !dealSlugs || !meetingSlugs) throw new Error(BRAIN_UNREADABLE_COPY)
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
  const publicMeetings = meetings
    .filter((meeting): meeting is NonNullable<typeof meeting> => !!meeting && !!index.ingested[meeting.source_file]?.ok)
    .map((meeting) => {
      const { sourceDigest: _sourceDigest, sourceRootId: _sourceRootId, ...visible } = meeting
      return coachingAllowed ? visible : withoutCoaching(visible)
    })
  return {
    index: publicIndex,
    graph,
    people: people.filter((person): person is NonNullable<typeof person> => !!person).map(stripEntityReceipts),
    accounts: accounts.filter((account): account is NonNullable<typeof account> => !!account).map(stripEntityReceipts),
    deals: deals.filter((deal): deal is NonNullable<typeof deal> => !!deal).map(stripEntityReceipts),
    meetings: publicMeetings
  }
}

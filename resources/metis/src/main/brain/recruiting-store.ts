/**
 * The recruiting context's reader (plan D4, D9). It is a read-side aggregation over the stored extractions whose
 * CallType routes to recruiting: there is no second copy of the data to retract, delete or leak. Expired items
 * (`retain_until` in the past) are hidden here; the S4 retention sweep deletes them.
 */
import type { Settings } from '@shared/ipc'
import { aggregateRecruiting, type RecruitingSource } from '@shared/recruiting-aggregate'
import type { RecruitingModel } from '@shared/recruiting-model'
import { mapWithConcurrency } from '../infra/concurrency'
import { loadIndexForStatus, loadMeetingExtraction, loadMeetingExtractionSlugs } from './store'

const READ_CONCURRENCY = 16

export const todayIso = (now = new Date()): string => now.toISOString().slice(0, 10)

export async function readRecruiting(s: Settings, now = new Date()): Promise<RecruitingModel> {
  const [index, slugs] = await Promise.all([loadIndexForStatus(s), loadMeetingExtractionSlugs(s)])
  const all = await mapWithConcurrency(slugs ?? [], READ_CONCURRENCY, (slug) => loadMeetingExtraction(s, slug))
  const sources: RecruitingSource[] = []
  for (const x of all) {
    // Same admission rule as the dashboard: only meetings whose ingest finished are read.
    if (!x || !index.ingested[x.source_file]?.ok) continue
    sources.push({
      source_file: x.source_file,
      date: x.date,
      ...(x.call_type ? { call_type: x.call_type } : {}),
      ...(x.retain_until ? { retain_until: x.retain_until } : {}),
      ...(x.recruiting ? { recruiting: x.recruiting } : {})
    })
  }
  return aggregateRecruiting(sources, todayIso(now))
}

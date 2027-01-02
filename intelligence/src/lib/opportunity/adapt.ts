import type { BrainCallMetrics, BrainOpportunity, CallInsight, Evidence } from './types'
import { dayOf } from '../dates.ts'

/** The meeting fields the opportunity views read (a subset of the host's MeetingExtraction). */
export interface BrainMeetingLike {
  source_file: string
  date: string
  title24: string
  account: { name: string } | null
  call_type?: { category?: string; subtype?: string }
  opportunity?: BrainOpportunity
  call_metrics?: BrainCallMetrics
}

/**
 * Sales and delivery calls only. Recruiting and internal calls never enter these views (D4/D9), and a call whose
 * type is unknown (or predates call types) is left out rather than guessed at.
 */
export function adaptCalls(meetings: readonly BrainMeetingLike[], dealByFile: ReadonlyMap<string, string>): CallInsight[] {
  const out: CallInsight[] = []
  for (const m of meetings) {
    const category = m.call_type?.category
    if (category !== 'sales' && category !== 'delivery') continue
    const o = m.opportunity
    out.push({
      file: m.source_file,
      date: dayOf(m.date),
      title: m.title24 || m.source_file,
      account: m.account?.name ?? null,
      dealBid: dealByFile.get(m.source_file) ?? null,
      category,
      subtype: m.call_type?.subtype,
      status: o?.run?.status ?? 'not_run',
      tier: o?.run?.tier ?? null,
      omitted: o?.run?.omitted ?? [],
      objections: o?.objections ?? [],
      competitors: o?.competitors ?? [],
      signals: o?.signals ?? [],
      decision: o?.decision_process ?? null,
      nextSteps: o?.next_steps ?? [],
      moments: o?.do_differently ?? [],
      delivery: o?.delivery_health ?? [],
      metrics: m.call_metrics ?? null
    })
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.file.localeCompare(b.file))
}

export const evidenceOf = (call: Pick<CallInsight, 'file' | 'date' | 'title'>, quote: string): Evidence => ({
  meeting: call.file,
  date: call.date,
  title: call.title,
  quote
})

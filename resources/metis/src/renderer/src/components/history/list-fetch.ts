import type { MeetingSummary, RecallHit } from '@shared/ipc'
import type { HistoryTrace } from '@shared/history-trace'
import { openCompanyRecall, publishCompanyRecall } from './company-recall-notice'

export type HistoryItem = MeetingSummary | RecallHit

function shownCompanyLine(line: unknown): string {
  if (typeof line !== 'string') return ''
  const text = line.replace(/\s+/g, ' ').trim()
  if (!text || text.length > 240 || /https?:/i.test(text)) return ''
  return text
}

/** One History fetch: the list, or the search for `query`; `total` is how many meetings matched in all. */
export async function fetchHistory(
  query: string,
  trace?: HistoryTrace
): Promise<{ items: HistoryItem[]; total: number }> {
  const ticket = openCompanyRecall()
  if (query) {
    const found = await window.toto.recallSearch(query)
    publishCompanyRecall(ticket, shownCompanyLine(found.companyLine))
    return { items: found.hits, total: found.total }
  }
  const items = await window.toto.recallList(trace)
  publishCompanyRecall(ticket, '')
  return { items, total: items.length }
}

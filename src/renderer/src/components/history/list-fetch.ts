import type { MeetingSummary, RecallHit } from '@shared/ipc'
import { HISTORY_FIRST_PAGE, type HistoryTrace } from '@shared/history-trace'

export type HistoryItem = MeetingSummary | RecallHit

/** The newest meetings, read ahead of the full list. */
export function fetchNewestMeetings(trace?: HistoryTrace): Promise<MeetingSummary[]> {
  return window.toto.recallList(trace, HISTORY_FIRST_PAGE)
}

/** One History fetch: the list, or the search for `query`; `total` is how many meetings matched in all. */
export async function fetchHistory(
  query: string,
  trace?: HistoryTrace
): Promise<{ items: HistoryItem[]; total: number; authRequired?: boolean }> {
  if (query) {
    const found = await window.toto.recallSearch(query)
    return {
      items: found.hits,
      total: found.total,
      ...(found.authRequired ? { authRequired: true as const } : {})
    }
  }
  const items = await window.toto.recallList(trace)
  return { items, total: items.length }
}

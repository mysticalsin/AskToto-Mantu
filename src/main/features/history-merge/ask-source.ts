/**
 * Page a conversation service into saved asks. A page that fails, repeats its cursor, or disagrees
 * about one turn returns nothing for that conversation, so a partial thread is never written.
 */
import { HISTORY_PAGE_MAX, type HistoryResult, type ListResult } from '@shared/conversations'
import { attachmentsForAsk } from './ask-attachments'
import { isAskId, type AskTurn, type SavedAsk } from './ask-document'

const MAX_PAGES = 50

export interface AskHistoryReader {
  list(): Promise<ListResult>
  history(input: { conversationId: string; limit: number; before?: string }): Promise<HistoryResult>
}

export interface LoadedAsks {
  asks: SavedAsk[]
  /** Empty when a listed conversation could not be read, so the caller does not treat the pass as done. */
  fingerprint: string
  skipped: boolean
}

function listFingerprint(rows: readonly { id: string; updatedAt: number; turnCount: number }[]): string {
  return rows
    .map((row) => `${row.id}:${row.updatedAt}:${row.turnCount}`)
    .sort()
    .join('|')
}

async function everyTurn(service: AskHistoryReader, id: string): Promise<AskTurn[] | null> {
  const bySeq = new Map<number, AskTurn>()
  let before: string | undefined
  const seen = new Set<string>()
  for (let page = 0; page < MAX_PAGES; page++) {
    const cursor = before ?? ''
    if (seen.has(cursor)) return null
    seen.add(cursor)
    let result: HistoryResult
    try {
      result = await service.history({
        conversationId: id,
        limit: HISTORY_PAGE_MAX,
        ...(before ? { before } : {})
      })
    } catch {
      return null
    }
    if (!result.ok) return null
    for (const turn of result.turns) {
      if (turn.role !== 'user' && turn.role !== 'assistant') return null
      const next = { seq: turn.seq, role: turn.role, text: turn.text }
      const prev = bySeq.get(turn.seq)
      if (prev && (prev.role !== next.role || prev.text !== next.text)) return null
      if (!prev) bySeq.set(turn.seq, next)
    }
    if (!result.nextBefore) {
      return [...bySeq.values()].sort((a, b) => a.seq - b.seq)
    }
    if (result.nextBefore === before) return null
    before = result.nextBefore
  }
  return null
}

export function asksFromConversationService(
  service: AskHistoryReader
): (hint: { fingerprint: string; pending: boolean }) => Promise<LoadedAsks | null> {
  return async (hint) => {
    let listed: ListResult
    try {
      listed = await service.list()
    } catch {
      return null
    }
    if (!listed.ok) return null
    const rows = listed.conversations.filter((row) => isAskId(row.id))
    const completeList = rows.length === listed.conversations.length
    const fingerprint = completeList ? listFingerprint(rows) : ''
    if (completeList && fingerprint === hint.fingerprint && !hint.pending) {
      return { asks: [], fingerprint, skipped: true }
    }
    // A conversation without a turn is no chat yet (a thread opens before its first answer): it is not copied.
    const chats = rows.filter((row) => row.turnCount > 0)
    const times = chats.map((row) => row.updatedAt)
    const newestAt = times.length ? Math.max(...times) : 0
    const newestUnique = times.filter((time) => time === newestAt).length === 1
    const asks: SavedAsk[] = []
    let complete = true
    for (const row of chats) {
      const turns = await everyTurn(service, row.id)
      if (!turns) {
        complete = false
        continue
      }
      const newest = newestUnique && row.updatedAt === newestAt
      asks.push({
        id: row.id,
        updatedAt: row.updatedAt,
        turns,
        attachments: attachmentsForAsk(row.id, newest)
      })
    }
    return { asks, fingerprint: complete ? fingerprint : '', skipped: false }
  }
}

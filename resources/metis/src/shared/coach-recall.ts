import type { RecallSearchResult } from './recall-search'

/** A History row whose bytes were not read. Its title is a status label, not meeting text. */
export function isUnreadableRecallRow(
  row: { locked?: boolean; notDownloaded?: boolean; unavailable?: boolean } | null | undefined
): boolean {
  return row?.locked === true || row?.notDownloaded === true || row?.unavailable === true
}

const STUB_TITLE = /^(?:Locked|Not downloaded|Unavailable|Could not read this meeting file)\s+[—-]\s+/u

function oneLine(value: string | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim()
}

function clip(text: string): string {
  return text.length > 280 ? `${text.slice(0, 277).trim()}...` : text
}

/** First recall hit, as one short line. An auth refusal, an empty search, or a stub title is no prior. */
export function coachPastFromRecall(
  result: (Pick<RecallSearchResult, 'hits'> & { authRequired?: boolean }) | null | undefined
): string | null {
  if (!result || result.authRequired === true) return null
  const hit = result.hits?.[0]
  if (!hit || isUnreadableRecallRow(hit)) return null
  const snippet = oneLine(hit.snippet)
  const title = oneLine(hit.title)
  const text = snippet || (STUB_TITLE.test(title) ? '' : title)
  if (!text) return null
  return clip(text)
}

/** Signed-out search. Distinct from a library that really has no matches. */
export function withheldRecallSearch(): RecallSearchResult {
  return { hits: [], total: 0, authRequired: true }
}

/**
 * What the coach may commit after a recall.
 * An auth refusal is not settled: the same company has to be searched again once the caller is signed in.
 * A real empty library is settled, so the prior stays clear.
 */
export function settleCoachRecall(result: (RecallSearchResult & { authRequired?: boolean }) | null | undefined): {
  pastMeeting: string | null
  settled: boolean
} {
  if (!result || result.authRequired === true) return { pastMeeting: null, settled: false }
  return { pastMeeting: coachPastFromRecall(result), settled: true }
}

/** Company text alone does not re-run recall. Auth and the partition generation have to be in the key. */
export function coachRecallEffectKey(company: string, authSignedIn: boolean, partitionEpoch: number): string {
  return `${partitionEpoch}\0${authSignedIn ? '1' : '0'}\0${company.trim()}`
}

export interface CoachFeedSnapshot {
  listening: boolean
  mode: string
  company: string
  pastMeeting: string | null
  lines: readonly unknown[]
}

/** The coach window's feed after the owner changes. Nothing from the previous owner remains. */
export function coachFeedAfterPartition(): CoachFeedSnapshot {
  return { listening: false, mode: '', company: '', pastMeeting: null, lines: [] }
}

/** What the dashboard window gets besides the brain itself: meetings not read yet, and names to decide on. */
import type { Settings } from '@shared/ipc'
import type { BrainRead } from '@shared/brain'
import { readConfidentialMeetingsMemo } from './confidential-memo'
import { listSuggestions } from './company-suggestions'
import { dashboardConfidentialSet } from './dashboard-read'
import { hasUsableProvider } from './ingest'
import { unreadMeetings } from './unread-meetings'

export async function withDashboardExtras<T extends Pick<BrainRead, 'index' | 'accounts'>>(s: Settings, brain: T) {
  // The set the brain was built without; asked for here only when that answer has none.
  const confidential = dashboardConfidentialSet(brain) ?? (await readConfidentialMeetingsMemo(s))
  const [unread, company_suggestions] = await Promise.all([
    unreadMeetings(s, brain.index.ingested, confidential),
    // Only companies the dashboard already shows.
    listSuggestions(s, new Set(brain.accounts.map((a) => a.id)))
  ])
  return {
    ...brain,
    ...unread,
    ai_ready: hasUsableProvider(s),
    company_suggestions
  }
}

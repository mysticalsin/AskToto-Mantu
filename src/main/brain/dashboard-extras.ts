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
  return {
    ...brain,
    ...(await unreadMeetings(s, brain.index.ingested, confidential)),
    ai_ready: hasUsableProvider(s),
    // Only companies the dashboard already shows.
    company_suggestions: await listSuggestions(s, new Set(brain.accounts.map((a) => a.id)))
  }
}

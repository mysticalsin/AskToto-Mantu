/**
 * The Home window's view model (G51): pure functions from the main-owned snapshot to what Home lists and says. No DOM,
 * no bridge. Unread state and counts are read from the workspace items main derived (G50); nothing here counts its own.
 */
import type { DeadReason } from '../../../shared/conversations'
import type { HomeAssistant, HomeCues, HomeSnapshotOk } from '../../../shared/home'

export interface HomeRow {
  id: string
  assistantId: string
  /** The assistant's name, or a neutral word when the assistant list could not be read. */
  title: string
  unread: boolean
  unreadTurns: number
  pinned: boolean
  archived: boolean
  ended: boolean
  deadReason: DeadReason | null
  updatedAt: number
  turnCount: number
  selected: boolean
}

export interface HomeAssistantRow {
  assistantId: string
  name: string
  system: boolean
  archived: boolean
  pinned: boolean
  /** Conversations of this assistant main reports unread. */
  unreadConversations: number
}

export interface HomeSections {
  pinned: HomeRow[]
  recent: HomeRow[]
  assistants: HomeAssistantRow[]
  /** Unread conversations among those shown (the window title and the list heading use it). */
  unreadShown: number
}

export interface HomeFilter {
  showArchived: boolean
  /** Only this assistant's conversations, or every assistant's. */
  assistantId: string | null
}

const UNKNOWN_TITLE = 'Conversation'

function nameOf(assistants: readonly HomeAssistant[], id: string): string {
  return assistants.find((a) => a.assistantId === id)?.name ?? UNKNOWN_TITLE
}

/** Pinned first (in pin order is not known, so newest first), then the rest newest first. Archived only on request. */
export function homeSections(snapshot: HomeSnapshotOk, filter: HomeFilter): HomeSections {
  const { workspace, assistants } = snapshot
  const rows: HomeRow[] = workspace.items
    .filter((item) => filter.showArchived || !item.archived)
    .filter((item) => filter.assistantId === null || item.conversation.assistantId === filter.assistantId)
    .map((item) => ({
      id: item.conversation.id,
      assistantId: item.conversation.assistantId,
      title: nameOf(assistants, item.conversation.assistantId),
      unread: item.unread,
      unreadTurns: item.unreadTurns,
      pinned: item.pinned,
      archived: item.archived,
      ended: item.conversation.status === 'dead',
      deadReason: item.conversation.deadReason,
      updatedAt: item.conversation.updatedAt,
      turnCount: item.conversation.turnCount,
      selected: item.conversation.id === workspace.selectedConversationId
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1))
  const pinnedAssistants = new Set(workspace.pinnedAssistantIds)
  const unreadBy = new Map<string, number>()
  for (const item of workspace.items) {
    if (item.unread && !item.archived)
      unreadBy.set(item.conversation.assistantId, (unreadBy.get(item.conversation.assistantId) ?? 0) + 1)
  }
  const assistantRows = assistants
    .filter((a) => filter.showArchived || !a.archived)
    .map((a) => ({
      assistantId: a.assistantId,
      name: a.name,
      system: a.system,
      archived: a.archived,
      pinned: pinnedAssistants.has(a.assistantId),
      unreadConversations: unreadBy.get(a.assistantId) ?? 0
    }))
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        b.unreadConversations - a.unreadConversations ||
        Number(a.system) - Number(b.system) ||
        a.name.localeCompare(b.name)
    )
  return {
    pinned: rows.filter((r) => r.pinned),
    recent: rows.filter((r) => !r.pinned),
    assistants: assistantRows,
    unreadShown: rows.filter((r) => r.unread).length
  }
}

/** Rows in on-screen order, so keyboard movement follows what the person sees. */
export function rowsInOrder(sections: HomeSections): HomeRow[] {
  return [...sections.pinned, ...sections.recent]
}

const DEAD_COPY: Record<DeadReason, string> = {
  superseded: 'Continued in a newer conversation.',
  'assistant-missing': 'Its assistant no longer exists.',
  'assistant-archived': 'Its assistant is archived.',
  'meeting-missing': 'Its meeting is no longer saved.',
  'remote-lost': 'The connection to this conversation ended.'
}

/** Why a conversation ended, in one sentence. */
export function endedSentence(reason: DeadReason | null): string {
  return reason ? DEAD_COPY[reason] : 'This conversation ended.'
}

/** The reading pane when nothing is open. An empty list has nothing to pick. */
export function homeDetailPlaceholder(hasRows: boolean): string {
  if (!hasRows) return 'No conversation to read yet.'
  return 'Pick a conversation to read it here.'
}

const DAY_MS = 24 * 60 * 60 * 1000

/** A short local time: the clock today, "Yesterday", else the date. */
export function formatUpdated(at: number, now: number, locale?: string): string {
  const then = new Date(at)
  const today = new Date(now)
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  if (at >= startOfToday) return then.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
  if (at >= startOfToday - DAY_MS) return 'Yesterday'
  const sameYear = then.getFullYear() === today.getFullYear()
  return then.toLocaleDateString(locale, sameYear ? { month: 'short', day: 'numeric' } : { dateStyle: 'medium' })
}

/** The full VoiceOver sentence for one row: name, state, then time. Colour is never the only signal. */
export function rowLabel(row: HomeRow, now: number, locale?: string): string {
  const parts = [`${row.title}.`]
  if (row.unread) parts.push(row.unreadTurns === 1 ? '1 unread reply.' : `${row.unreadTurns} unread replies.`)
  if (row.pinned) parts.push('Pinned.')
  if (row.archived) parts.push('Archived.')
  if (row.ended) parts.push('Ended.')
  parts.push(`Updated ${formatUpdated(row.updatedAt, now, locale)}.`)
  return parts.join(' ')
}

export interface CueView {
  key: 'role' | 'meeting' | 'quiet'
  /** The short visible text beside the cue's glyph. */
  text: string
  /** The full sentence for VoiceOver and the tooltip. */
  label: string
  /** Drives the glyph, never the only signal. */
  tone: 'neutral' | 'live' | 'quiet'
}

const QUIET_IDLE_TEXT = {
  off: 'Quiet off',
  'calls-and-screen-sharing': 'Quiet in calls',
  always: 'Quiet always'
} as const

/** The three role state cues, honest about what is unknown. */
export function cueViews(cues: HomeCues): CueView[] {
  const role: CueView = cues.role
    ? cues.role.name
      ? { key: 'role', text: cues.role.name, label: `Role: ${cues.role.name}.`, tone: 'neutral' }
      : { key: 'role', text: 'Role unknown', label: 'Role: Métis could not read the name.', tone: 'neutral' }
    : { key: 'role', text: 'No role', label: 'No role is active.', tone: 'neutral' }
  const meeting: CueView =
    cues.meeting === 'recording'
      ? { key: 'meeting', text: 'Recording', label: 'A meeting is recording.', tone: 'live' }
      : { key: 'meeting', text: 'No meeting', label: 'No meeting is recording.', tone: 'neutral' }
  const shareUnknown = cues.quiet.mode === 'calls-and-screen-sharing' && (cues.quiet.share ?? 'unknown') === 'unknown'
  const quiet: CueView = cues.quiet.active
    ? shareUnknown
      ? {
          key: 'quiet',
          text: "Can't see sharing",
          label:
            'Quiet mode is on. This computer cannot tell when a screen is being shared, so it stays on until that can be ruled out.',
          tone: 'quiet'
        }
      : {
          key: 'quiet',
          text: 'Quiet now',
          label: 'Quiet mode is on now. Notifications wait until it ends.',
          tone: 'quiet'
        }
    : {
        key: 'quiet',
        text: QUIET_IDLE_TEXT[cues.quiet.mode],
        label:
          cues.quiet.mode === 'off'
            ? 'Quiet mode is off.'
            : cues.quiet.mode === 'always'
              ? 'Quiet mode is set to always.'
              : 'Quiet mode turns on during calls and screen sharing.',
        tone: 'neutral'
      }
  return [role, meeting, quiet]
}

/** The arrow-key target in a list of `count` rows from `index` (-1 when nothing is focused), or null to ignore. */
export function listKeyTarget(key: string, index: number, count: number): number | null {
  if (count === 0) return null
  switch (key) {
    case 'ArrowDown':
      return index < 0 ? 0 : Math.min(index + 1, count - 1)
    case 'ArrowUp':
      return index < 0 ? count - 1 : Math.max(index - 1, 0)
    case 'Home':
      return 0
    case 'End':
      return count - 1
    default:
      return null
  }
}

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react'
import type { SearchHit } from '../../../shared/conversation-workspace'
import {
  createHomeController,
  HOME_SEARCH_MIN,
  type HomeApi,
  type HomeController,
  type HomeState
} from './home-controller'
import {
  cueViews,
  endedSentence,
  formatUpdated,
  homeSections,
  listKeyTarget,
  rowLabel,
  rowsInOrder,
  type HomeRow,
  type HomeSections
} from './home-model'
import { visualStateClass } from '../lib/visual-state'

/**
 * The Home window (G51): role state cues across the top, the person's assistants and conversations on the left, the
 * open conversation on the right. Everything it shows comes from main; every action goes back to main and Home then
 * reads main again, so the overlay, the notch and Home always agree.
 */

/** How often the role cues are re-read while Home is visible (the meeting cue has no push of its own). */
export const HOME_CUE_REFRESH_MS = 15_000

export interface HomeHandlers {
  open(id: string): void
  retry(): void
  loadEarlier(): void
  markRead(id: string): void
  markUnread(id: string): void
  setPinned(id: string, pinned: boolean): void
  setArchived(id: string, archived: boolean): void
  setShowArchived(on: boolean): void
  setAssistantFilter(id: string | null): void
  search(query: string): void
}

const rowId = (id: string): string => `home-row-${id}`

function CueList({ state }: { state: HomeState }): JSX.Element | null {
  if (!state.snapshot) return null
  const cues = cueViews(state.snapshot.cues)
  return (
    <ul className="home-cues" aria-label="Status">
      {cues.map((cue) => (
        <li key={cue.key} className={`home-cue home-cue--${cue.tone}`} title={cue.label} data-cue={cue.key}>
          <span className={`home-cue__glyph home-cue__glyph--${cue.key}`} aria-hidden="true" />
          <span aria-hidden="true">{cue.text}</span>
          <span className="home-sr">{cue.label}</span>
        </li>
      ))}
    </ul>
  )
}

/** The unread count main derived (G50), beside the title. Hidden at zero. */
function UnreadCount({ state }: { state: HomeState }): JSX.Element | null {
  const unread = state.snapshot?.workspace.counts.unreadConversations ?? 0
  if (unread === 0) return null
  return <p className="home-unread">{unread === 1 ? '1 unread conversation' : `${unread} unread conversations`}</p>
}

function AssistantFilter({
  sections,
  state,
  handlers
}: {
  sections: HomeSections
  state: HomeState
  handlers: HomeHandlers
}): JSX.Element {
  return (
    <div className="home-assistants" role="group" aria-label="Show conversations of">
      <button
        type="button"
        className="home-chip"
        aria-pressed={state.assistantFilter === null}
        onClick={() => handlers.setAssistantFilter(null)}
      >
        All
      </button>
      {sections.assistants.map((a) => (
        <button
          key={a.assistantId}
          type="button"
          className="home-chip"
          aria-pressed={state.assistantFilter === a.assistantId}
          aria-label={
            a.unreadConversations > 0
              ? `${a.name}, ${a.unreadConversations} unread ${a.unreadConversations === 1 ? 'conversation' : 'conversations'}`
              : a.name
          }
          onClick={() => handlers.setAssistantFilter(a.assistantId)}
        >
          <span>{a.name}</span>
          {a.unreadConversations > 0 ? (
            <span className="home-badge" aria-hidden="true">
              {a.unreadConversations}
            </span>
          ) : null}
        </button>
      ))}
    </div>
  )
}

function Row({
  row,
  now,
  focusable,
  onOpen
}: {
  row: HomeRow
  now: number
  focusable: boolean
  onOpen(): void
}): JSX.Element {
  return (
    <li
      id={rowId(row.id)}
      role="option"
      aria-selected={row.selected}
      aria-label={rowLabel(row, now)}
      tabIndex={focusable ? 0 : -1}
      className="home-row"
      data-unread={row.unread || undefined}
      onClick={onOpen}
    >
      <span className="home-row__dot" aria-hidden="true" />
      <span className="home-row__title" aria-hidden="true">
        {row.title}
      </span>
      <span className="home-row__meta" aria-hidden="true">
        {row.pinned ? 'Pinned · ' : ''}
        {row.archived ? 'Archived · ' : ''}
        {row.ended ? 'Ended · ' : ''}
        {formatUpdated(row.updatedAt, now)}
      </span>
    </li>
  )
}

function ConversationList({
  sections,
  now,
  handlers
}: {
  sections: HomeSections
  now: number
  handlers: HomeHandlers
}): JSX.Element {
  const rows = rowsInOrder(sections)
  if (rows.length === 0) {
    return (
      <p className={`home-empty ${visualStateClass.empty}`}>
        No conversations yet. Ask Métis from the bar and they appear here.
      </p>
    )
  }
  const selectedIndex = rows.findIndex((r) => r.selected)
  const focusIndex = selectedIndex >= 0 ? selectedIndex : 0
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>): void => {
    const current = rows.findIndex((r) => rowId(r.id) === (event.target as HTMLElement).id)
    const target = listKeyTarget(event.key, current, rows.length)
    if (target === null) {
      if ((event.key === 'Enter' || event.key === ' ') && current >= 0) {
        event.preventDefault()
        handlers.open(rows[current].id)
      }
      return
    }
    event.preventDefault()
    document.getElementById(rowId(rows[target].id))?.focus()
    handlers.open(rows[target].id)
  }
  const group = (label: string, list: HomeRow[]): JSX.Element | null =>
    list.length === 0 ? null : (
      <li role="presentation" className="home-group">
        <span className="home-group__label" aria-hidden="true">
          {label}
        </span>
        <ul role="group" aria-label={label}>
          {list.map((row) => (
            <Row
              key={row.id}
              row={row}
              now={now}
              focusable={rows[focusIndex]?.id === row.id}
              onOpen={() => handlers.open(row.id)}
            />
          ))}
        </ul>
      </li>
    )
  return (
    <ul className="home-list" role="listbox" aria-label="Conversations" onKeyDown={onKeyDown}>
      {group('Pinned', sections.pinned)}
      {group('Recent', sections.recent)}
    </ul>
  )
}

const HIT_LABEL: Record<SearchHit['label'], string> = { active: '', archived: 'Archived', dead: 'Ended' }

function SearchResults({ state, handlers }: { state: HomeState; handlers: HomeHandlers }): JSX.Element {
  const hits = state.hits ?? []
  const names = new Map(state.snapshot?.workspace.items.map((i) => [i.conversation.id, i.conversation.assistantId]))
  const nameOf = (conversationId: string): string => {
    const assistantId = names.get(conversationId)
    return state.snapshot?.assistants.find((a) => a.assistantId === assistantId)?.name ?? 'Conversation'
  }
  if (hits.length === 0) return <p className={`home-empty ${visualStateClass.empty}`}>No matches.</p>
  return (
    <ul className="home-list" aria-label="Search results">
      {hits.map((hit) => (
        <li key={`${hit.conversationId}-${hit.turnId ?? 'name'}`}>
          <button type="button" className="home-hit" onClick={() => handlers.open(hit.conversationId)}>
            <span className="home-row__title">{nameOf(hit.conversationId)}</span>
            {HIT_LABEL[hit.label] ? <span className="home-row__meta">{HIT_LABEL[hit.label]}</span> : null}
            {hit.snippet ? <span className="home-hit__snippet">{hit.snippet}</span> : null}
          </button>
        </li>
      ))}
    </ul>
  )
}

function Detail({
  state,
  sections,
  now,
  handlers
}: {
  state: HomeState
  sections: HomeSections
  now: number
  handlers: HomeHandlers
}): JSX.Element {
  const selectedId = state.snapshot?.workspace.selectedConversationId ?? null
  const row = rowsInOrder(sections).find((r) => r.id === selectedId)
  const item = state.snapshot?.workspace.items.find((i) => i.conversation.id === selectedId)
  const turnsRef = useRef<HTMLOListElement | null>(null)
  const history = state.history && state.history.conversationId === selectedId ? state.history : null
  const newestId = history?.turns[history.turns.length - 1]?.id ?? null
  // Open at the newest reply, as Mail and Messages do; loading earlier keeps the reader where they are.
  useEffect(() => {
    const el = turnsRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [selectedId, newestId])
  if (!selectedId || !item) {
    return (
      <div className="home-placeholder">
        <p>Pick a conversation to read it here.</p>
      </div>
    )
  }
  const title = row?.title ?? 'Conversation'
  const assistantName = title
  return (
    <article className="home-conversation" aria-labelledby="home-conversation-title">
      <header className="home-conversation__header">
        <div>
          <h2 id="home-conversation-title">{title}</h2>
          <p className="home-row__meta">
            Updated {formatUpdated(item.conversation.updatedAt, now)}
            {item.archived ? ' · Archived' : ''}
          </p>
        </div>
        <div className="home-actions" role="toolbar" aria-label="Conversation actions">
          {item.unread ? (
            <button type="button" className="home-button" onClick={() => handlers.markRead(item.conversation.id)}>
              Mark as Read
            </button>
          ) : (
            <button type="button" className="home-button" onClick={() => handlers.markUnread(item.conversation.id)}>
              Mark as Unread
            </button>
          )}
          <button
            type="button"
            className="home-button"
            aria-pressed={item.pinned}
            onClick={() => handlers.setPinned(item.conversation.id, !item.pinned)}
          >
            {item.pinned ? 'Unpin' : 'Pin'}
          </button>
          <button
            type="button"
            className="home-button"
            onClick={() => handlers.setArchived(item.conversation.id, !item.archived)}
          >
            {item.archived ? 'Restore' : 'Archive'}
          </button>
        </div>
      </header>
      {item.conversation.status === 'dead' ? (
        <p className="home-ended">{endedSentence(item.conversation.deadReason)}</p>
      ) : null}
      {history?.nextBefore ? (
        <button type="button" className="home-button home-earlier" onClick={handlers.loadEarlier}>
          Load Earlier Messages
        </button>
      ) : null}
      {history?.failed ? (
        <p className={`home-empty ${visualStateClass.error}`}>Métis couldn't read this conversation. Try again.</p>
      ) : null}
      <ol className="home-turns" aria-label="Messages" aria-busy={history?.loading || undefined} ref={turnsRef}>
        {(history?.turns ?? []).map((turn) => (
          <li key={turn.id} className={`home-turn home-turn--${turn.role}`}>
            <span className="home-turn__who">{turn.role === 'user' ? 'You' : assistantName}</span>
            <p className="home-turn__text">{turn.text}</p>
          </li>
        ))}
      </ol>
    </article>
  )
}

function StatusPanel({ state, handlers }: { state: HomeState; handlers: HomeHandlers }): JSX.Element {
  if (state.status === 'loading') return <p className={`home-empty ${visualStateClass.loading}`}>Loading…</p>
  if (state.status === 'signed-out') {
    return (
      <p className={`home-empty ${visualStateClass.empty}`}>Sign in to Métis from the bar to see your conversations.</p>
    )
  }
  return (
    <div className={`home-empty ${visualStateClass.error}`}>
      <p>Métis can't read your conversations right now.</p>
      <button type="button" className="home-button" onClick={handlers.retry}>
        Try Again
      </button>
    </div>
  )
}

/** The whole window for one state. Pure: tests render it without a bridge. */
export function HomeView({
  state,
  now,
  handlers
}: {
  state: HomeState
  now: number
  handlers: HomeHandlers
}): JSX.Element {
  const sections = useMemo(
    () =>
      state.snapshot
        ? homeSections(state.snapshot, { showArchived: state.showArchived, assistantId: state.assistantFilter })
        : null,
    [state.snapshot, state.showArchived, state.assistantFilter]
  )
  const searching = state.query.trim().length >= HOME_SEARCH_MIN && state.hits !== null
  return (
    <div className="home">
      <header className="home-header">
        <h1 className="home-title">Home</h1>
        <UnreadCount state={state} />
        <CueList state={state} />
      </header>
      <div role="status" aria-live="polite" className="home-sr">
        {state.notice ?? ''}
      </div>
      {state.status !== 'ready' || !sections ? (
        <main className="home-main home-main--status">
          <StatusPanel state={state} handlers={handlers} />
        </main>
      ) : (
        <div className="home-body">
          <nav className="home-sidebar" aria-label="Assistants and conversations">
            <div role="search" className="home-search">
              <label htmlFor="home-search" className="home-sr">
                Search conversations
              </label>
              <input
                id="home-search"
                type="search"
                placeholder="Search"
                value={state.query}
                onChange={(e) => handlers.search(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && state.query) {
                    e.preventDefault()
                    handlers.search('')
                  }
                }}
              />
            </div>
            <AssistantFilter sections={sections} state={state} handlers={handlers} />
            <label className="home-toggle">
              <input
                type="checkbox"
                checked={state.showArchived}
                onChange={(e) => handlers.setShowArchived(e.target.checked)}
              />
              <span>Show archived</span>
            </label>
            {searching ? (
              <SearchResults state={state} handlers={handlers} />
            ) : (
              <ConversationList sections={sections} now={now} handlers={handlers} />
            )}
          </nav>
          <main className="home-main" aria-label="Conversation">
            <Detail state={state} sections={sections} now={now} handlers={handlers} />
          </main>
        </div>
      )}
    </div>
  )
}

/** Window-level keys: Command-F finds, Command-W closes (Control on Windows). */
export function homeWindowKey(event: { key: string; metaKey: boolean; ctrlKey: boolean }): 'find' | 'close' | null {
  const command = event.metaKey || event.ctrlKey
  if (!command) return null
  const key = event.key.toLowerCase()
  if (key === 'f') return 'find'
  if (key === 'w') return 'close'
  return null
}

function useController(api: HomeApi): HomeController {
  const [controller] = useState(() => createHomeController(api))
  useEffect(() => {
    void controller.refresh()
    return () => controller.dispose()
  }, [controller])
  return controller
}

export function HomeApp({ api }: { api: HomeApi }): JSX.Element {
  const controller = useController(api)
  const state = useSyncExternalStore(controller.subscribe, controller.getState)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const tick = (): void => {
      if (document.visibilityState !== 'visible') return
      setNow(Date.now())
      void controller.refresh()
    }
    const timer = window.setInterval(tick, HOME_CUE_REFRESH_MS)
    const onFocus = (): void => tick()
    const onKey = (event: globalThis.KeyboardEvent): void => {
      const action = homeWindowKey(event)
      if (!action) return
      event.preventDefault()
      if (action === 'find') document.getElementById('home-search')?.focus()
      else window.close()
    }
    window.addEventListener('focus', onFocus)
    window.addEventListener('keydown', onKey)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('keydown', onKey)
    }
  }, [controller])
  const handlers: HomeHandlers = useMemo(
    () => ({
      open: (id) => void controller.open(id),
      retry: () => void controller.refresh(),
      loadEarlier: () => void controller.loadEarlier(),
      markRead: (id) => void controller.markRead(id),
      markUnread: (id) => void controller.markUnread(id),
      setPinned: (id, pinned) => void controller.setPinned(id, pinned),
      setArchived: (id, archived) => void controller.setArchived(id, archived),
      setShowArchived: (on) => controller.setShowArchived(on),
      setAssistantFilter: (id) => controller.setAssistantFilter(id),
      search: (query) => void controller.search(query)
    }),
    [controller]
  )
  return <HomeView state={state} now={now} handlers={handlers} />
}

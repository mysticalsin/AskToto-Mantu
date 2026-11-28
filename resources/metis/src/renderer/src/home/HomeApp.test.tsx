import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { CONV_A, syntheticSnapshot, TURN_1, TURN_2 } from './__fixtures__/home-snapshot'
import type { HomeState } from './home-controller'
import { HomeView, homeWindowKey, type HomeHandlers } from './HomeApp'

const NOW = new Date(2026, 9, 25, 12, 0).getTime()

const handlers = (): HomeHandlers => ({
  open: vi.fn(),
  retry: vi.fn(),
  loadEarlier: vi.fn(),
  markRead: vi.fn(),
  markUnread: vi.fn(),
  setPinned: vi.fn(),
  setArchived: vi.fn(),
  setShowArchived: vi.fn(),
  setAssistantFilter: vi.fn(),
  search: vi.fn()
})

function state(over: Partial<HomeState> = {}): HomeState {
  return {
    status: 'ready',
    snapshot: syntheticSnapshot(),
    showArchived: false,
    assistantFilter: null,
    query: '',
    hits: null,
    history: null,
    notice: null,
    ...over
  }
}

const render = (s: HomeState): string => renderToStaticMarkup(<HomeView state={s} now={NOW} handlers={handlers()} />)

describe('Home window view (G51)', () => {
  it('has landmarks, a labelled search, a listbox of conversations and the three cues in words', () => {
    const html = render(state())
    expect(html).toContain('<h1 class="home-title">Home</h1>')
    expect(html).toContain('aria-label="Status"')
    expect(html).toContain('aria-label="Assistants and conversations"')
    expect(html).toContain('<main class="home-main" aria-label="Conversation"')
    expect(html).toContain('<label for="home-search" class="home-sr">Search conversations</label>')
    expect(html).toContain('role="listbox" aria-label="Conversations"')
    expect(html).toContain('Role: Sales.')
    expect(html).toContain('No meeting is recording.')
    expect(html).toContain('Quiet mode is off.')
    expect(html).toContain('1 unread conversation')
  })

  it('exactly one row is in the tab order (roving focus) and every row says its state', () => {
    const html = render(state())
    expect(html.match(/role="option"/g)).toHaveLength(2)
    expect(html.match(/tabindex="0"/g)).toHaveLength(1)
    expect(html).toMatch(/aria-label="Sales\. 2 unread replies\. Updated [^"]+\."/)
    expect(html).toContain('data-unread="true"')
  })

  it('the open conversation offers only the actions that apply, with verb titles', () => {
    const snap = syntheticSnapshot()
    snap.workspace.selectedConversationId = CONV_A
    const html = render(
      state({
        snapshot: snap,
        history: {
          conversationId: CONV_A,
          turns: [
            { id: TURN_1, seq: 1, role: 'user', text: 'synthetic question', at: 1 },
            { id: TURN_2, seq: 2, role: 'assistant', text: 'synthetic answer', at: 2 }
          ],
          nextBefore: 's1',
          loading: false,
          failed: false
        }
      })
    )
    expect(html).toContain('role="toolbar" aria-label="Conversation actions"')
    expect(html).toContain('>Mark as Read<')
    expect(html).not.toContain('>Mark as Unread<')
    expect(html).toContain('aria-pressed="false"')
    expect(html).toContain('>Pin<')
    expect(html).toContain('>Archive<')
    expect(html).toContain('>Load Earlier Messages<')
    expect(html).toContain('<span class="home-turn__who">You</span>')
    expect(html).toContain('<span class="home-turn__who">Sales</span>')
  })

  it('signed out, unavailable and empty states say what to do', () => {
    expect(render(state({ status: 'signed-out', snapshot: null }))).toContain(
      'Sign in to Métis from the bar to see your conversations.'
    )
    const unavailable = render(state({ status: 'unavailable', snapshot: null }))
    expect(unavailable).toContain('Métis can&#x27;t read your conversations right now.')
    expect(unavailable).toContain('>Try Again<')
    const empty = syntheticSnapshot()
    empty.workspace.items = []
    expect(render(state({ snapshot: empty }))).toContain('No conversations yet.')
  })

  it('an empty list keeps the first sentence and drops the bar instruction', () => {
    const empty = syntheticSnapshot()
    empty.workspace.items = []
    const html = render(state({ snapshot: empty }))
    expect(html).not.toContain('Ask Métis from the bar')
    expect(html).toContain('<p class="home-empty">No conversations yet.</p>')
    expect(html).toContain('No conversation to read yet.')
    expect(html).not.toContain('Pick a conversation to read it here.')
    const unselected = render(state())
    expect(unselected).toContain('Pick a conversation to read it here.')
    expect(unselected).not.toContain('No conversation to read yet.')
    expect(render(state({ status: 'signed-out', snapshot: null }))).toContain(
      'Sign in to Métis from the bar to see your conversations.'
    )
    const unavailable = render(state({ status: 'unavailable', snapshot: null }))
    expect(unavailable).toContain('Métis can&#x27;t read your conversations right now.')
    expect(unavailable).toContain('>Try Again<')
  })

  it('search results replace the list and label archived or ended matches', () => {
    const html = render(
      state({
        query: 'budget',
        hits: [
          { conversationId: CONV_A, label: 'archived', turnId: TURN_1, snippet: 'synthetic budget', matched: 'turn' }
        ]
      })
    )
    expect(html).toContain('aria-label="Search results"')
    expect(html).toContain('>Archived<')
    expect(html).not.toContain('role="listbox"')
  })

  it('a failed action is announced in a polite live region', () => {
    expect(render(state({ notice: "Métis couldn't update that. Try again." }))).toContain(
      'role="status" aria-live="polite" class="home-sr">Métis couldn&#x27;t update that. Try again.<'
    )
  })

  it('Command-F finds and Command-W closes; plain keys do nothing', () => {
    expect(homeWindowKey({ key: 'f', metaKey: true, ctrlKey: false })).toBe('find')
    expect(homeWindowKey({ key: 'W', metaKey: false, ctrlKey: true })).toBe('close')
    expect(homeWindowKey({ key: 'f', metaKey: false, ctrlKey: false })).toBeNull()
  })

  it('motion is transform and opacity only, and off under Reduce Motion', () => {
    const css = readFileSync(join(__dirname, 'home.css'), 'utf8').replace(/\r\n/g, '\n')
    expect(css).toMatch(/@media \(prefers-reduced-motion: no-preference\)/)
    const keyframes = css.slice(css.indexOf('@keyframes home-enter'))
    expect(keyframes).not.toMatch(/filter|width|height|top|left/)
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  })
})

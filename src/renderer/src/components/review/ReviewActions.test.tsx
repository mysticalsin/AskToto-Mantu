import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { McpConnection, TranscriptLine } from '@shared/ipc'
import { NavigationGuardService } from '../../lib/navigation-guard'
import { markCrmPushed } from '../../lib/review-push-memory'
import { readModuleSource } from '../../../../test-helpers/module-source'
import { Review } from '../Review'

// Review reads a session snapshot during render. Give the server renderer the same snapshot the
// client would, so these assertions see the real markup without a browser document.
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useSyncExternalStore<T>(subscribe: (listener: () => void) => () => void, getSnapshot: () => T): T {
      return actual.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
    }
  }
})

const SPEECH: TranscriptLine = { speaker: 'you', text: 'The pilot starts Friday.', t: 1_700_000_000_000 }
const SUMMARY = 'Ship the pilot on Friday.'
const NOTHING = 'Nothing was transcribed, so there is nothing to generate or save.'

const harbor = (over: Partial<McpConnection> = {}): McpConnection => ({
  id: 'bidstack',
  kind: 'bidstack',
  label: 'Harbor Desk',
  endpointUrl: 'https://example.invalid/mcp',
  connected: false,
  tools: [],
  extraHeaders: {},
  ...over
})

function renderReview(props: {
  lines?: TranscriptLine[]
  recap?: { id: string; prompt: string; text: string; streaming: boolean; error: string | null } | null
  onSave?: () => void
  onDiscard?: () => void
  onDone?: () => void
  onGenerateFollowup?: () => void
  followupDraft?: { id: string; prompt: string; text: string; streaming: boolean; error: string | null } | null
  coldCall?: {
    coaching: { id: string; prompt: string; text: string; streaming: boolean; error: string | null } | null
    booking: null
    onBookMeetings: () => void
  }
  coach?: { enabled: boolean; snapshot: null }
  mcpConnections?: McpConnection[]
  meetingMeta?: { title: string; date: string }
  isPastMeeting?: boolean
  recapStatus?: 'incomplete'
  mode?: string
}): string {
  return renderToStaticMarkup(
    <Review
      lines={props.lines ?? []}
      mode={props.mode ?? 'meeting'}
      startedAt={1_700_000_000_000}
      savedPath={null}
      saveError={null}
      recap={props.recap === undefined ? null : props.recap}
      recapStatus={props.recapStatus}
      onOpenFolder={() => undefined}
      navigationGuard={new NavigationGuardService()}
      onSave={props.onSave}
      onDiscard={props.onDiscard}
      onDone={props.onDone}
      onGenerateFollowup={props.onGenerateFollowup}
      followupDraft={props.followupDraft}
      coldCall={props.coldCall}
      coach={props.coach}
      mcpConnections={props.mcpConnections}
      meetingMeta={props.meetingMeta}
      isPastMeeting={props.isPastMeeting}
    />
  )
}

/** The summary heading is an icon followed by the word, so the markup is "Summary" rather than ">Summary<". */
function summaryAt(html: string): number {
  const at = html.indexOf('Summary')
  expect(at).toBeGreaterThan(-1)
  return at
}

function summaryOpenTag(html: string): string {
  const label = summaryAt(html)
  const start = html.lastIndexOf('<section', label)
  const end = html.indexOf('>', start)
  return html.slice(start, end + 1)
}

describe('empty review is one sentence and one action row', () => {
  it('shows one empty sentence, one action row, and no Copy Summary', () => {
    const html = renderReview({
      lines: [],
      recap: null,
      onSave: () => undefined,
      onDiscard: () => undefined,
      onDone: () => undefined
    })
    expect(html.match(/data-review-empty/g)?.length).toBe(1)
    expect(html.match(/data-review-actions/g)?.length).toBe(1)
    const emptyAt = html.indexOf('data-review-empty')
    expect(html.slice(emptyAt, html.indexOf('</p>', emptyAt))).toContain(NOTHING)
    expect(html).not.toContain('No speech was captured')
    expect(html).not.toContain('Copy Summary')
    expect(html).not.toContain('Esc to cancel')
    const heading = summaryAt(html)
    expect(html.lastIndexOf('>Save</span>', heading)).toBe(-1)
    expect(html.indexOf('>Save</span>', heading)).toBeGreaterThan(heading)
    expect(html.indexOf('>New meeting</span>', heading)).toBeGreaterThan(heading)
    expect(html.indexOf('>Disregard</span>', heading)).toBeGreaterThan(heading)
    expect(html.indexOf('>Export</button>', heading)).toBeGreaterThan(heading)
  })

  it('hides Copy Summary when the recap is only whitespace', () => {
    const html = renderReview({
      lines: [SPEECH],
      recap: { id: 'blank', prompt: '', text: ' \n\t ', streaming: false, error: null },
      onSave: () => undefined,
      onDone: () => undefined
    })
    expect(html).not.toContain('Copy Summary')
  })
})

describe('export and email share one menu', () => {
  it('keeps Export JSON, Export PDF and Email inside the export menu', () => {
    const html = renderReview({
      lines: [SPEECH],
      recap: { id: 'recap', prompt: '', text: SUMMARY, streaming: false, error: null },
      onGenerateFollowup: () => undefined,
      onSave: () => undefined,
      onDone: () => undefined
    })
    const start = html.indexOf('data-review-export-menu')
    expect(start).toBeGreaterThan(-1)
    const end = html.indexOf('data-review-export-menu-end', start)
    expect(end).toBeGreaterThan(start)
    const menu = html.slice(start, end)
    expect(menu).toContain('Export JSON')
    expect(menu).toContain('Export PDF')
    expect(menu).toContain('Email recap')
    const rest = html.slice(0, start) + html.slice(end)
    expect(rest).not.toContain('Export JSON')
    expect(rest).not.toContain('Export PDF')
    // 005-FR-001: the one visible Email recap button lives in the row, after Save, not in the menu.
    expect(rest.match(/Email recap/g)).toHaveLength(1)
  })

  it('005-FR-001: puts the visible Email recap button in the action row right after Save', () => {
    const html = renderReview({
      lines: [SPEECH],
      recap: { id: 'recap', prompt: '', text: SUMMARY, streaming: false, error: null },
      onSave: () => undefined,
      onDiscard: () => undefined,
      onDone: () => undefined
    })
    const rowAt = html.indexOf('data-review-actions')
    const saveAt = html.indexOf('>Save</span>', rowAt)
    const emailAt = html.indexOf('>Email recap</span>', rowAt)
    const disregardAt = html.indexOf('>Disregard</span>', rowAt)
    expect(saveAt).toBeGreaterThan(rowAt)
    expect(emailAt).toBeGreaterThan(saveAt)
    expect(emailAt).toBeLessThan(disregardAt)
    const buttonStart = html.lastIndexOf('<button', emailAt)
    expect(html.slice(buttonStart, emailAt)).toContain('title="Open a ready email with this summary in your mail app"')
    // The class list always carries "disabled:opacity-40", so look for the attribute on the open tag.
    expect(html.slice(buttonStart, html.indexOf('>', buttonStart))).not.toMatch(/\sdisabled=""/)
  })

  it('005-FR-006: the Export menu still offers Email recap without an AI follow-up handler', () => {
    const html = renderReview({
      lines: [SPEECH],
      recap: { id: 'recap', prompt: '', text: SUMMARY, streaming: false, error: null },
      onSave: () => undefined
    })
    const start = html.indexOf('data-review-export-menu')
    const menu = html.slice(start, html.indexOf('data-review-export-menu-end', start))
    expect(menu).toContain('Email recap')
  })

  it('005-US1-AS2: disables the Email recap button while the summary streams or when there is none', () => {
    for (const recap of [
      { id: 'r', prompt: '', text: 'Partial', streaming: true, error: null },
      { id: 'r', prompt: '', text: '', streaming: false, error: null }
    ]) {
      const html = renderReview({ lines: [SPEECH], recap, onSave: () => undefined })
      const emailAt = html.indexOf('>Email recap</span>', html.indexOf('data-review-actions'))
      expect(emailAt).toBeGreaterThan(-1)
      const buttonStart = html.lastIndexOf('<button', emailAt)
      expect(html.slice(buttonStart, html.indexOf('>', buttonStart))).toMatch(/\sdisabled=""/)
    }
  })

  it('005-US3-AS1: shows Draft with AI in the Follow-up section before a draft exists, and not after', () => {
    const base = {
      lines: [SPEECH],
      recap: { id: 'recap', prompt: '', text: SUMMARY, streaming: false, error: null },
      onGenerateFollowup: () => undefined
    }
    const before = renderReview(base)
    expect(before.indexOf('>Draft with AI</span>')).toBeGreaterThan(before.indexOf('Follow-up'))
    const after = renderReview({
      ...base,
      followupDraft: { id: 'mail', prompt: '', text: 'Hello team,', streaming: false, error: null }
    })
    expect(after).not.toContain('Draft with AI')
    const none = renderReview({ ...base, onGenerateFollowup: undefined })
    expect(none).not.toContain('Draft with AI')
  })
})

describe('review document column', () => {
  it('reads summary, then coaching, then follow-up', () => {
    const html = renderReview({
      lines: [SPEECH],
      recap: { id: 'recap', prompt: '', text: SUMMARY, streaming: false, error: null },
      mode: 'cold-call',
      onGenerateFollowup: () => undefined,
      coldCall: { coaching: null, booking: null, onBookMeetings: () => undefined },
      coach: { enabled: true, snapshot: null }
    })
    const heading = summaryAt(html)
    const scoreAt = html.indexOf('Call scorecard')
    const coldAt = html.indexOf('Cold call coaching')
    const followAt = html.indexOf('Follow-up')
    expect(scoreAt).toBeGreaterThan(heading)
    expect(coldAt).toBeGreaterThan(scoreAt)
    expect(followAt).toBeGreaterThan(coldAt)
    expect(html.indexOf('data-review-actions')).toBeGreaterThan(heading)
    expect(html.indexOf('data-review-actions')).toBeLessThan(scoreAt)
  })
})

describe('notes focus ring', () => {
  it('puts focus-ring on the follow-up notes field and drops the bare outline removal', () => {
    const html = renderReview({
      lines: [SPEECH],
      recap: { id: 'recap', prompt: '', text: SUMMARY, streaming: false, error: null },
      onGenerateFollowup: () => undefined,
      followupDraft: { id: 'mail', prompt: '', text: 'Hello team,', streaming: false, error: null }
    })
    const at = html.indexOf('aria-label="Follow-up notes"')
    expect(at).toBeGreaterThan(-1)
    const tagStart = html.lastIndexOf('<textarea', at)
    const tag = html.slice(tagStart, html.indexOf('>', at) + 1)
    expect(tag).toContain('focus-ring')
    expect(tag).not.toContain('outline-none')
    const src = readModuleSource(__dirname, '../Review').text
    expect(src).not.toContain('focus:outline-none')
    expect(src).not.toContain('Esc to cancel')
    expect(src).toContain('aria-label="Edit meeting notes"')
    expect(src).toContain('focus-ring')
  })
})

describe('quiet streaming summary', () => {
  it('does not put aria-live on the summary section while tokens are arriving', () => {
    const html = renderReview({
      lines: [SPEECH],
      recap: { id: 'live', prompt: '', text: 'Partial sentence', streaming: true, error: null }
    })
    expect(summaryOpenTag(html)).not.toContain('aria-live')
    expect(html).not.toContain('data-recap-announcement')
  })

  it('announces a summary error from the summary section', () => {
    const error = 'The summary stopped before it finished.'
    const html = renderReview({
      lines: [SPEECH],
      recap: { id: 'bad', prompt: '', text: 'Partial sentence', streaming: false, error }
    })
    expect(summaryOpenTag(html)).not.toContain('aria-live')
    const label = summaryAt(html)
    const section = html.slice(html.lastIndexOf('<section', label), html.indexOf('</section>', label))
    expect(section).toContain('role="alert"')
    expect(section).toContain(error)
  })
})

describe('CRM copy uses the connector label', () => {
  const meta = { title: 'Pilot note', date: '2026-04-02T15:00:00.000Z' }

  it('hides CRM push when disconnected and uses the connector label when connected', () => {
    const src = readModuleSource(__dirname, '../Review').text
    expect(src).not.toContain('Polo Pre-Sales')
    const disconnected = renderReview({
      lines: [SPEECH],
      recap: { id: 'recap', prompt: '', text: SUMMARY, streaming: false, error: null },
      meetingMeta: meta,
      mcpConnections: [harbor({ connected: false })]
    })
    expect(disconnected).not.toContain('Push to CRM')
    expect(disconnected).not.toContain('Connect Harbor Desk in Settings')
    expect(disconnected).not.toContain('Polo Pre-Sales')
    markCrmPushed({ title: meta.title, date: meta.date, summary: SUMMARY })
    const pushed = renderReview({
      lines: [SPEECH],
      recap: { id: 'recap', prompt: '', text: SUMMARY, streaming: false, error: null },
      meetingMeta: meta,
      mcpConnections: [harbor({ connected: true, tools: ['create_note'] })]
    })
    expect(pushed).toContain('Pushed to Harbor Desk.')
    expect(pushed).not.toContain('Polo Pre-Sales')
  })
})

import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MeetingRow } from './RecallView'
import { openOnRow } from './history/hydration'
import { DegradedBanner } from './history/DegradedBanner'
import {
  HISTORY_DEGRADED_MS,
  armSlowNotice,
  degradedBanner,
  listBody,
  nextListPhase,
  type ListPhase
} from './history/list-status'
import type { RowHydration } from './history/hydration'
import type { RecallHit } from '@shared/ipc'
import { readModuleSource } from '../../../test-helpers/module-source'

const noop = (): void => {}

function row(
  meeting: Partial<RecallHit> = {},
  hydration?: RowHydration,
  onOpen: (file: string) => void = noop
): string {
  return renderToStaticMarkup(
    <MeetingRow
      meeting={{
        file: 'cloud.md',
        title: 'Cloud sync',
        date: '',
        mode: 'general',
        durationMin: 0,
        participants: [],
        ...meeting
      }}
      isSelected={false}
      isActive={false}
      isDeleting={false}
      isEditing={false}
      editingValue=""
      isRenaming={false}
      isOpen={false}
      error={null}
      indexStatus={null}
      indexError={null}
      hydration={hydration}
      onSelect={noop}
      onOpen={onOpen}
      onDownload={onOpen}
      onToggleConnections={noop}
      onTrash={noop}
      onExport={noop}
      onStartEdit={noop}
      onEditingChange={noop}
      onCommitEdit={noop}
      onCancelEdit={noop}
    />
  )
}

describe('History rows that are not on this device (MeetingRow)', () => {
  it('shows a cloud-only row as in OneDrive and not downloaded, with an explicit Download action', () => {
    const html = row({ notDownloaded: true, locked: true })
    expect(html).toContain('aria-label="In OneDrive, not downloaded"')
    expect(html).toContain('Not downloaded')
    expect(html).toContain('aria-label="Download and open Cloud sync"')
    // main marks it locked too; it must never read as an undecryptable meeting
    expect(html).not.toContain('Encrypted, can&#x27;t be opened on this device')
  })

  it('reports the download as progress and disables the action while it runs', () => {
    const html = row({ notDownloaded: true }, { state: 'hydrating' })
    expect(html).toContain('role="status"')
    expect(html).toContain('Downloading…')
    expect(html).toMatch(/<button[^>]*aria-label="Download and open Cloud sync"[^>]*disabled=""/)
  })

  it('offers a retry after a failed download', () => {
    const html = row({ notDownloaded: true }, { state: 'failed', error: 'Offline.' })
    expect(html).toContain('Download failed')
    expect(html).toContain('aria-label="Retry downloading Cloud sync"')
  })

  it('shows an unreadable row as Unavailable, with no download action', () => {
    const html = row({ unavailable: true, locked: true })
    expect(html).toContain('aria-label="Unavailable"')
    expect(html).toContain('>Unavailable<')
    expect(html).not.toContain('Download and open')
    expect(html).not.toContain('>Locked<')
  })

  it('keeps a plain local meeting free of any cloud state', () => {
    const html = row({ title: 'Local sync' })
    expect(html).not.toContain('Download')
    expect(html).not.toContain('In OneDrive')
    expect(html).not.toContain('Unavailable')
  })
})

describe('Explicit open of a cloud-only row (openOnRow)', () => {
  it('reports a failed download on that row, never through the window-wide notice', () => {
    const shown: Record<string, string> = { 'cloud.md': 'Previous failure.' }
    const row = {
      clear: (file: string): void => {
        delete shown[file]
      },
      flag: (file: string, message: string): void => {
        shown[file] = message
      }
    }
    const open = vi.fn((_file: string, reportError: (message: string) => void) => {
      // a retry starts from a clean row: the previous failure is gone before the open runs
      expect(shown).toEqual({})
      reportError('OneDrive is offline. Connect, then retry.')
    })

    openOnRow('cloud.md', row, open)

    expect(open).toHaveBeenCalledWith('cloud.md', expect.any(Function))
    expect(shown).toEqual({ 'cloud.md': 'OneDrive is offline. Connect, then retry.' })
  })

  it('leaves the row clean when the open succeeds', () => {
    const flag = vi.fn()
    openOnRow('cloud.md', { clear: noop, flag }, noop)
    expect(flag).not.toHaveBeenCalled()
  })
})

describe('History list request (list-status)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it(`turns an unanswered request into the degraded state after ${HISTORY_DEGRADED_MS} ms, not before`, () => {
    vi.useFakeTimers()
    const onSlow = vi.fn()
    armSlowNotice(onSlow)

    vi.advanceTimersByTime(HISTORY_DEGRADED_MS - 1)
    expect(onSlow).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(onSlow).toHaveBeenCalledTimes(1)
  })

  it('never fires for a request that answered first', () => {
    vi.useFakeTimers()
    const onSlow = vi.fn()
    const cancel = armSlowNotice(onSlow)

    cancel()
    vi.advanceTimersByTime(HISTORY_DEGRADED_MS * 10)
    expect(onSlow).not.toHaveBeenCalled()
  })

  it('spins only while loading: a slow or failed request never spins and never claims there are no meetings', () => {
    let phase: ListPhase = nextListPhase('ready', 'request')
    expect(listBody(phase, 0)).toBe('spinner')
    phase = nextListPhase(phase, 'slow')
    expect(phase).toBe('slow')
    expect(listBody(phase, 0)).toBe('blank')
    expect(listBody(phase, 3)).toBe('rows')
    expect(listBody('failed', 0)).toBe('blank')
    expect(listBody('ready', 0)).toBe('empty')
  })

  it('a late slow notice never overrides an answer or a failure that already arrived', () => {
    expect(nextListPhase('ready', 'slow')).toBe('ready')
    expect(nextListPhase('failed', 'slow')).toBe('failed')
    expect(nextListPhase('slow', 'answered')).toBe('ready')
  })

  it('explains a slow source, a failed load and unreadable rows, and is silent otherwise', () => {
    expect(degradedBanner('slow', [])).toMatchObject({ kind: 'slow', retry: false })
    expect(degradedBanner('failed', [])).toMatchObject({ kind: 'failed', retry: true })
    expect(degradedBanner('ready', [{ unavailable: true }, {}, { unavailable: true }])).toMatchObject({
      kind: 'unavailable',
      message: '2 meetings could not be read right now.',
      retry: true
    })
    expect(degradedBanner('ready', [{ unavailable: true }])?.message).toBe('1 meeting could not be read right now.')
    expect(degradedBanner('ready', [{}, {}])).toBeNull()
    expect(degradedBanner('loading', [{ unavailable: true }])).toBeNull()
  })

  it('writes every banner without an em dash (user-facing copy rule)', () => {
    for (const banner of [
      degradedBanner('slow', []),
      degradedBanner('failed', []),
      degradedBanner('ready', [{ unavailable: true }])
    ]) {
      expect(banner?.message).not.toContain('—')
    }
  })
})

describe('History degraded banner (DegradedBanner)', () => {
  it('announces a slow source as status, without a retry while the request is still out', () => {
    const banner = degradedBanner('slow', [])!
    const html = renderToStaticMarkup(<DegradedBanner banner={banner} onRetry={noop} />)
    expect(html).toContain('role="status"')
    expect(html).toContain(banner.message)
    expect(html).not.toContain('Retry')
  })

  it('announces a failed load as an alert with a labelled retry', () => {
    const html = renderToStaticMarkup(<DegradedBanner banner={degradedBanner('failed', [])!} onRetry={noop} />)
    expect(html).toContain('role="alert"')
    expect(html).toContain('aria-label="Retry loading meetings"')
  })
})

const decode = (value: string): string =>
  value
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')

function spans(html: string): { attrs: string; text: string }[] {
  return [...html.matchAll(/<span\b([^>]*)>([\s\S]*?)<\/span>/g)].map((match) => ({
    attrs: match[1] ?? '',
    text: decode(match[2] ?? '')
  }))
}

function attr(attrs: string, name: string): string | null {
  const match = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attrs)
  if (!match) return null
  return decode(match[1] ?? '')
}

function meetingTitleSpan(html: string): { attrs: string; text: string } {
  const found = spans(html).find(
    (el) => el.attrs.includes('min-w-0') && el.attrs.includes('truncate') && el.attrs.includes('text-[12px]')
  )
  expect(found, 'truncated meeting title').toBeDefined()
  return found as { attrs: string; text: string }
}

function topicChips(html: string): { attrs: string; text: string }[] {
  return spans(html).filter(
    (el) => el.attrs.includes('truncate') && el.attrs.includes('rounded-full') && el.attrs.includes('text-[11px]')
  )
}

function snippetBox(html: string): { attrs: string; text: string } | null {
  const match = /<div\b([^>]*\bline-clamp-2\b[^>]*)>([\s\S]*?)<\/div>/.exec(html)
  if (!match) return null
  return { attrs: match[1] ?? '', text: decode(match[2] ?? '') }
}

describe('History clipped titles keep the full string (UX-12)', () => {
  it('puts the full meeting title on the truncated title', () => {
    const title = `Northwind quarterly plan ${'A'.repeat(400)}`
    const html = row({ title })
    const span = meetingTitleSpan(html)
    expect(span.text).toBe(title)
    expect(attr(span.attrs, 'title')).toBe(title)
    expect(span.attrs).toContain('text-[12px]')
    expect(span.attrs).not.toMatch(/text-\[(?:9|10)px\]/)
    expect(html).toContain('>Northwind quarterly plan ')
  })

  it('keeps quotes, ampersands, brackets, and a line break in the title attribute', () => {
    const title = 'Say "hello" & <wait>\'s\nnext'
    const html = row({ title })
    expect(html).toContain('&quot;')
    expect(html).toContain('&amp;')
    expect(html).toContain('&lt;')
    expect(html).not.toContain('title="Say "')
    expect(attr(meetingTitleSpan(html).attrs, 'title')).toBe(title)
    expect(meetingTitleSpan(html).text).toBe(title)
  })

  it('keeps an empty title and a whitespace title', () => {
    for (const title of ['', '   ', '\t', ' \n ']) {
      const html = row({ title })
      const span = meetingTitleSpan(html)
      expect(span.text).toBe(title)
      expect(attr(span.attrs, 'title')).toBe(title)
    }
  })

  it('keeps Windows and macOS path-like titles whole', () => {
    for (const title of ['C:\\Meetings\\Q4 plan', 'Meetings/Q4 plan', 'Q4\\North']) {
      const html = row({ title })
      expect(attr(meetingTitleSpan(html).attrs, 'title')).toBe(title)
      expect(meetingTitleSpan(html).text).toBe(title)
    }
  })

  it('names each shown topic chip and does not render the fourth', () => {
    const topics = ['Alpha & Beta', 'Same', 'Same', 'Hidden fourth chip']
    const html = row({ title: 'Northwind', topics })
    const chips = topicChips(html)
    expect(chips.map((chip) => chip.text)).toEqual(['Alpha & Beta', 'Same', 'Same'])
    expect(chips.map((chip) => attr(chip.attrs, 'title'))).toEqual(['Alpha & Beta', 'Same', 'Same'])
    expect(html).not.toContain('Hidden fourth chip')
    for (const chip of chips) {
      expect(chip.attrs).toContain('text-[11px]')
      expect(chip.attrs).not.toMatch(/text-\[(?:9|10)px\]/)
    }
    expect(attr(meetingTitleSpan(html).attrs, 'title')).toBe('Northwind')
  })

  it('names an empty chip and a long chip without slicing', () => {
    const long = `Topic ${'word '.repeat(80)}end`
    const html = row({ title: 'Northwind', topics: ['', '   ', long] })
    const chips = topicChips(html)
    expect(chips.map((chip) => attr(chip.attrs, 'title'))).toEqual(['', '   ', long])
    expect(chips.map((chip) => chip.text)).toEqual(['', '   ', long])
  })

  it('puts the full search snippet on the clamped line and skips an empty snippet', () => {
    const snippet = `Budget line ${'item '.repeat(60)}end`
    const html = row({ title: 'Northwind', snippet, score: 1 })
    const box = snippetBox(html)
    expect(box).not.toBeNull()
    expect(attr(box?.attrs ?? '', 'title')).toBe(snippet)
    expect(box?.text).toBe(`…${snippet}…`)
    expect(box?.attrs).toContain('text-[11px]')
    expect(box?.attrs).toContain('line-clamp-2')

    const tricky = 'Say "hello" & <wait>'
    const marked = snippetBox(row({ title: 'Northwind', snippet: tricky, score: 2 }))
    expect(attr(marked?.attrs ?? '', 'title')).toBe(tricky)
    expect(marked?.text).toBe(`…${tricky}…`)

    for (const blank of ['   ', ' \n ']) {
      const kept = snippetBox(row({ title: 'Northwind', snippet: blank, score: 3 }))
      expect(attr(kept?.attrs ?? '', 'title')).toBe(blank)
      expect(kept?.text).toBe(`…${blank}…`)
    }

    const omitted = row({ title: 'Northwind', snippet: '', score: 4 })
    expect(snippetBox(omitted)).toBeNull()
    expect(attr(meetingTitleSpan(omitted).attrs, 'title')).toBe('Northwind')
  })

  it('keeps the recovered and confidential tooltips and still names the meeting', () => {
    const html = row({ title: 'Northwind plan', recovered: true, confidential: true })
    expect(attr(meetingTitleSpan(html).attrs, 'title')).toBe('Northwind plan')
    expect(html).toContain('title="Recovered after interruption"')
    expect(html).toContain('title="Confidential: excluded from published intelligence"')
  })
})

describe('a saved chat deleted in History (onTrash)', () => {
  it('leaves the follow-up memory unless the person cancelled, also when the delete failed half way', () => {
    expect(readModuleSource(__dirname, './RecallView').text).toContain("if (r.error !== 'cancelled') chatDeleted(file)")
  })
})

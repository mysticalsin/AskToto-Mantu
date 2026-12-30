import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { formatImportSummary, ImportHistoryCard, type ImportHistoryCardProps } from './ImportHistoryCard'

const render = (props: ImportHistoryCardProps = {}): string =>
  renderToStaticMarkup(createElement(ImportHistoryCard, props))

const plainText = (markup: string): string =>
  markup
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

describe('ImportHistoryCard', () => {
  it('renders the friendly title and all three import action buttons without competitor branding', () => {
    const html = render()
    const text = plainText(html)

    expect(text).toContain('Import existing history')
    expect(text).toContain('Zoom local recordings')
    expect(text).toContain('Transcript/audio folder')
    expect(text).toContain('External dictation archive')
    expect(text).toContain('flow.sqlite')

    // Zero third-party competitor branding or em dashes
    expect(text.toLowerCase()).not.toMatch(/resonant|wispr|superwhisper|handy/)
    expect(text).not.toContain('\u2014')
  })

  it('shows inline progress and disables buttons while an import is running', () => {
    const html = render({ initialBusy: 'zoom' })
    const text = plainText(html)

    expect(html).toContain('role="status"')
    expect(text).toContain('Importing Zoom local recordings...')
    expect(html).toContain('disabled=""')
  })

  it('renders deduped summary when an import succeeds', () => {
    const html = render({
      initialOutcome: {
        source: 'folder',
        result: { ok: true, imported: 4, skipped: 2, scanned: 6 }
      }
    })
    const text = plainText(html)

    expect(html).toContain('role="status"')
    expect(text).toContain('Imported 4 new items, skipped 2 already imported.')
  })

  it('renders an alert when an import fails', () => {
    const html = render({
      initialOutcome: {
        source: 'dictation-archive',
        result: { ok: false, imported: 0, skipped: 0, scanned: 0, error: 'Archive could not be read.' }
      }
    })
    const text = plainText(html)

    expect(html).toContain('role="alert"')
    expect(text).toContain('Archive could not be read.')
  })
})

describe('formatImportSummary', () => {
  it('handles singular, plural, and empty results clearly', () => {
    expect(formatImportSummary({ ok: true, imported: 1, skipped: 0, scanned: 1 })).toBe(
      'Imported 1 new item, skipped 0 already imported.'
    )
    expect(formatImportSummary({ ok: true, imported: 3, skipped: 5, scanned: 8 })).toBe(
      'Imported 3 new items, skipped 5 already imported.'
    )
    expect(formatImportSummary({ ok: true, imported: 0, skipped: 0, scanned: 0 })).toBe(
      'No importable items found in that location.'
    )
  })

  it('says in plain words how many items were empty and how many items were not saved', () => {
    expect(formatImportSummary({ ok: true, imported: 0, skipped: 0, scanned: 1, empty: 1 })).toBe(
      'Imported 0 new items, skipped 0 already imported. 1 item was empty.'
    )
    expect(formatImportSummary({ ok: true, imported: 1, skipped: 0, scanned: 5, empty: 2, failed: 2 })).toBe(
      'Imported 1 new item, skipped 0 already imported. 2 items were empty. 2 items could not be saved.'
    )
  })

  it('says which recordings had no transcript and where their audio is turned into text', () => {
    expect(formatImportSummary({ ok: true, imported: 0, skipped: 0, scanned: 1, untranscribed: 1 })).toBe(
      'Imported 0 new items, skipped 0 already imported. 1 recording had no transcript and was not imported. To turn its audio into text, use Import meetings in History.'
    )
    expect(formatImportSummary({ ok: true, imported: 2, skipped: 0, scanned: 4, untranscribed: 2 })).toContain(
      '2 recordings had no transcript and were not imported. To turn their audio into text, use Import meetings in History.'
    )
  })

  it('does not send the person to a button that a summary-only policy has turned off', () => {
    const said = formatImportSummary({
      ok: true,
      imported: 0,
      skipped: 0,
      scanned: 1,
      untranscribed: 1,
      audioImportBlocked: true
    })
    expect(said).toContain('not imported. Your organization’s summary-only policy prevents recording import.')
    expect(said).not.toContain('use Import meetings')
  })

  it('says how many items could not be read, and how many auto-delete would have removed again', () => {
    const errors = ['Could not read /a.txt: offline', 'Could not read /b.txt: offline']
    expect(formatImportSummary({ ok: true, imported: 3, skipped: 0, scanned: 5, errors })).toBe(
      'Imported 3 new items, skipped 0 already imported. 2 items could not be read.'
    )
    expect(formatImportSummary({ ok: true, imported: 0, skipped: 0, scanned: 1, expired: 1 })).toBe(
      'Imported 0 new items, skipped 0 already imported. 1 item was left out: older than your auto-delete limit.'
    )
  })
})

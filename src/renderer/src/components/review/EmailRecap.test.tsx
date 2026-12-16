import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { EmailRecapButton, EmailRecapStatus, mailOutcomeStatus, MAIL_COPY, recapEmailMeta } from './EmailRecap'

describe('mailOutcomeStatus', () => {
  it('005-US2-AS3: says "Opened in your mail app." on a clean open', () => {
    expect(mailOutcomeStatus({ opened: true, truncated: false, copied: false })).toEqual({
      kind: 'opened',
      text: 'Opened in your mail app.'
    })
  })

  it('005-US2-AS1: says the full recap is on the clipboard when the body was cut', () => {
    expect(mailOutcomeStatus({ opened: true, truncated: true, copied: true })).toEqual({
      kind: 'cut',
      text: 'Opened in your mail app. The full recap is on your clipboard: paste it into the email.'
    })
  })

  it('005-US2-AS2: says the recap is copied when no mail app opened, cut or not', () => {
    const failed = {
      kind: 'failed',
      text: "Couldn't open your mail app. The recap is copied: paste it into a new email."
    }
    expect(mailOutcomeStatus({ opened: false, truncated: false, copied: true })).toEqual(failed)
    expect(mailOutcomeStatus({ opened: false, truncated: true, copied: true })).toEqual(failed)
  })

  it('005-US2-AS2: never claims a clipboard copy the clipboard refused', () => {
    expect(mailOutcomeStatus({ opened: false, truncated: false, copied: false })).toEqual({
      kind: 'failed',
      text: MAIL_COPY.noAnswer
    })
    const cut = mailOutcomeStatus({ opened: true, truncated: true, copied: false })
    expect(cut).toEqual({ kind: 'cut', text: MAIL_COPY.cutNotCopied })
    expect(cut.text).not.toContain('clipboard')
  })

  it('005-SC-003: never uses an em dash in any copy', () => {
    for (const text of Object.values(MAIL_COPY)) expect(text).not.toContain(String.fromCharCode(0x2014))
  })
})

describe('recapEmailMeta', () => {
  it('005-US1-AS1: prefers the saved meeting title and date', () => {
    expect(recapEmailMeta({ title: 'Weekly', date: '2026-12-16' }, 1_700_000_000_000)).toEqual({
      title: 'Weekly',
      date: '2026-12-16'
    })
  })

  it('005-US1-AS1: falls back to the start time for a meeting that is not saved yet', () => {
    const meta = recapEmailMeta(undefined, 1_700_000_000_000)
    expect(meta.title).toBeUndefined()
    expect(meta.date).toBe(new Date(1_700_000_000_000).toLocaleDateString())
  })

  it('005-US1-AS1: gives no date when there is nothing to date it with', () => {
    expect(recapEmailMeta(undefined, undefined)).toEqual({ title: undefined, date: undefined })
    expect(recapEmailMeta({ title: 'Weekly', date: '' }, undefined).date).toBeUndefined()
  })
})

describe('EmailRecapButton', () => {
  it('005-FR-001: is a real button labelled Email recap with the mail title', () => {
    const html = renderToStaticMarkup(<EmailRecapButton enabled onClick={() => undefined} />)
    expect(html).toContain('<button')
    expect(html).toContain('type="button"')
    expect(html).toContain('Email recap')
    expect(html).toContain('title="Open a ready email with this summary in your mail app"')
    // The class list always carries "disabled:opacity-40", so look for the attribute itself.
    expect(html).not.toMatch(/\sdisabled=""/)
    expect(html).toContain('<svg')
  })

  it('005-US1-AS2: is disabled when not enabled', () => {
    const html = renderToStaticMarkup(<EmailRecapButton enabled={false} onClick={() => undefined} />)
    expect(html).toMatch(/<button[^>]*\sdisabled=""/)
  })
})

describe('EmailRecapStatus', () => {
  it('005-FR-005: renders an empty polite live region before any click', () => {
    const html = renderToStaticMarkup(<EmailRecapStatus status={null} />)
    expect(html).toContain('aria-live="polite"')
    expect(html).not.toContain('Opened')
  })

  it('005-FR-005: shows the outcome text, in the danger colour only for a failure', () => {
    const ok = renderToStaticMarkup(<EmailRecapStatus status={{ kind: 'opened', text: 'Opened in your mail app.' }} />)
    expect(ok).toContain('Opened in your mail app.')
    expect(ok).toContain('--color-ink-2')
    expect(ok).not.toContain('--color-danger')
    const cut = renderToStaticMarkup(<EmailRecapStatus status={{ kind: 'cut', text: 'cut text' }} />)
    expect(cut).toContain('--color-ink-2')
    const failed = renderToStaticMarkup(<EmailRecapStatus status={{ kind: 'failed', text: 'failed text' }} />)
    expect(failed).toContain('--color-danger')
    expect(failed).toContain('failed text')
  })
})

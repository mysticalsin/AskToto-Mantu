import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * METIS-SIMPLE-02. Reads AgendaView.tsx from disk.
 * Does not import the view and does not call the calendar.
 */
const agendaSource = readFileSync(join(__dirname, 'AgendaView.tsx'), 'utf8')

/** Main's consent sentence, shortened. The promise is unchanged: Métis never changes the calendar. */
const READ_ONLY_DISCLOSURE = 'Read-only. Métis never changes your calendar.'

/** Main's not-configured sentence, without the Azure AD parenthetical or the ask-IT sentence. */
const NOT_CONFIGURED = 'This needs your org\u2019s Microsoft sign-in configured first.'

describe('AgendaView today agenda copy (METIS-SIMPLE-02)', () => {
  it('does not name Azure AD', () => {
    expect(agendaSource).not.toContain('Azure AD')
  })

  it('keeps the shorter read-only disclosure', () => {
    expect(agendaSource).toContain(READ_ONLY_DISCLOSURE)
    expect(agendaSource).not.toContain('Read-only:')
    expect(agendaSource).not.toContain('Connect your Outlook calendar to see')
  })

  it('keeps the connect button, the empty day, and the Mantu sign-in sentence', () => {
    expect(agendaSource).toContain('Connect Outlook calendar')
    expect(agendaSource).toContain('No meetings today.')
    expect(agendaSource).toContain('Sign in with your Mantu account first.')
    expect(agendaSource.split('Sign in with your Mantu account first.').length - 1).toBe(1)
  })

  it('does not tell the reader to ask IT', () => {
    // Boundary: the shortened not-configured sentence does not send the reader to IT.
    expect(agendaSource).not.toContain('Ask your IT')
  })

  it('shows the not-configured sentence instead of returning silently', () => {
    const connectAt = agendaSource.indexOf('const connect = useCallback')
    const headerAt = agendaSource.indexOf('const header')
    expect(connectAt).toBeGreaterThanOrEqual(0)
    expect(headerAt).toBeGreaterThan(connectAt)
    const connect = agendaSource.slice(connectAt, headerAt)
    expect(connect).toMatch(/if \(r\.configured === false\) \{\s*setNotConfigured\(true\)/)
    expect(connect).not.toMatch(/if \(r\.configured === false\) return/)
    expect(agendaSource).toMatch(/setLoading\(true\)\s*setNotConfigured\(false\)/)
    expect(agendaSource).toContain('else if (notConfigured)')
    expect(agendaSource).toContain(NOT_CONFIGURED)
  })

  it('keeps Try again and the Sign in button', () => {
    // Boundary: the retry control and the Sign in button stay when the paragraphs go.
    expect(agendaSource).toContain('Try again')
    expect(agendaSource).toMatch(/\}\s*Sign in\s*<\/button>/)
  })
})

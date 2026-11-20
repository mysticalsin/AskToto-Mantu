import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * METIS-SIMPLE-02. Reads AgendaView.tsx from disk only.
 * Does not import the view and does not call the calendar.
 */
const agendaSource = readFileSync(join(__dirname, 'AgendaView.tsx'), 'utf8')

describe('AgendaView today agenda copy (METIS-SIMPLE-02)', () => {
  it('does not name Azure AD', () => {
    expect(agendaSource).not.toContain('Azure AD')
  })

  it('does not say the calendar is never changed', () => {
    expect(agendaSource).not.toContain('never changes your calendar')
  })

  it('keeps the connect button, the empty day, and the Mantu sign-in sentence', () => {
    expect(agendaSource).toContain('Connect Outlook calendar')
    expect(agendaSource).toContain('No meetings today.')
    expect(agendaSource).toContain('Sign in with your Mantu account first.')
    expect(agendaSource.split('Sign in with your Mantu account first.').length - 1).toBe(1)
  })

  it('does not tell the reader to ask IT', () => {
    // Boundary: the not-configured paragraph also tells the reader to ask IT.
    // Removing only the Azure AD name would leave that sentence.
    expect(agendaSource).not.toContain('Ask your IT')
  })

  it('does not keep the read-only lead-in of the consent paragraph', () => {
    // Boundary: the consent paragraph opens with this lead-in.
    // A leftover fragment is still that paragraph.
    expect(agendaSource).not.toContain('Read-only:')
  })

  it('keeps Try again and the Sign in button', () => {
    // Boundary: the retry control and the Sign in button stay when the paragraphs go.
    expect(agendaSource).toContain('Try again')
    expect(agendaSource).toMatch(/\}\s*Sign in\s*<\/button>/)
  })
})

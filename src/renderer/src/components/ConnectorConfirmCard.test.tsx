import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { ConnectorConfirmCard as Card } from '@shared/connector-confirm'
import { ConnectorConfirmCard, REVIEW_ALL_NOTE, effectClassNote } from './ConnectorConfirmCard'
import { parseCard } from '../confirm-window/ConfirmWindowApp'

const card: Card = {
  proposalId: 'a'.repeat(32),
  nonce: 'b'.repeat(64),
  argsHash: 'c'.repeat(64),
  summary: 'Create a mail draft (never sent)',
  connectorLabel: 'Outlook',
  accountLabel: 'Work',
  maskedHint: 'w***@example.test',
  effectClass: 'reversible_write',
  subjectPreview: 'Quarterly numbers',
  recipients: [{ address: 'ana@example.test', source: 'calendar-attendee' }],
  expiresAt: 10
}
const html = renderToStaticMarkup(<ConnectorConfirmCard card={card} onConfirm={vi.fn()} onCancel={vi.fn()} />)

describe('ConnectorConfirmCard (G64)', () => {
  it('is a labelled modal dialog that names the connector, account and effect class', () => {
    expect(html).toContain('role="dialog"')
    expect(html).toContain('aria-modal="true"')
    expect(html).toContain('data-effect-class="reversible_write"')
    expect(html).toContain('Outlook, Work')
    expect(html).toContain('This can be undone.')
  })

  it('names an account labelled by its masked hint once', () => {
    const masked = { ...card, accountLabel: 'w***@example.test', maskedHint: 'w***@example.test' }
    const out = renderToStaticMarkup(<ConnectorConfirmCard card={masked} onConfirm={vi.fn()} onCancel={vi.fn()} />)
    expect(out.split('w***@example.test')).toHaveLength(2)
    expect(html).toContain('(w***@example.test)')
  })

  it('shows the verified recipients and the subject preview, never an opaque id', () => {
    expect(html).toContain('ana@example.test')
    expect(html).toContain('Quarterly numbers')
    expect(html).not.toContain('acct_')
  })

  it('confirm is disabled during the 300 ms guard and cancel is always enabled', () => {
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Confirm<\/button>/)
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Cancel<\/button>/)
  })

  it('says plainly when an effect cannot be undone or sends a message', () => {
    expect(effectClassNote('irreversible_write')).toBe('This cannot be undone.')
    expect(effectClassNote('send')).toMatch(/sends a message/)
  })

  it('G63: shows the main-supplied detail lines (host, tools, argument value previews) as plain text', () => {
    const withDetails: Card = {
      ...card,
      purpose: 'enable',
      details: [
        { label: 'Endpoint host', value: 'mcp.example.com' },
        { label: 'Tool: create_note', value: '<img src=x onerror=alert(1)>' }
      ]
    }
    const out = renderToStaticMarkup(<ConnectorConfirmCard card={withDetails} onConfirm={vi.fn()} onCancel={vi.fn()} />)
    expect(out).toContain('mcp.example.com')
    expect(out).toContain('Tool: create_note')
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(out).not.toContain('<img')
    expect(out).toContain('Enabling lets')
    expect(out).not.toContain('This can be undone.')
  })

  it('G97 (S-05): a card with detail lines keeps Confirm disabled until they are shown in full', () => {
    const withDetails: Card = {
      ...card,
      effectClass: 'send',
      details: [{ label: 'body (900 characters)', value: 'x' }]
    }
    const out = renderToStaticMarkup(<ConnectorConfirmCard card={withDetails} onConfirm={vi.fn()} onCancel={vi.fn()} />)
    expect(out).toContain(REVIEW_ALL_NOTE)
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>Confirm<\/button>/)
    expect(html).not.toContain(REVIEW_ALL_NOTE)
  })

  it('G97 (S-04): is a window page, not an overlay layer drawn over the bar', () => {
    expect(html).not.toContain('absolute inset-0')
  })
})

describe('confirm window page (G97, S-04)', () => {
  it('drops a malformed push instead of repairing it', () => {
    expect(parseCard(card)).toEqual(card)
    expect(parseCard({ proposalId: null })).toBeNull()
    expect(parseCard({ ...card, nonce: 'short' })).toBeNull()
    expect(parseCard({ ...card, injected: '<script>' })).toBeNull()
    expect(parseCard('nonsense')).toBeNull()
  })
})

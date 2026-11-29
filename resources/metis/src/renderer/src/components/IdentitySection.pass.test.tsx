import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { emptyLicenseStatus, type IdentitySnapshot } from '@shared/ipc'
import { IdentityCard } from './IdentityCard'
import { IdentitySection } from './IdentitySection'

const UNASSIGNED = 'Your number appears when your licence is active.'

const SNAP: IdentitySnapshot = {
  installId: '11111111-1111-4111-8111-111111111111',
  installedAt: '2026-03-19T08:11:00.000Z',
  installedAtLabel: 'Installed 19 Mar 2026',
  memberNumber: null,
  memberNumberLabel: 'pending',
  deviceName: 'MacBook Pro',
  serialKind: 'hardware',
  serialDisplay: 'C02X · 1841 · KQ8L',
  license: emptyLicenseStatus()
}

describe('unassigned member pass', () => {
  it('uses body size for the number line and a flip button on the card', () => {
    const html = renderToStaticMarkup(<IdentitySection />)
    expect(html).toContain(UNASSIGNED)
    expect(html).toContain('metis-pass-num--body')
    expect(html).toMatch(/metis-pass-num--body">\s*Your number appears when your licence is active\./)
    expect(html).not.toMatch(/metis-pass-num--body">\s*pending</)
    expect(html).not.toContain('Drag to turn it over')
    expect(html).not.toContain('Tap the pass to turn it over')
    expect(html).toMatch(/<button[^>]*class="[^"]*metis-pass-flip[^"]*"[^>]*>\s*Show the licence\s*<\/button>/)
    const flipTag = html.match(/<button\b[^>]*metis-pass-flip[^>]*>/)
    expect(flipTag?.[0] ?? '').not.toMatch(/aria-label/)
    expect(html.match(/aria-pressed="false"/g)).toHaveLength(2)
    expect(html).toContain(
      'aria-label="Métis member pass. Member Your number appears when your licence is active.'
    )
    expect(html).not.toContain('Member pending')
    const stage = html.slice(html.indexOf('metis-pass-stage'))
    const buttonAt = stage.indexOf('metis-pass-flip')
    const cardAt = stage.indexOf('role="button"')
    expect(buttonAt).toBeGreaterThan(cardAt)
  })

  it('keeps a real member number on the hero line and still offers the flip button', () => {
    const html = renderToStaticMarkup(
      <IdentityCard snapshot={{ ...SNAP, memberNumber: 1284, memberNumberLabel: '1284' }} reducedMotion />
    )
    expect(html).toContain('>1284<')
    expect(html).not.toContain('metis-pass-num--body')
    expect(html).not.toContain(UNASSIGNED)
    expect(html).toContain('metis-pass-flip')
  })
})

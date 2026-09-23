import { describe, expect, it } from 'vitest'
import { fixtureDashboard } from '../fixture'
import { renderLicenses } from './licenses'

const CTX = { now: 1_725_000_000_000, theme: 'light' as const }

describe('renderLicenses (QA fixture)', () => {
  it('renders the generate form and the seats table with data-license-last4 hooks, no inline style=', async () => {
    const data = await fixtureDashboard()
    const html = renderLicenses(data, CTX)
    expect(html).toContain('data-license-generate')
    expect(html).toContain('Generate license')
    expect(html).toContain('Settings → Operator → Operator license')
    expect(html).not.toContain('Identity → License')
    expect(html).toContain('>Licenses<')
    if (data.licenses.issued.length) {
      expect(html).toContain('data-license-last4=')
      expect(html).toContain('data-license-status=')
    }
    expect(html).not.toContain('style="')
  })

  it('offers one year but hides Lifetime when issuance is disabled', async () => {
    const data = await fixtureDashboard()
    data.licenses.lifetimeIssuanceEnabled = false

    const html = renderLicenses(data, CTX)

    expect(html).toContain('<option value="365">1 year</option>')
    expect(html).not.toContain('<option value="lifetime">Lifetime</option>')
  })

  it('offers Lifetime when issuance is enabled', async () => {
    const data = await fixtureDashboard()
    data.licenses.lifetimeIssuanceEnabled = true

    const html = renderLicenses(data, CTX)

    expect(html).toContain('<option value="365">1 year</option>')
    expect(html).toContain('<option value="lifetime">Lifetime</option>')
  })

  it('shows an unrevoked lifetime license as active with no expiry', async () => {
    const data = await fixtureDashboard()
    data.licenses.issued = [{ ...data.licenses.issued[0], last4: 'LT01', days: 0, exp: 0, revoked: 0 }]

    const html = renderLicenses(data, CTX)

    expect(html).toContain('data-license-status="active"')
    expect(html).toContain('data-license-last4="LT01"')
    expect(html).toContain('<td class="muted">Lifetime</td>')
    expect(html).toContain('<td class="muted">Never</td>')
    expect(html).toContain('<span class="pill up">active</span>')
  })

  it('keeps a revoked lifetime license revoked', async () => {
    const data = await fixtureDashboard()
    data.licenses.issued = [{ ...data.licenses.issued[0], last4: 'LT02', days: 0, exp: 0, revoked: 1 }]

    const html = renderLicenses(data, CTX)

    expect(html).toContain('data-license-status="revoked"')
    expect(html).toContain('<span class="pill">revoked</span>')
    expect(html).toContain('<td class="muted">Lifetime</td>')
    expect(html).toContain('<td class="muted">Never</td>')
  })
})

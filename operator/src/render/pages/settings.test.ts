import { describe, expect, it } from 'vitest'
import { fixtureDashboard } from '../fixture'
import { renderSettings } from './settings'

const CTX = { now: 1_725_000_000_000, theme: 'light' as const }

describe('renderSettings (QA fixture)', () => {
  it('renders grouped settings forms (currency, FX, hourly rate, targets, display) plus rule cards, no inline style=', async () => {
    const data = await fixtureDashboard()
    const html = renderSettings(data, CTX)
    expect(html).toContain('data-settings-value-form')
    expect(html).toContain('data-settings-targets-form')
    expect(html).toContain('data-settings-display-form')
    expect(html).toContain('name="usdToCurrencyRate"')
    expect(html).toContain('name="targetAdoptionPct"')
    expect(html).toContain('name="dormantThresholdDays"')
    expect(html).toContain('Access control')
    expect(html).toContain('License provisioning')
    expect(html).toContain('Location &amp; privacy')
    expect(html).toContain('>Settings<')
    expect(html).not.toContain('Access keep')
    expect(html).not.toContain('ADMIN_EMAILS')
    expect(html).not.toContain('OWNER_EMAILS')
    expect(html).not.toContain('VIEWER_EMAILS')
    expect(html).not.toContain('come from region from')
    expect(html).not.toContain('style="')
  })
})

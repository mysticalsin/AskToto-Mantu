import { describe, expect, it } from 'vitest'
import { NAV_IDS } from '../../nav'
import { stripImpactForExcom } from '../../impact'
import { IMPACT_CSS } from '../../spa/css-impact'
import { fixtureDashboard, FIXTURE_NOW } from '../fixture'
import { buildExcomMarkdownBrief, renderImpact, renderImpactContent } from './impact'

describe('Impact & ExCom page renderer', () => {
  it('registers impact in NAV_IDS and renders 3-tab Executive Brief cleanly with EUR/FX, targets, Board Pack, fixed gauges, and zero em dashes or inline style=', async () => {
    expect(NAV_IDS).toContain('impact')
    const data = await fixtureDashboard()
    const html = renderImpact(data, { now: FIXTURE_NOW, theme: 'light' })
    expect(html).toContain('data-impact-root')
    expect(html).toContain('data-impact-tab="brief"')
    expect(html).toContain('data-impact-tab="adoption"')
    expect(html).toContain('data-impact-tab="economics"')
    expect(html).toContain('data-impact-narrative')
    expect(html).toContain('data-impact-targets')
    expect(html).toContain('data-impact-waste')
    expect(html).toContain('data-impact-gauges')
    expect(html).toContain('data-impact-coverage')
    expect(html).toContain('data-bk-right-tick')
    expect(html).toContain('table=excom_pack')
    expect(html).toContain('Download Board Pack (XLSX)')
    expect(html).toContain('Response Speed')
    expect(html).toContain('Week 0')
    expect(html).toContain('data-impact-funnel')
    expect(html).toContain('data-impact-stage-banner')
    expect(html).toContain('data-stage-habitual=')
    expect(html).toContain('data-impact-roster')
    expect(html).toContain('Zero message content')
    expect(html).toContain('live fleet telemetry')
    expect(html).not.toContain('real D1 telemetry')
    expect(html).not.toContain('—')
    expect(html).not.toMatch(/\sstyle=/)

    const usdReport = {
      ...data.impact,
      value: { ...data.impact.value, currency: 'USD' },
      cost: { ...data.impact.cost, currency: 'USD' }
    }
    const usdHtml = renderImpactContent(usdReport, { now: FIXTURE_NOW, theme: 'light' })
    expect(usdHtml).toContain('USD unit economics')
    expect(usdHtml).not.toContain('EUR unit economics')
  })

  it('locks read-only viewer role to zero-PII ExCom mode with Viewer badge and zero destructive controls', async () => {
    const data = await fixtureDashboard()
    const excom = stripImpactForExcom(data.impact)
    const html = renderImpactContent(excom, { now: FIXTURE_NOW, theme: 'light' }, { role: 'viewer' })
    expect(html).toContain('ExCom Read-Only View')
    expect(html).toContain('data-impact-privacy="excom-aggregated"')
    expect(html).not.toContain('data-impact-mode="change"')
    expect(html).not.toContain('data-reclaim-preview')
    expect(html).not.toContain('data-impact-roster')
    expect(html).not.toContain('data-impact-assumptions')
    expect(html).not.toContain('data-impact-exit-excom')
  })

  it('omits the named enablement roster and all individual PII in ExCom Mode', async () => {
    const data = await fixtureDashboard()
    const excom = stripImpactForExcom(data.impact)
    const html = renderImpactContent(excom, { now: FIXTURE_NOW, theme: 'light' })
    expect(html).toContain('data-impact-privacy="excom-aggregated"')
    expect(html).toContain('Zero PII (ExCom Safe)')
    expect(html).not.toContain('data-impact-roster')
    expect(html).not.toContain('data-impact-assumptions')
    expect(html).not.toContain('—')
    for (const u of data.impact.users) {
      if (u.email) expect(html).not.toContain(u.email)
    }
  })

  it('builds a clean ExCom Markdown brief without em dashes or PII', async () => {
    const data = await fixtureDashboard()
    const brief = buildExcomMarkdownBrief(stripImpactForExcom(data.impact))
    expect(brief).toContain('# Metis Executive Impact Brief')
    expect(brief).toContain('zero message content')
    expect(brief).not.toContain('—')
    for (const u of data.impact.users) {
      if (u.email) expect(brief).not.toContain(u.email)
    }
  })

  it('uses only CSS tokens in IMPACT_CSS with zero raw hex literals and prints all 3 tabs while keeping PII roster hidden by default', () => {
    expect(IMPACT_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    const printIdx = IMPACT_CSS.indexOf('@media print')
    expect(printIdx).toBeGreaterThan(0)
    const printCss = IMPACT_CSS.slice(printIdx)
    expect(printCss).toContain('.imp-pane[hidden]')
    expect(printCss).toContain('display: block !important')
    expect(printCss).toContain('break-before: page')
    expect(printCss).toContain('.imp-roster-card { display: none !important; }')
    expect(printCss).toContain('body.imp-print-roster .imp-roster-card { display: block !important; }')
  })
})

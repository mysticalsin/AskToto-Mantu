import { describe, expect, it } from 'vitest'
import { NAV_IDS } from '../../nav'
import { stripImpactForExcom } from '../../impact'
import { IMPACT_CSS } from '../../spa/css-impact'
import { fixtureDashboard, FIXTURE_NOW } from '../fixture'
import { buildExcomMarkdownBrief, renderImpact, renderImpactContent } from './impact'

describe('Impact & ExCom page renderer', () => {
  it('registers impact in NAV_IDS and renders Change Management view cleanly with zero em dashes or inline style=', async () => {
    expect(NAV_IDS).toContain('impact')
    const data = await fixtureDashboard()
    const html = renderImpact(data, { now: FIXTURE_NOW, theme: 'light' })
    expect(html).toContain('data-impact-root')
    expect(html).toContain('data-impact-funnel')
    expect(html).toContain('data-impact-roster')
    expect(html).toContain('Zero message content')
    expect(html).not.toContain('—')
    expect(html).not.toMatch(/\sstyle=/)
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

  it('uses only CSS tokens in IMPACT_CSS with zero raw hex literals', () => {
    expect(IMPACT_CSS).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  })
})

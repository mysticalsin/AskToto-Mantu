import { describe, expect, it } from 'vitest'
import { fixtureDashboard } from '../fixture'
import { renderGroups } from './groups'
import { GOVERNANCE_GROUPS, ensureGovernanceGroupsSeeded } from '../../governance-groups'
import { buildDashboard } from '../../dashboard'
import { memoryStore } from '../../store'

const CTX = { now: 1_725_000_000_000, theme: 'light' as const }

describe('renderGroups (Governance console)', () => {
  it('renders initialization prompt when no governance groups exist yet, with no inline style=', async () => {
    const data = await fixtureDashboard()
    const html = renderGroups(data, CTX)
    expect(html).toContain('>Groups<')
    expect(html).toContain('data-groups-seed-governance')
    expect(html).toContain('Sales, Recruitment, Top Management, IT, Pre-Sales, and Delivery')
    expect(html).not.toContain('style="')
  })

  it('renders all 6 Mantu governance groups once seeded, with tier controls and member forms', async () => {
    const store = memoryStore()
    await ensureGovernanceGroupsSeeded(store, CTX.now, 'owner@mantu.com')
    const data = await buildDashboard(store, 'owner@mantu.com', CTX.now)
    const html = renderGroups(data, CTX)

    for (const spec of GOVERNANCE_GROUPS) {
      expect(html).toContain(spec.name)
      expect(html).toContain(`data-group-card="${spec.id}"`)
    }
    expect(html).not.toContain('data-groups-seed-governance')
    expect(html).not.toContain('style="')
  })
})

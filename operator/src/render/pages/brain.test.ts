import { describe, expect, it } from 'vitest'
import { fixtureDashboard } from '../fixture'
import { renderBrain } from './brain'
import { NAV_IDS } from '../../nav'

const CTX = { now: 1_725_000_000_000, theme: 'light' as const, nonce: 'test-nonce' }

describe('renderBrain', () => {
  it('is reachable from the rail', () => {
    expect(NAV_IDS).toContain('brain')
  })

  it('offers only the permitted controls and states what is fixed', async () => {
    const html = renderBrain(await fixtureDashboard(), CTX)
    for (const name of [
      'enabled',
      'recruiting',
      'recruitingRetentionMonths',
      'brainRetentionMonths',
      'opportunityPass',
      'coaching'
    ])
      expect(html).toContain(`name="${name}"`)
    expect(html).toContain('max="24"')
    expect(html).toContain('max="12"')
    expect(html).toContain('not configurable')
    // no control exists for the fixed categories or for confidential handling
    expect(html).not.toMatch(/name="(special|personal|contact|confidential)/i)
    expect(html).toContain("confidential: 'exclude'")
  })

  it('loads its data from the two admin routes, with a nonce on the only script', async () => {
    const html = renderBrain(await fixtureDashboard(), CTX)
    expect(html).toContain('/v1/admin/brain-policy.json')
    expect(html).toContain('/v1/admin/brain-privacy.json')
    expect(html.match(/<script/g)).toHaveLength(1)
    expect(html).toContain('nonce="test-nonce"')
    expect(renderBrain(await fixtureDashboard(), { ...CTX, nonce: undefined })).not.toContain('<script')
  })
})

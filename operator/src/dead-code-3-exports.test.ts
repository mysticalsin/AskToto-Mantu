import { describe, expect, it } from 'vitest'
import * as dashboard from './dashboard'
import * as geo from './geo'

/** Unused operator helpers removed on a457be31. The live readers stay. */
describe('dead-code-3 unused operator exports', () => {
  it('drops helpers nothing calls', () => {
    expect(geo).not.toHaveProperty('emptyGeo')
    expect(dashboard).not.toHaveProperty('emptyCrmLanding')
  })

  it('keeps the live export next to each removed one', () => {
    expect(geo).toHaveProperty('CLIENT_GEO_KEYS')
    expect(geo).toHaveProperty('geoFromRequest')
    expect(dashboard).toHaveProperty('crmLandingKpis')
  })
})

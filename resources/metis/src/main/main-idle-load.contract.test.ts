import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * Mid-session main-process load, separate from the Electron 43 V8 startup cache (PR 61513).
 * A still pointer must not take a geometry tick, and Parakeet status must not fork sherpa.
 */
const index = readFileSync(join(__dirname, 'index.ts'), 'utf8')

describe('main idle load', () => {
  it('samples the cursor and leases settings mtimes outside the geometry tick', () => {
    const begin = index.indexOf('function stopOverlayCursorWatch')
    const end = index.indexOf('function tickOverlayCursorWatch')
    expect(begin).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(begin)
    const region = index.slice(begin, end)
    expect(region).toMatch(/cursorWatchSchedule\(/)
    expect(region).toMatch(/leaseSettingsMtimes\(/)
    expect(region).toMatch(/releaseSettingsMtimeLease\(/)
    expect(region).not.toMatch(/setInterval\(\(\) => tickOverlayCursorWatch\(\)/)
  })

  it('parakeet status reads the cached host fault and does not call the forking probe', () => {
    const at = index.indexOf('registerParakeetAssetsIpc({')
    expect(at).toBeGreaterThan(-1)
    const block = index.slice(at, at + 700)
    expect(block).toMatch(/addonError:\s*\(\)\s*=>\s*peekParakeetHostFault\(\)/)
    expect(block).not.toMatch(/addonError:\s*parakeetAddonError/)
  })
})

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * Release blocker for METIS-02. The checked-in manifest must name an exact version and a sha512
 * that was reviewed offline. TODO is not a pin. This test stays red until those values are filled
 * in from a reviewed tarball. Do not invent a hash to make it pass.
 */
describe('METIS-02 release blocker', () => {
  it('refuses to ship while a managed CLI version or integrity is still TODO', () => {
    const raw = readFileSync(new URL('./managed-cli-pins.json', import.meta.url), 'utf8')
    const pins = JSON.parse(raw) as Record<string, { version?: string; integrity?: string }>
    const blockers = Object.entries(pins).filter(([, pin]) => {
      return (
        pin.version === 'TODO' ||
        pin.integrity === 'TODO' ||
        typeof pin.integrity !== 'string' ||
        !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(pin.integrity)
      )
    })
    expect(blockers.map(([id]) => id)).toEqual([])
  })
})

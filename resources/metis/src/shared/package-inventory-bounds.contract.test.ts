import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { PACKAGE_INVENTORY_MAX_FILES } from './package-inventory-bounds.mjs'

describe('package inventory ceiling', () => {
  it('has no skip or xfail in this file', () => {
    const src = readFileSync(new URL('./package-inventory-bounds.contract.test.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/\b(?:it|test|describe)\.skip\b|\bxit\(|\bxdescribe\(|\bit\.todo\(/)
  })

  it('imports 8192 from one shared constant', () => {
    expect(PACKAGE_INVENTORY_MAX_FILES).toBe(8192)
    const contract = readFileSync(
      new URL('../main/features/components/speech-pack/package-contract.ts', import.meta.url),
      'utf8'
    )
    const packager = readFileSync(new URL('../../scripts/lib/package-inventory.mjs', import.meta.url), 'utf8')
    expect(contract).toMatch(/package-inventory-bounds/)
    expect(packager).toMatch(/package-inventory-bounds/)
    expect(contract).not.toMatch(/PACKAGE_INVENTORY_MAX_FILES = 8192/)
    expect(packager).not.toMatch(/PACKAGE_INVENTORY_MAX_FILES = 8192/)
  })
})

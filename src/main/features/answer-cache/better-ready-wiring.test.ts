import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/** `providerReady` is one boolean. Read as a table it is always empty, so no saved local answer is ever passed over. */
describe('the wiring of "something better than the on-device model is ready"', () => {
  it('reads providerReady as the boolean it is', () => {
    const main = readFileSync(join(__dirname, '../../index.ts'), 'utf8')
    expect(main).not.toContain('Object.entries(publicSettings().providerReady)')
    expect(main).toContain("betterReady: () => s.routingMode !== 'local' && publicSettings().providerReady")
  })
})

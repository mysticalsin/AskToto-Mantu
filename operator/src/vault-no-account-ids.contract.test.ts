import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/** SEC-212 W7: no Cloudflare account resource ID is baked into the TypeScript source; deployment config owns it. */
describe('operator source carries no account resource IDs', () => {
  it.each(['vault.ts', 'cloudflare.ts'])('%s has no UUID literal', (file) => {
    const src = readFileSync(join(__dirname, file), 'utf8')
    expect(src).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
  })
})

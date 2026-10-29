import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/** SEC-212 W7: no Cloudflare account resource ID is baked into the TypeScript source; deployment config owns it. */
describe('operator source carries no account resource IDs', () => {
  it.each(['vault.ts', 'cloudflare.ts'])('%s has no UUID literal', (file) => {
    const src = readFileSync(join(__dirname, file), 'utf8')
    expect(src).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
  })

  // AUDIT3-X4: test files are public too. The deployed D1 id lives only in operator/wrangler.jsonc.
  it('no operator test file contains the deployed D1 database id (or any non-placeholder UUID in the D1 tests)', () => {
    const wrangler = readFileSync(join(__dirname, '..', 'wrangler.jsonc'), 'utf8')
    const realId = /"database_id"\s*:\s*"([0-9a-f-]{36})"/i.exec(wrangler)?.[1]
    expect(realId).toBeDefined()
    const offenders: string[] = []
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.test\.ts$/.test(e.name) && readFileSync(p, 'utf8').toLowerCase().includes(realId!.toLowerCase())) {
          offenders.push(p.slice(__dirname.length + 1))
        }
      }
    }
    walk(__dirname)
    expect(offenders).toEqual([])
    for (const file of ['cloudflare.test.ts', 'migrate.contract.test.ts']) {
      const uuids =
        readFileSync(join(__dirname, file), 'utf8').match(
          /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
        ) ?? []
      // placeholders are all-zero / all-one patterns only
      expect(uuids.filter((u) => !/^(?:0{8}-0{4}-4?0{3}-8?0{3}-0{12}|1{8}-1{4}-1{4}-1{4}-1{12})$/i.test(u))).toEqual([])
    }
  })
})

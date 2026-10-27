/**
 * CAP-30 F7: pins what the admin runbook says production does TODAY, so the runbook cannot drift from the code.
 * - Entra-bearer registrations are not wired (the runbook says so; they fail closed with `call_failed`).
 * - The stdio environment sentence in the runbook matches stdio-env.ts (MCP_*, LOG_LEVEL, ... without an admin pin).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildStdioEnv } from './stdio-env'

const root = join(__dirname, '..', '..', '..', '..')
const read = (p: string): string => readFileSync(join(root, p), 'utf8')

// The bootstrap source is deliberately not read here (architecture ratchet FF-07): the Entra and research behaviour is
// pinned by the service tests; this file pins the documented state against the stdio environment rules.
describe('production wiring intent (documented off state)', () => {
  it('the runbook says Entra bearer is not yet available and the stdio env sentence matches the code', () => {
    const doc = read('docs/runbooks/custom-mcp-m365-admin.md')
    expect(doc).toMatch(/Not yet available in this build/i)
    expect(doc).toMatch(/Entra bearer/i)
    expect(doc).not.toMatch(/limited to the names you list\s+in `envKeys`/)
    expect(doc).toMatch(/MCP_\*/)
    expect(doc).toMatch(/LOG_LEVEL/)
  })

  it('the stdio environment: MCP_* and LOG_LEVEL are accepted without an admin pin, an arbitrary name is not', () => {
    const env = buildStdioEnv({ platform: 'linux', baseEnv: {}, registrationEnv: { MCP_REGION: 'x', LOG_LEVEL: 'info' } })
    expect(env).toMatchObject({ MCP_REGION: 'x', LOG_LEVEL: 'info' })
    expect(() => buildStdioEnv({ platform: 'linux', baseEnv: {}, registrationEnv: { SOME_NAME: 'x' } })).toThrow()
    expect(buildStdioEnv({ platform: 'linux', baseEnv: {}, registrationEnv: { SOME_NAME: 'x' }, adminEnvKeys: ['SOME_NAME'] }))
      .toMatchObject({ SOME_NAME: 'x' })
  })
})

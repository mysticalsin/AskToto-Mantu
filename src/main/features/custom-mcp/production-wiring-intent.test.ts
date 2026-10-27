/**
 * CAP-30 F7: pins what production wires TODAY, so the admin runbook cannot drift from it.
 * - Entra-bearer registrations: `bootstrapCustomMcp` does not pass `entra` to the service, so they always fail
 *   closed (`call_failed`). Wiring it is a deliberate later change that must also rewrite the runbook.
 * - The research source gets no `m365` source (Ask does not search Microsoft 365 in this build).
 * - The stdio environment sentence in the runbook matches stdio-env.ts (MCP_*, LOG_LEVEL, ... without an admin pin).
 * (Ported to this branch: Microsoft 365 Connect IS policy-wired here via `m365Allowed`, so that is not pinned off.)
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildStdioEnv } from './stdio-env'

const root = join(__dirname, '..', '..', '..', '..')
const read = (p: string): string => readFileSync(join(root, p), 'utf8')
const code = (p: string): string => read(p).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

describe('production wiring intent (documented off state)', () => {
  it('bootstrapCustomMcp does not wire an Entra bearer into the service', () => {
    const src = code('src/main/features/custom-mcp/custom-mcp-bootstrap.ts')
    expect(src).not.toMatch(/\bentra\s*:/)
    expect(src).not.toMatch(/createEntraBearer/)
  })

  it('the research source gets no Microsoft 365 source', () => {
    const src = code('src/main/features/custom-mcp/custom-mcp-bootstrap.ts')
    const block = /createResearchSource\(\{[\s\S]*?\}\)/.exec(src)?.[0] ?? ''
    expect(block).not.toBe('')
    expect(block).not.toMatch(/m365/i)
  })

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

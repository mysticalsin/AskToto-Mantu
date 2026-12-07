import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readCustomMcpPolicy } from '../../../src/main/features/custom-mcp/policy'
import { PACKAGE_ROOT, SERVER_ENTRY, buildServer } from './helpers'

const policySource = readFileSync(
  path.join(PACKAGE_ROOT, '../../src/main/features/custom-mcp/policy.ts'),
  'utf8'
)
const hub1Merged = /\bcatalog\b/.test(policySource)

function sha256(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

describe('deterministic build and admin policy entry', () => {
  it('builds the same bytes twice and prints a matching sha256', () => {
    buildServer()
    const first = readFileSync(SERVER_ENTRY)
    buildServer()
    const second = readFileSync(SERVER_ENTRY)
    expect(Buffer.compare(first, second)).toBe(0)
    const script = path.join(PACKAGE_ROOT, 'scripts', 'print-policy.mjs')
    const printed = spawnSync(process.execPath, [script, SERVER_ENTRY], { encoding: 'utf8' })
    expect(printed.status).toBe(0)
    const entry = JSON.parse(printed.stdout) as {
      command: { path: string; sha256: string; args: string[] }
      tools: string[]
      label: string
      catalog: string
    }
    expect(entry.command.sha256).toBe(sha256(SERVER_ENTRY))
    expect(entry.command.path).toBe(SERVER_ENTRY)
    expect(entry.command.args).toEqual([])
    expect(entry.tools).toEqual(['search_references', 'get_reference'])
    expect(entry.label).toBe('Spotlight Ref')
    expect(entry.catalog).toBe('spotlight-ref')

    const policy = readCustomMcpPolicy(
      JSON.stringify({ customMcp: { allow: true, allowStdio: true, servers: [entry] } }),
      null
    )
    expect(policy.allow).toBe(true)
    expect(policy.allowStdio).toBe(true)
    expect(policy.servers?.[0]).toMatchObject({
      kind: 'command',
      path: SERVER_ENTRY,
      sha256: entry.command.sha256,
      tools: ['get_reference', 'search_references'],
      args: []
    })
  })

  it('refuses a missing server file without printing the path', () => {
    const missing = path.join(tmpdir(), 'CANARY-POLICY-991.mjs')
    const script = path.join(PACKAGE_ROOT, 'scripts', 'print-policy.mjs')
    const printed = spawnSync(process.execPath, [script, missing], { encoding: 'utf8' })
    expect(printed.status).toBe(2)
    expect(printed.stdout).toBe('')
    expect(printed.stderr).toBe('spotlight-ref: refused: server file unreadable\n')
    expect(printed.stderr).not.toContain('CANARY-POLICY-991')
  })

  it('keeps catalog on the parsed server when mcp-hub-1 has merged', (ctx) => {
    if (!hub1Merged) {
      ctx.skip(
        'mcp-hub-1 has not merged: readCustomMcpPolicy has no catalog field on this export'
      )
    }
    buildServer()
    const script = path.join(PACKAGE_ROOT, 'scripts', 'print-policy.mjs')
    const printed = spawnSync(process.execPath, [script, SERVER_ENTRY], { encoding: 'utf8' })
    const entry = JSON.parse(printed.stdout) as { catalog?: string }
    const policy = readCustomMcpPolicy(
      JSON.stringify({ customMcp: { allow: true, allowStdio: true, servers: [entry] } }),
      null
    )
    expect(policy.servers?.[0]).toMatchObject({ catalog: 'spotlight-ref' })
  })
})

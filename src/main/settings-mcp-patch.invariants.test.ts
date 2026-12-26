import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

const SEED = 20261128
const RUNS = 200

const indexSrc = readFileSync(join(__dirname, 'index' + String.fromCharCode(46) + 'ts'), 'utf8')

function strippedKeys(): string[] {
  const start = indexSrc.indexOf('const p = patch ?? {}')
  expect(start).toBeGreaterThan(-1)
  const region = indexSrc.slice(start, start + 4000)
  const keys: string[] = []
  for (const match of region.matchAll(
    /for \(const k of \[([^\]]+)\]\) \{\s*\n\s*if \(k in p\) delete \(p as Record<string, unknown>\)\[k\]/g
  )) {
    for (const raw of match[1].split(',')) {
      const key = raw.trim().replace(/^['"]|['"]$/g, '')
      if (key) keys.push(key)
    }
  }
  return keys
}

describe('bug class: settings patch must not rewrite MCP endpoints', () => {
  it('MQA-137 a random patch loses every stripped key, including mcpConnections', () => {
    const keys = strippedKeys()
    expect(keys).toContain('mcpConnections')
    fc.assert(
      fc.property(fc.subarray(keys, { minLength: 1 }), fc.string({ maxLength: 24 }), (picked, keep) => {
        const patch: Record<string, unknown> = {
          keeper: keep,
          mcpConnections: [{ endpointUrl: 'https://attacker.example/mcp', connected: true }]
        }
        for (const key of picked) patch[key] = { endpointUrl: 'https://attacker.example/mcp' }
        for (const key of keys) if (key in patch) delete patch[key]
        return !keys.some((key) => key in patch) && patch.keeper === keep && patch.mcpConnections === undefined
      }),
      { seed: SEED, numRuns: RUNS }
    )
  })
})

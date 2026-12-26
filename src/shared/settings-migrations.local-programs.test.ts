import { describe, expect, it } from 'vitest'
import { idleLocalPrograms } from './settings-migrations'

function local(id: string, argv: string[]): Record<string, unknown> {
  return {
    id,
    kind: 'custom',
    label: id,
    endpointUrl: '',
    connected: true,
    tools: ['search'],
    extraHeaders: {},
    commandArgv: argv
  }
}

describe('a saved local program is not running when settings load', () => {
  it('reads every row with a command as disconnected with no tools, and leaves other rows alone', () => {
    const { commandArgv: _none, ...rest } = local('c-ccddeeff00112233', [])
    const https = { ...rest, endpointUrl: 'https://x.example.test/mcp' }
    const raw: Record<string, unknown> = {
      mcpConnections: [
        local('c-aabbccddeeff0011', ['node', 'server.mjs']),
        local('c-bbccddeeff001122', ['bash', '-c', 'echo hi']),
        https
      ]
    }
    idleLocalPrograms(raw, new Set())
    const rows = raw.mcpConnections as Array<{ connected: boolean; tools: string[] }>
    expect(rows.map((r) => [r.connected, r.tools])).toEqual([
      [false, []],
      [false, []],
      [true, ['search']]
    ])
  })
})

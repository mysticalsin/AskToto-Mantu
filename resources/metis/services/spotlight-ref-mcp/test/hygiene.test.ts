import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { FIXTURE, SERVER_ENTRY, buildServer, childEnv } from './helpers'

const CANARY = 'CANARY-QUERY-ZXQ-991'

describe('fixture and stdio hygiene', () => {
  beforeAll(() => {
    buildServer()
  })

  it('marks every fictitious record and keeps contact strings out of the file', () => {
    const rows = JSON.parse(readFileSync(FIXTURE, 'utf8')) as { fictitious?: boolean; id: string }[]
    expect(rows.length).toBeGreaterThanOrEqual(12)
    expect(rows.length).toBeLessThanOrEqual(20)
    expect(rows.every((row) => row.fictitious === true)).toBe(true)
    const blob = JSON.stringify(rows)
    expect(blob).not.toMatch(/@/)
    expect(blob).not.toMatch(/https?:/i)
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length)
  })

  it('writes only JSON-RPC on stdout and never echoes the query or a reference on stderr', async () => {
    const child = spawn(process.execPath, [SERVER_ENTRY], {
      env: childEnv({ SPOTLIGHT_REF_DATA: FIXTURE }),
      stdio: ['pipe', 'pipe', 'pipe']
    })
    const stdout: string[] = []
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk.toString('utf8')))
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    const send = (message: unknown): void => {
      child.stdin.write(`${JSON.stringify(message)}\n`)
    }
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'hygiene', version: '0.0.0' }
      }
    })
    await waitFor(() => stdout.join('').includes('"id":1'))
    send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    send({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'search_references', arguments: { query: `${CANARY} warehouse automation` } }
    })
    await waitFor(() => stdout.join('').includes('"id":2'))
    child.stdin.end()
    const [code] = (await once(child, 'close')) as [number | null]
    expect(code).toBe(0)
    const out = stdout.join('')
    const lines = out.split('\n').filter((line) => line.trim().length > 0)
    expect(lines.length).toBeGreaterThan(0)
    for (const line of lines) {
      const message = JSON.parse(line) as { jsonrpc?: string }
      expect(message.jsonrpc).toBe('2.0')
    }
    expect(out).not.toContain(CANARY)
    expect(stderr).not.toContain(CANARY)
    expect(stderr).not.toContain('Aldermoor')
    expect(stderr).not.toContain('Yard gate')
    expect(stderr).toContain('spotlight-ref:')
  })

  it('makes no network call during a full session', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'spotlight-ref-net-'))
    const preload = path.join(folder, 'block-net.cjs')
    writeFileSync(
      preload,
      [
        "const net = require('net')",
        "function boom() { throw new Error('net.connect forbidden') }",
        'net.connect = boom',
        'net.createConnection = boom',
        "global.fetch = function () { throw new Error('fetch forbidden') }",
        ''
      ].join('\n')
    )
    const child = spawn(process.execPath, ['--require', preload, SERVER_ENTRY], {
      env: childEnv({ SPOTLIGHT_REF_DATA: FIXTURE }),
      stdio: ['pipe', 'pipe', 'pipe']
    })
    const stdout: string[] = []
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk.toString('utf8')))
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    const send = (message: unknown): void => {
      child.stdin.write(`${JSON.stringify(message)}\n`)
    }
    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'hygiene', version: '0.0.0' }
      }
    })
    await waitFor(() => stdout.join('').includes('"id":1'))
    send({ jsonrpc: '2.0', method: 'notifications/initialized' })
    send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    await waitFor(() => stdout.join('').includes('"id":2'))
    send({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'get_reference', arguments: { id: 'aldermoor-yard-2024' } }
    })
    await waitFor(() => stdout.join('').includes('"id":3'))
    child.stdin.end()
    const [code] = (await once(child, 'close')) as [number | null]
    expect(code).toBe(0)
    expect(stderr).not.toContain('net.connect forbidden')
    expect(stderr).not.toContain('fetch forbidden')
    expect(stdout.join('')).toContain('aldermoor-yard-2024')
  })
})

async function waitFor(ready: () => boolean): Promise<void> {
  const start = Date.now()
  while (!ready()) {
    if (Date.now() - start > 10_000) throw new Error('timed out waiting for the server')
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

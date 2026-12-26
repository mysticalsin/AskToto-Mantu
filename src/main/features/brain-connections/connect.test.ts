import { describe, expect, it, vi } from 'vitest'
import type { StdioSpawn } from '../custom-mcp'
import { connectCustomMcp, connectOdooAccount } from './connect'

function asSpawn(spawn: ReturnType<typeof vi.fn>): StdioSpawn {
  return spawn as unknown as StdioSpawn
}

const TOKEN = 'fixture-token-9f3a-not-a-real-secret'
const NOW = Date.UTC(2026, 10, 29, 18, 5)

describe('connectOdooAccount', () => {
  it('does not call the server for an http URL and redacts a token in a failure', async () => {
    const authenticate = vi.fn()
    const http = await connectOdooAccount(
      { baseUrl: 'http://odoo.example.test', database: 'db', login: 'reader', apiKey: TOKEN },
      { authenticate, now: () => NOW, fetch: vi.fn() }
    )
    expect(http).toEqual({ ok: false, error: 'Only an https server URL can be used.' })
    expect(authenticate).not.toHaveBeenCalled()

    const leaked = await connectOdooAccount(
      { baseUrl: 'https://odoo.example.test', database: 'db', login: 'reader', apiKey: TOKEN },
      {
        authenticate: async () => ({ ok: false, error: { code: 'rejected', message: `bad ${TOKEN}` } }),
        now: () => NOW,
        fetch: vi.fn()
      }
    )
    expect(leaked.ok).toBe(false)
    if (!leaked.ok) expect(leaked.error).not.toContain(TOKEN)
  })

  it('stores the database and login, not the API key, after a mocked auth', async () => {
    const result = await connectOdooAccount(
      { baseUrl: 'https://odoo.example.test', database: 'acme', login: 'reader', apiKey: TOKEN },
      {
        authenticate: async () => ({ ok: true, uid: 7 }),
        now: () => NOW,
        fetch: vi.fn()
      }
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.entry).toMatchObject({
      id: 'odoo',
      kind: 'odoo',
      connected: true,
      tools: ['odoo_log_meeting_note', 'odoo_create_crm_lead'],
      odooDatabase: 'acme',
      odooLogin: 'reader',
      lastSyncAt: NOW
    })
    expect(result.entry.tools).not.toContain('search')
    expect(JSON.stringify(result.entry)).not.toContain(TOKEN)
  })
})

describe('connectCustomMcp', () => {
  const deps = (overrides: Partial<Parameters<typeof connectCustomMcp>[1]> = {}) => ({
    connect: vi.fn(async () => ({ ok: true, tools: ['search'] })),
    observeHost: async (host: string) => host,
    now: () => NOW,
    newId: () => 'aabbccddeeff0011',
    ...overrides
  })

  it('refuses http, a moved host, and a shell, and never calls the server for those', async () => {
    const http = deps()
    const refused = await connectCustomMcp(
      {
        label: 'Notes',
        endpointUrl: 'http://mcp.example.test/mcp',
        apiKey: '',
        authHeaderName: '',
        commandArgv: [],
        commandConfirmed: false
      },
      http
    )
    expect(refused.ok).toBe(false)
    expect(http.connect).not.toHaveBeenCalled()

    const moved = deps({ observeHost: async () => 'other.example.test' })
    const pinned = await connectCustomMcp(
      {
        label: 'Notes',
        endpointUrl: 'https://mcp.example.test/mcp',
        apiKey: TOKEN,
        authHeaderName: '',
        commandArgv: [],
        commandConfirmed: false
      },
      moved
    )
    expect(pinned).toMatchObject({ ok: false })
    expect(moved.connect).not.toHaveBeenCalled()

    const shell = deps()
    const command = await connectCustomMcp(
      {
        label: 'Notes',
        endpointUrl: 'https://mcp.example.test/mcp',
        apiKey: '',
        authHeaderName: '',
        commandArgv: ['/bin/bash', '-c', 'echo'],
        commandConfirmed: true
      },
      shell
    )
    expect(command.ok).toBe(false)
    expect(shell.connect).not.toHaveBeenCalled()
  })

  it('does not save a local program that never lists tools, and never starts a refused one', async () => {
    const spawn = vi.fn(() => ({ on: () => undefined }))
    const started = await connectCustomMcp(
      {
        label: 'Notes',
        endpointUrl: '',
        apiKey: TOKEN,
        authHeaderName: '',
        commandArgv: ['node', 'server.mjs'],
        commandConfirmed: true
      },
      { ...deps(), spawn: asSpawn(spawn) }
    )
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(spawn).toHaveBeenCalledWith('node', ['server.mjs'], expect.objectContaining({ shell: false }))
    expect(started.ok).toBe(false)

    const quiet = vi.fn(() => ({ on: () => undefined }))
    const refused = await connectCustomMcp(
      {
        label: 'Notes',
        endpointUrl: '',
        apiKey: '',
        authHeaderName: '',
        commandArgv: ['node', 'server.mjs'],
        commandConfirmed: false
      },
      { ...deps(), spawn: asSpawn(quiet) }
    )
    expect(refused.ok).toBe(false)
    expect(quiet).not.toHaveBeenCalled()

    const shell = vi.fn(() => ({ on: () => undefined }))
    const blocked = await connectCustomMcp(
      {
        label: 'Notes',
        endpointUrl: '',
        apiKey: '',
        authHeaderName: '',
        commandArgv: ['bash', '-c', 'echo hi'],
        commandConfirmed: true
      },
      { ...deps(), spawn: asSpawn(shell) }
    )
    expect(blocked.ok).toBe(false)
    expect(shell).not.toHaveBeenCalled()
  })

  it('uses the pinned client for https and does not spawn when there is no local program', async () => {
    const spawn = vi.fn(() => ({ on: () => undefined }))
    const live = deps({ spawn: asSpawn(spawn) })
    const saved = await connectCustomMcp(
      {
        label: 'Notes',
        endpointUrl: 'https://mcp.example.test/mcp',
        apiKey: TOKEN,
        authHeaderName: 'X-Api-Key',
        commandArgv: [],
        commandConfirmed: false
      },
      live
    )
    expect(saved.ok).toBe(true)
    if (!saved.ok) return
    expect(saved.entry.commandArgv).toBeUndefined()
    expect(JSON.stringify(saved.entry)).not.toContain(TOKEN)
    expect(live.connect).toHaveBeenCalledWith('https://mcp.example.test/mcp', TOKEN, { 'X-Api-Key': TOKEN }, 'Notes')
    expect(spawn).not.toHaveBeenCalled()

    const leaked = deps({
      connect: vi.fn(async () => ({ ok: false, error: `down ${TOKEN}` })),
      spawn: asSpawn(vi.fn(() => ({ on: () => undefined })))
    })
    const failed = await connectCustomMcp(
      {
        label: 'Notes',
        endpointUrl: 'https://mcp.example.test/mcp',
        apiKey: TOKEN,
        authHeaderName: '',
        commandArgv: [],
        commandConfirmed: false
      },
      leaked
    )
    expect(failed.ok).toBe(false)
    if (!failed.ok) expect(failed.error).not.toContain(TOKEN)
  })
})

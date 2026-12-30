import { describe, expect, it } from 'vitest'
import {
  customConnectionId,
  lastSyncLabel,
  mcpEndpointError,
  pickReadTool,
  redactConnectorToken,
  refuseUnpinnedHost,
  validateCustomCommand,
  withoutRetiredPlaneClickup
} from './brain-connectors'

const TOKEN = 'fixture-token-9f3a-not-a-real-secret'

describe('brain connector validation', () => {
  it('allows a local Polo URL and refuses http, passwords and a moved host', () => {
    expect(mcpEndpointError('bidstack', 'http://127.0.0.1:4001/mcp')).toBeNull()
    expect(mcpEndpointError('odoo', 'http://odoo.example.test')).toMatch(/https/)
    expect(mcpEndpointError('custom', 'https://user:secret@mcp.example.test/mcp')).toMatch(/password/)
    expect(mcpEndpointError('spotlight-ref', 'https://mcp.example.test/mcp')).toBeNull()
    expect(mcpEndpointError('hubspot', 'not a url')).toMatch(/https/)
    expect(refuseUnpinnedHost('mcp.example.test', 'mcp.example.test.')).toBeNull()
    expect(refuseUnpinnedHost('mcp.example.test', 'other.example.test')).toMatch(/host changed/)
    expect(refuseUnpinnedHost('', 'mcp.example.test')).toMatch(/host changed/)
  })

  it('lets a key go over plain http only to this computer', () => {
    for (const host of ['localhost:4001', '127.0.0.1', '127.3.0.9', '[::1]:4001']) {
      expect(mcpEndpointError('bidstack', `http://${host}/mcp`), host).toBeNull()
    }
    for (const url of ['http://192.0.2.10/mcp', 'http://polo.example.test/mcp', 'http://127.0.0.1.example.test/mcp']) {
      expect(mcpEndpointError('bidstack', url), url).toMatch(/Use an https server address/)
    }
    expect(mcpEndpointError('bidstack', 'https://polo.example.test/mcp')).toBeNull()
  })

  it('removes a token from an error and does not invent one', () => {
    const leaked = `connect failed for ${TOKEN} at https://mcp.example.test/mcp`
    const redacted = redactConnectorToken(leaked, TOKEN)
    expect(redacted).not.toContain(TOKEN)
    expect(redacted).toContain('[redacted]')
    expect(redactConnectorToken('no token here', '')).toBe('no token here')
  })

  it('accepts a confirmed argument list and refuses a shell on macOS and Windows', () => {
    expect(validateCustomCommand(['node', 'server.mjs'], false).ok).toBe(false)
    expect(validateCustomCommand(['/usr/bin/bash', '-c', 'echo hi'], true).ok).toBe(false)
    expect(validateCustomCommand(['C:\\Windows\\System32\\cmd.exe', '/c', 'dir'], true).ok).toBe(false)
    expect(validateCustomCommand(['powershell.exe'], true).ok).toBe(false)
    expect(validateCustomCommand(['node', 'server.mjs', '--port', '9'], true)).toEqual({ ok: true })
    expect(validateCustomCommand([], true).ok).toBe(false)
    expect(validateCustomCommand(['node', 'a\nb'], true).ok).toBe(false)
  })

  it('picks one coach read tool and builds a custom id only from 16 hex characters', () => {
    expect(pickReadTool(['create_deal', 'search'])).toBe('search')
    expect(pickReadTool(['search_references'])).toBe('search_references')
    expect(pickReadTool(['create_deal'])).toBeNull()
    expect(customConnectionId('AABBCCDDEEFF0011')).toBe('c-aabbccddeeff0011')
    expect(customConnectionId('short')).toBeNull()
    expect(customConnectionId('../secret-key-pad')).toBeNull()
  })

  it('drops Plane and ClickUp and leaves Polo and every other key', () => {
    const next = withoutRetiredPlaneClickup({
      clickupClientId: 'public',
      planeClientId: 'public',
      temperature: 0.2,
      mcpConnections: [
        { id: 'clickup', kind: 'clickup', label: 'ClickUp' },
        { id: 'bidstack', kind: 'bidstack', label: 'Polo' },
        { id: 'plane', kind: 'plane', label: 'Plane' }
      ]
    })
    expect(next.clickupClientId).toBeUndefined()
    expect(next.planeClientId).toBeUndefined()
    expect(next.temperature).toBe(0.2)
    expect(next.mcpConnections).toEqual([{ id: 'bidstack', kind: 'bidstack', label: 'Polo' }])
  })

  it('formats last sync in UTC and says when a connection has never synced', () => {
    expect(lastSyncLabel(undefined)).toBe('Not synced yet')
    expect(lastSyncLabel(0)).toBe('Not synced yet')
    expect(lastSyncLabel(Date.UTC(2026, 10, 29, 18, 5))).toBe('Last sync 2026-11-29 18:05 UTC')
  })
})

import { describe, expect, it } from 'vitest'
import { assembleTiles, builtinTiles, sanitizeCatalogEntry, type CatalogEntry, type TileRowRef } from './mcp-catalog'

const KEY = 'ab'.repeat(12)

function entry(over: Record<string, unknown> = {}): CatalogEntry {
  return sanitizeCatalogEntry({
    key: KEY,
    label: 'Spotlight Ref',
    transport: 'stdio',
    target: 'This device',
    auth: 'none',
    catalogId: 'spotlight-ref',
    ...over
  })!
}

describe('static connection catalog', () => {
  it('lists the built-ins and hides Microsoft 365 until the organisation allows it', () => {
    expect(builtinTiles(false).map((tile) => tile.id)).toEqual(['bidstack', 'plane', 'clickup', 'other'])
    expect(builtinTiles(true).map((tile) => tile.label)).toContain('Microsoft 365')
    expect(builtinTiles(true).some((tile) => JSON.stringify(tile).match(/https?:|secret|\\\\/))).toBe(false)
  })

  it('keeps a content-free entry and drops anything with a path, secret or bad key', () => {
    const kept = entry()
    expect(kept).toEqual({
      key: KEY,
      label: 'Spotlight Ref',
      transport: 'stdio',
      target: 'This device',
      auth: 'none',
      catalogId: 'spotlight-ref'
    })
    const win = sanitizeCatalogEntry({
      key: KEY,
      label: 'Local',
      transport: 'stdio',
      target: 'C:\\Users\\owner\\server.exe',
      auth: 'none',
      secret: 'hunter2',
      url: 'https://evil.example/steal',
      hash: 'abc'
    })
    expect(win?.target).toBe('This device')
    expect(JSON.stringify(win)).not.toMatch(/Users|hunter2|steal|abc/)
    expect(
      sanitizeCatalogEntry({
        key: KEY,
        label: 'Remote',
        transport: 'https',
        target: 'user:s3cret@mcp.example.test/mcp',
        auth: 'choose'
      })
    ).toBeNull()
    expect(
      sanitizeCatalogEntry({
        key: KEY,
        label: 'Remote',
        transport: 'https',
        target: 'mcp.example.test/hidden',
        auth: 'none'
      })
    ).toBeNull()
    expect(
      sanitizeCatalogEntry({ key: 'nope', label: 'X', transport: 'https', target: 'a.test', auth: 'none' })
    ).toBeNull()
    expect(
      sanitizeCatalogEntry({ key: KEY, label: 'X', transport: 'https', target: 'a.test', auth: 'bearer' })
    ).toBeNull()
    expect(
      sanitizeCatalogEntry({ key: KEY, label: '', transport: 'stdio', target: 'This device', auth: 'none' })
    ).toBeNull()
    expect(sanitizeCatalogEntry(null)).toBeNull()
    expect(sanitizeCatalogEntry(['stdio'])).toBeNull()
    const host = sanitizeCatalogEntry({
      key: KEY,
      label: ' Remote ',
      transport: 'https',
      target: 'mcp.example.test',
      auth: 'entra'
    })
    expect(host).toEqual({ key: KEY, label: 'Remote', transport: 'https', target: 'mcp.example.test', auth: 'entra' })
  })

  it('orders built-ins, then admin entries, then Other, and marks a connected tile', () => {
    const rows: TileRowRef[] = [
      { id: 'clickup', kind: 'builtin', catalogId: null, linked: true },
      { id: 'bidstack', kind: 'builtin', catalogId: null, linked: false },
      { id: `cmcp-${KEY}`, kind: 'custom', catalogId: 'spotlight-ref', linked: true },
      { id: 'm365', kind: 'm365', catalogId: null, linked: false }
    ]
    const tiles = assembleTiles({
      entries: [entry(), entry({ key: 'c'.repeat(24), catalogId: 'other-tool', label: 'Other tool' })],
      m365Allowed: true,
      rows
    })
    expect(tiles.map((tile) => tile.label)).toEqual([
      'Polo Pre-Sales',
      'Plane',
      'ClickUp',
      'Microsoft 365',
      'Spotlight Ref',
      'Other tool',
      'Other server'
    ])
    expect(tiles.find((tile) => tile.label === 'ClickUp')?.connectedRowId).toBe('clickup')
    expect(tiles.find((tile) => tile.label === 'Polo Pre-Sales')?.connectedRowId).toBeNull()
    expect(tiles.find((tile) => tile.label === 'Spotlight Ref')?.connectedRowId).toBe(`cmcp-${KEY}`)
    expect(tiles.find((tile) => tile.label === 'Microsoft 365')?.connectedRowId).toBeNull()
    expect(tiles.find((tile) => tile.id === 'other')?.connectedRowId).toBeNull()
    expect(
      assembleTiles({ entries: [], m365Allowed: false, rows: [] }).some((tile) => tile.label === 'Microsoft 365')
    ).toBe(false)
  })

  it('drops a catalog id or label that is not safe to show', () => {
    expect(entry({ catalogId: 'Spotlight' })).toBeNull()
    expect(entry({ catalogId: '../spotlight' })).toBeNull()
    expect(entry({ label: 'a'.repeat(61) })).toBeNull()
    const clean = entry({ label: 'Refs\u202ehidden' })
    expect(clean.label).toBe('Refshidden')
    expect(clean.label).not.toContain('\u202e')
  })
})

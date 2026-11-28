/**
 * Static tiles for the Connections catalog. Names only: no host, path, hash, secret or scope.
 * Admin-admitted servers arrive at runtime from customMcp.catalog() and are sanitized here before display.
 */

export const CATALOG_KEY = /^[a-f0-9]{24}$/
export const CATALOG_ID = /^[a-z][a-z0-9-]{1,31}$/

export interface BuiltinTile {
  id: 'bidstack' | 'plane' | 'clickup' | 'm365' | 'other'
  label: string
  kind: 'builtin' | 'other'
}

export interface CatalogEntry {
  key: string
  label: string
  transport: 'https' | 'stdio'
  target: string
  catalogId?: string
  auth: 'none' | 'entra' | 'choose'
}

export interface CatalogSheetTile {
  id: string
  label: string
  kind: 'builtin' | 'catalog' | 'other'
  auth: 'none' | 'choose' | 'entra' | null
  key: string | null
  catalogId: string | null
  builtinId: BuiltinTile['id'] | null
  connectedRowId: string | null
}

export interface TileRowRef {
  id: string
  kind: 'builtin' | 'custom' | 'm365' | 'operator'
  catalogId: string | null
  /** The tile shows a check and opens this row instead of the form. */
  linked: boolean
}

const BUILTINS: readonly BuiltinTile[] = [
  { id: 'bidstack', label: 'Polo Pre-Sales', kind: 'builtin' },
  { id: 'plane', label: 'Plane', kind: 'builtin' },
  { id: 'clickup', label: 'ClickUp', kind: 'builtin' },
  { id: 'm365', label: 'Microsoft 365', kind: 'builtin' },
  { id: 'other', label: 'Other server', kind: 'other' }
]

/** Built-in tiles. Microsoft 365 is omitted unless the organisation has allowed it. */
export function builtinTiles(m365Allowed: boolean): BuiltinTile[] {
  return BUILTINS.filter((tile) => tile.id !== 'm365' || m365Allowed)
}

const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i

function cleanLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const label = raw.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim()
  if (label.length < 1 || label.length > 60) return null
  return label
}

function cleanTarget(transport: 'https' | 'stdio', raw: unknown): string | null {
  if (transport === 'stdio') return 'This device'
  if (typeof raw !== 'string' || raw === 'This device') return raw === 'This device' ? raw : null
  if (raw.length > 253 || /[/\\@\s]/.test(raw) || raw.includes('..')) return null
  return HOST.test(raw) ? raw : null
}

/** Keeps a content-free catalog entry. Anything with a path, secret-shaped field or bad key is dropped. */
export function sanitizeCatalogEntry(raw: unknown): CatalogEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  if (typeof row.key !== 'string' || !CATALOG_KEY.test(row.key)) return null
  if (row.transport !== 'https' && row.transport !== 'stdio') return null
  const label = cleanLabel(row.label)
  const target = cleanTarget(row.transport, row.target)
  if (!label || !target) return null
  if (row.auth !== 'none' && row.auth !== 'entra' && row.auth !== 'choose') return null
  let catalogId: string | undefined
  if (row.catalogId !== undefined) {
    if (typeof row.catalogId !== 'string' || !CATALOG_ID.test(row.catalogId)) return null
    catalogId = row.catalogId
  }
  return {
    key: row.key,
    label,
    transport: row.transport,
    target,
    auth: row.auth,
    ...(catalogId ? { catalogId } : {})
  }
}

function linkedRow(rows: readonly TileRowRef[], match: (row: TileRowRef) => boolean): string | null {
  const row = rows.find((item) => item.linked && match(item))
  return row ? row.id : null
}

/** Built-ins, then admin entries, then Other server. No tile carries a host beyond the entry's display target. */
export function assembleTiles(input: {
  entries: readonly CatalogEntry[]
  m365Allowed: boolean
  rows: readonly TileRowRef[]
}): CatalogSheetTile[] {
  const tiles: CatalogSheetTile[] = []
  for (const tile of builtinTiles(input.m365Allowed)) {
    if (tile.id === 'other') continue
    const connectedRowId =
      tile.id === 'm365'
        ? linkedRow(input.rows, (row) => row.kind === 'm365')
        : linkedRow(input.rows, (row) => row.kind === 'builtin' && row.id === tile.id)
    tiles.push({
      id: `builtin:${tile.id}`,
      label: tile.label,
      kind: 'builtin',
      auth: null,
      key: null,
      catalogId: null,
      builtinId: tile.id,
      connectedRowId
    })
  }
  for (const entry of input.entries) {
    const connectedRowId = entry.catalogId
      ? linkedRow(input.rows, (row) => row.catalogId === entry.catalogId)
      : null
    tiles.push({
      id: `catalog:${entry.key}`,
      label: entry.label,
      kind: 'catalog',
      auth: entry.auth,
      key: entry.key,
      catalogId: entry.catalogId ?? null,
      builtinId: null,
      connectedRowId
    })
  }
  tiles.push({
    id: 'other',
    label: 'Other server',
    kind: 'other',
    auth: null,
    key: null,
    catalogId: null,
    builtinId: 'other',
    connectedRowId: null
  })
  return tiles
}

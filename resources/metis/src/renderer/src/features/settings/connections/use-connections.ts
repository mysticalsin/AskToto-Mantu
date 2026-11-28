import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CustomMcpView } from '@shared/custom-mcp'
import type { PublicSettings } from '@shared/ipc'
import type { M365StatusViewDto } from '@shared/m365'
import { assembleTiles, sanitizeCatalogEntry, type CatalogEntry, type CatalogSheetTile } from '@shared/mcp-catalog'
import { useCoachSourcesList } from '../../../lib/live-coach/use-coach-sources-list'
import {
  connectionRows,
  type ConnectionRowModel,
  type OperatorServerInput
} from './connections-view-model'

interface Loaded {
  custom: CustomMcpView[]
  m365: M365StatusViewDto | null
  m365Allowed: boolean
  operator: OperatorServerInput[]
  catalog: CatalogEntry[]
  ready: boolean
}

const EMPTY: Loaded = {
  custom: [],
  m365: null,
  m365Allowed: false,
  operator: [],
  catalog: [],
  ready: false
}

interface HubList {
  list?: () => Promise<{ ok: boolean; servers?: CustomMcpView[] }>
  catalog?: () => Promise<{ ok: boolean; entries?: unknown[] }>
}

async function readCustom(): Promise<CustomMcpView[]> {
  const hub = window.toto.customMcp as HubList
  if (!hub.list) return []
  const result = await hub.list()
  return result.ok && Array.isArray(result.servers) ? result.servers : []
}

async function readCatalog(): Promise<CatalogEntry[]> {
  const hub = window.toto.customMcp as HubList
  if (!hub.catalog) return []
  const result = await hub.catalog()
  if (!result.ok || !Array.isArray(result.entries)) return []
  return result.entries.flatMap((entry) => {
    const clean = sanitizeCatalogEntry(entry)
    return clean ? [clean] : []
  })
}

async function readM365(): Promise<{ view: M365StatusViewDto | null; allowed: boolean }> {
  if (!window.toto.m365?.status) return { view: null, allowed: false }
  const result = await window.toto.m365.status()
  if (!result.ok) return { view: null, allowed: false }
  return { view: result.view, allowed: result.view.status !== 'not_configured' }
}

async function readOperator(): Promise<OperatorServerInput[]> {
  if (!window.toto.operatorStatus) return []
  const status = await window.toto.operatorStatus()
  return Array.isArray(status.mcpServers) ? status.mcpServers : []
}

export interface ConnectionsData {
  rows: ConnectionRowModel[]
  tiles: CatalogSheetTile[]
  ready: boolean
  reload: () => void
}

/**
 * Loads the four stores. A failed call leaves that store empty and keeps the others.
 * The coach list is the existing hook, so its failure cannot drop these rows.
 */
export function useConnections(settings: PublicSettings): ConnectionsData {
  const coachSources = useCoachSourcesList()
  const [loaded, setLoaded] = useState<Loaded>(EMPTY)
  const gen = useRef(0)
  const reload = useCallback(() => {
    const mine = ++gen.current
    void (async () => {
      const [custom, catalog, m365, operator] = await Promise.all([
        readCustom().catch(() => [] as CustomMcpView[]),
        readCatalog().catch(() => [] as CatalogEntry[]),
        readM365().catch(() => ({ view: null, allowed: false })),
        readOperator().catch(() => [] as OperatorServerInput[])
      ])
      if (mine !== gen.current) return
      setLoaded({
        custom,
        catalog,
        m365: m365.view,
        m365Allowed: m365.allowed,
        operator,
        ready: true
      })
    })()
  }, [])
  useEffect(() => {
    reload()
    return () => {
      gen.current += 1
    }
  }, [reload])

  const rows = useMemo(
    () =>
      connectionRows({
        mcpConnections: settings.mcpConnections,
        custom: loaded.custom,
        m365: loaded.m365,
        operator: loaded.operator,
        coachSources,
        settings
      }),
    [settings, loaded, coachSources]
  )
  const tiles = useMemo(
    () =>
      assembleTiles({
        entries: loaded.catalog,
        m365Allowed: loaded.m365Allowed,
        rows: rows.map((row) => ({
          id: row.id,
          kind: row.kind,
          catalogId: row.catalogId,
          linked: row.linked
        }))
      }),
    [loaded.catalog, loaded.m365Allowed, rows]
  )
  return { rows, tiles, ready: loaded.ready, reload }
}

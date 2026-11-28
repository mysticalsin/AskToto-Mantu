import { useRef, useState } from 'react'
import { ChevronRight, Plug } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import type { McpConnectionKind } from '@shared/mcp-connections'
import { useSourceToggles } from '../useSourceToggles'
import { CatalogSheet } from './CatalogSheet'
import { CompanyBrainConnectionSlot } from './CompanyBrainConnectionSlot'
import { ConnectionRow } from './ConnectionRow'
import type { ConnectionRowModel } from './connections-view-model'
import { DustConnectionRow } from './DustConnectionRow'
import { useConnections } from './use-connections'

function dustSignOutUnavailable(): Promise<void> {
  return Promise.reject(new Error('Dust sign-out is unavailable.'))
}

function builtinKind(id: string): McpConnectionKind | null {
  if (id === 'bidstack' || id === 'clickup' || id === 'plane') return id
  return null
}

/**
 * Settings → Connections. One list of every connection, and Add opens the catalog sheet.
 * Scope writes the existing research-tool and live-coach source fields. It never turns the coach on.
 */
export function ConnectionsTab({
  settings,
  patch,
  clearKey = dustSignOutUnavailable,
  refresh = async () => {}
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void | Promise<PublicSettings>
  clearKey?: (provider: 'dust') => Promise<void>
  refresh?: () => Promise<unknown> | void
}): JSX.Element {
  const { rows, tiles, ready, reload } = useConnections(settings)
  const toggles = useSourceToggles({ saved: settings.liveCoachSources ?? {} })
  const addButton = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [highlight, setHighlight] = useState<string | null>(null)

  const onAsk = (row: ConnectionRowModel, on: boolean): void => {
    if (!row.ask || row.ask.disabled) return
    const tools = on ? row.researchableTools : []
    void Promise.resolve(window.toto.customMcp.setResearchTools(row.id, tools)).then(
      () => reload(),
      () => reload()
    )
  }

  const onCoach = (row: ConnectionRowModel, on: boolean): void => {
    if (!row.coach || row.coach.disabled || !row.coachSourceId) return
    if (settings.liveCoach !== true) return
    toggles.setSource(row.coachSourceId, on, (merged) => patch({ liveCoachSources: merged }))
  }

  const onRemove = (row: ConnectionRowModel): void => {
    if (!row.removable) return
    const kind = builtinKind(row.id)
    const done =
      row.kind === 'custom'
        ? window.toto.customMcp.remove(row.id)
        : row.kind === 'builtin' && kind
          ? window.toto.mcpDisconnect({ connectionId: kind })
          : row.kind === 'm365'
            ? window.toto.m365.disconnect()
            : Promise.resolve()
    void Promise.resolve(done).then(
      () => reload(),
      () => reload()
    )
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <h2 className="min-w-0 flex-1 text-[15px] font-medium text-[color:var(--cl-foreground)]">Connections</h2>
        <button
          ref={addButton}
          type="button"
          className="no-drag cl-focus rounded-[8px] px-2 py-1 text-[12px] text-[color:var(--cl-primary)]"
          onClick={() => setOpen(true)}
        >
          Add
        </button>
      </div>
      <div className="flex flex-col">
        <div className="flex flex-col gap-2 py-2" data-connection-id="dust">
          <span className="text-[13px] font-medium text-[color:var(--cl-foreground)]">Dust</span>
          <DustConnectionRow settings={settings} patch={patch} clearKey={clearKey} refresh={refresh} />
        </div>
        <CompanyBrainConnectionSlot />
        {ready && rows.length === 0 && (
          <p className="text-[12px] text-[color:var(--cl-muted-foreground)]">No other connections yet.</p>
        )}
        {rows.map((row) => (
          <ConnectionRow
            key={row.id}
            row={row}
            coachOn={row.coachSourceId ? toggles.isOn(row.coachSourceId) : false}
            onAsk={(on) => onAsk(row, on)}
            onCoach={(on) => onCoach(row, on)}
            onRemove={() => onRemove(row)}
            detailsOpen={highlight === row.id}
          />
        ))}
      </div>
      <CatalogSheet
        open={open}
        onClose={() => {
          setOpen(false)
          reload()
        }}
        addButton={addButton}
        tiles={tiles}
        settings={settings}
        patch={patch}
        onOpenRow={(rowId) => {
          setHighlight(rowId)
          setOpen(false)
          reload()
        }}
      />
    </div>
  )
}

/** One row on Brain and Coach that opens this tab. No connection control of its own. */
export function ConnectionsLinkRow({ onOpen }: { onOpen?: () => void }): JSX.Element {
  return (
    <button
      type="button"
      data-connections-link=""
      className="no-drag cl-focus flex w-full items-center gap-2 rounded-[10px] px-1 py-2 text-left"
      disabled={!onOpen}
      onClick={onOpen}
    >
      <Plug size={16} aria-hidden="true" className="text-[color:var(--cl-primary)]" />
      <span className="min-w-0 flex-1 text-[13px] font-medium text-[color:var(--cl-foreground)]">Connections</span>
      <ChevronRight size={16} aria-hidden="true" className="text-[color:var(--cl-muted-foreground)]" />
    </button>
  )
}

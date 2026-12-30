/**
 * The one Settings place for data connections. Model sign-in stays on the AI tab.
 * A local program is an argument list the owner confirms. This file never starts one.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Database, Link2, PlugZap, Puzzle, Server } from 'lucide-react'
import { HUBSPOT_MCP_ENDPOINT, lastSyncLabel } from '@shared/brain-connectors'
import type { PublicSettings } from '@shared/ipc'
import { afterDisconnect, type McpConnection } from '@shared/mcp-connections'
import { Section } from '../../ui/Section'
import { ctl } from '../../ui/ctl'
import { CONNECTOR_TABS, type ConnectorTab, defaultConnectorTab, nextConnectorTab } from './custom-connectors'
import { CustomMcpSection } from './CustomMcpSection'
import { PipedreamConnectionCard } from './PipedreamConnectionCard'
import { McpConnectionCard, activePillStyle, primaryBtnStyle } from './ProductConnections'

const FAILED = 'Could not connect. Try again.'
const secondary = [
  'no-drag cl-focus flex items-center gap-1.5 rounded-[8px] border border-[var(--cl-input)]',
  'bg-white/[0.04] px-3 py-1.5 text-[12px] text-[color:var(--cl-foreground)]',
  'hover:bg-white/[0.08] disabled:opacity-50'
].join(' ')

function safeError(error: unknown, token: string): string {
  const text = typeof error === 'string' ? error : FAILED
  if (token && text.includes(token)) return FAILED
  return text || FAILED
}

function field(label: string, value: string, set: (next: string) => void, type = 'text'): JSX.Element {
  return (
    <label className="flex flex-col gap-1 text-[11px] font-medium text-[color:var(--cl-muted-foreground)]">
      {label}
      <input
        className={'w-full ' + ctl}
        type={type}
        autoComplete="off"
        value={value}
        onChange={(event) => set(event.target.value)}
      />
    </label>
  )
}

export function OdooConnectionCard({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  const conn = settings.mcpConnections.find((row) => row.id === 'odoo')
  const [mode, setMode] = useState<'mcp' | 'jsonrpc'>(conn?.odooDatabase ? 'jsonrpc' : 'mcp')
  const [baseUrl, setBaseUrl] = useState(conn?.endpointUrl || '')
  const [database, setDatabase] = useState(conn?.odooDatabase || '')
  const [login, setLogin] = useState(conn?.odooLogin || '')
  const [apiKey, setApiKey] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [connectingPlugAndPlay, setConnectingPlugAndPlay] = useState(false)
  const connected = conn?.connected === true
  const toolCount = conn?.tools?.length ?? 0
  const connectedViaOAuth =
    connected && /^https:\/\/(?:remote\.)?mcp\.pipedream\.net(?:\/|$)/i.test(conn?.endpointUrl || '')

  const connectOneClick = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setConnectingPlugAndPlay(true)
    setError(null)
    try {
      const result = await window.toto.pipedreamConnectApp({ appSlug: 'odoo' })
      if (!result?.ok) {
        setError(safeError(result?.error, ''))
        return
      }
      const nextTools = (result.tools ?? []).filter((name) => name.toLowerCase().includes('odoo'))
      const odooEntry = {
        id: 'odoo',
        kind: 'odoo' as const,
        label: 'Odoo',
        endpointUrl: result.connection?.endpointUrl || 'https://mcp.pipedream.net/v2',
        connected: true,
        tools: nextTools.length > 0 ? nextTools : (result.tools ?? []),
        extraHeaders: { 'x-pd-app-slug': 'odoo' },
        pipedreamApps: ['odoo'],
        lastSyncAt: Date.now()
      }
      const updated = [
        ...settings.mcpConnections.filter((row) => row.id !== 'odoo' && row.id !== 'pipedream'),
        ...(result.connection ? [result.connection] : []),
        odooEntry
      ]
      await patch({ mcpConnections: updated })
    } catch {
      setError(FAILED)
    } finally {
      setConnectingPlugAndPlay(false)
      setBusy(false)
    }
  }

  const cancelOneClick = (): void => {
    void window.toto.pipedreamCancelConnect?.()
    setConnectingPlugAndPlay(false)
    setBusy(false)
  }

  const connectManual = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      if (mode === 'mcp') {
        const result = await window.toto.mcpSaveConnection({
          connectionId: 'odoo',
          label: 'Odoo',
          endpointUrl: baseUrl.trim(),
          apiKey: apiKey.trim(),
          extraHeaders: {}
        })
        if (!result?.ok) {
          setError(safeError(result?.error, apiKey.trim()))
          return
        }
        setApiKey('')
        await patch({
          mcpConnections: [
            ...settings.mcpConnections.filter((row) => row.id !== 'odoo'),
            {
              id: 'odoo',
              kind: 'odoo',
              label: 'Odoo',
              endpointUrl: baseUrl.trim(),
              connected: true,
              tools: result.tools ?? [],
              extraHeaders: {},
              lastSyncAt: Date.now()
            }
          ]
        })
        return
      }
      const result = await window.toto.brainOdooConnect({
        baseUrl: baseUrl.trim(),
        database: database.trim(),
        login: login.trim(),
        apiKey: apiKey.trim()
      })
      if (!result?.ok) {
        setError(safeError(result?.error, apiKey.trim()))
        return
      }
      setApiKey('')
      await patch({
        mcpConnections: [
          ...settings.mcpConnections.filter((row) => row.id !== 'odoo'),
          {
            id: 'odoo',
            kind: 'odoo',
            label: 'Odoo',
            endpointUrl: baseUrl.trim(),
            connected: true,
            tools: result.tools ?? [],
            extraHeaders: {},
            odooDatabase: database.trim(),
            odooLogin: login.trim(),
            lastSyncAt: result.lastSyncAt ?? Date.now()
          }
        ]
      })
    } catch {
      setError(FAILED)
    } finally {
      setBusy(false)
    }
  }

  const disconnectOdoo = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      if (connectedViaOAuth) {
        await window.toto.pipedreamDisconnectApp({ appSlug: 'odoo' }).catch(() => undefined)
      }
      const result = await window.toto.mcpDisconnect({ connectionId: 'odoo' })
      if (!result?.ok) setError(safeError(result?.error, apiKey))
      await patch({
        mcpConnections: settings.mcpConnections.map((row) =>
          row.id === 'odoo' ? { ...row, connected: false, tools: [] } : row
        )
      })
    } catch {
      setError(FAILED)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      data-connection-row="odoo"
      className="flex flex-col gap-2.5 rounded-[10px] border border-[var(--cl-border)] p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[12px] font-medium text-[color:var(--cl-foreground)]">
            <Database size={12} aria-hidden />
            Odoo
          </div>
          <p className="text-[11px] text-[color:var(--cl-muted-foreground)]">
            One-click MCP connection to Odoo CRM. Post-call push appears automatically once connected.
          </p>
          <p className="text-[11px] text-[color:var(--cl-muted-foreground)]">
            {lastSyncLabel(conn?.lastSyncAt)}
            {connected && toolCount > 0 ? ` · ${toolCount} tool${toolCount === 1 ? '' : 's'}` : ''}
          </p>
        </div>
        {connected ? <span className={activePillStyle}>Connected</span> : null}
      </div>
      {connected ? (
        <div className="flex flex-wrap items-center gap-2">
          {connectedViaOAuth ? (
            <button
              type="button"
              className={secondary}
              disabled={busy}
              onClick={() => void window.toto.pipedreamOpenAccount({ appSlug: 'odoo' })}
            >
              Manage Odoo account
            </button>
          ) : null}
          <button type="button" className={secondary} disabled={busy} onClick={() => void disconnectOdoo()}>
            Disconnect
          </button>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={primaryBtnStyle} disabled={busy} onClick={() => void connectOneClick()}>
              <PlugZap size={13} aria-hidden />
              {connectingPlugAndPlay ? 'Connecting to Odoo…' : 'Connect Odoo'}
            </button>
            {connectingPlugAndPlay ? (
              <button type="button" className={secondary} onClick={cancelOneClick}>
                Cancel
              </button>
            ) : null}
          </div>
          {connectingPlugAndPlay ? (
            <p className="text-[11px] text-[color:var(--cl-muted-foreground)]">
              Finish signing in to Odoo in your browser. Métis connects automatically once approved.
            </p>
          ) : null}
          <details className="pt-1 text-[11px] text-[color:var(--cl-muted-foreground)]">
            <summary className="no-drag cl-focus w-fit cursor-pointer select-none text-[11px] font-medium text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]">
              Advanced: Custom MCP URL or JSON-RPC
            </summary>
            <div className="mt-2 flex flex-col gap-2 rounded-[8px] border border-[var(--cl-border)]/70 bg-white/[0.02] p-2.5">
              <div className="flex items-center gap-1" role="group" aria-label="Odoo connection mode">
                <button
                  type="button"
                  onClick={() => setMode('mcp')}
                  className={mode === 'mcp' ? primaryBtnStyle : secondary}
                >
                  MCP Server
                </button>
                <button
                  type="button"
                  onClick={() => setMode('jsonrpc')}
                  className={mode === 'jsonrpc' ? primaryBtnStyle : secondary}
                >
                  JSON-RPC API
                </button>
              </div>
              {field(mode === 'mcp' ? 'Odoo MCP endpoint URL (https://…)' : 'Server URL', baseUrl, setBaseUrl)}
              {mode === 'jsonrpc' ? (
                <>
                  {field('Database', database, setDatabase)}
                  {field('Login', login, setLogin)}
                </>
              ) : null}
              {field('API key', apiKey, setApiKey, 'password')}
              <button type="button" className={primaryBtnStyle} disabled={busy} onClick={() => void connectManual()}>
                {busy && !connectingPlugAndPlay ? 'Connecting…' : 'Connect'}
              </button>
            </div>
          </details>
        </div>
      )}
      {error ? (
        <p role="alert" className="text-[11px] text-[color:var(--cl-destructive)]">
          {error}
        </p>
      ) : null}
    </div>
  )
}

export function CustomConnectionCard({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  const saved = settings.mcpConnections.filter((row) => row.kind === 'custom')
  const [label, setLabel] = useState('')
  const [endpointUrl, setEndpointUrl] = useState('')
  const [authHeaderName, setAuthHeaderName] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [advanced, setAdvanced] = useState(false)
  const [command, setCommand] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Set while the company decides which tool servers run: then nobody adds their own here. Main refuses them as well.
  const [rule, setRule] = useState<string | null>(null)
  useEffect(() => {
    void window.toto.customMcp.catalog().then(
      (reply) => setRule((reply.ok && reply.ownServersRule) || null),
      () => undefined
    )
  }, [])

  const submit = async (
    payload: Parameters<typeof window.toto.brainCustomConnect>[0],
    token: string
  ): Promise<boolean> => {
    if (busy) return false
    setBusy(true)
    setError(null)
    try {
      const result = await window.toto.brainCustomConnect(payload)
      if (!result?.ok || !result.connections) {
        setError(safeError(result?.error, token))
        return false
      }
      await patch({ mcpConnections: result.connections })
      return true
    } catch {
      setError(FAILED)
      return false
    } finally {
      setBusy(false)
    }
  }

  const connect = async (): Promise<void> => {
    const commandArgv = command
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    const token = apiKey.trim()
    const ok = await submit(
      {
        label: label.trim(),
        endpointUrl: endpointUrl.trim(),
        apiKey: token,
        authHeaderName: authHeaderName.trim(),
        commandArgv,
        commandConfirmed: advanced
      },
      token
    )
    if (ok) {
      setApiKey('')
      setCommand('')
    }
  }

  // A saved program was confirmed when it was added. Main uses its saved label and argument list.
  const reconnect = (row: { id: string; label: string; commandArgv?: string[] }): Promise<boolean> =>
    submit(
      {
        label: row.label,
        endpointUrl: '',
        apiKey: '',
        authHeaderName: '',
        commandArgv: [],
        commandConfirmed: true,
        connectionId: row.id
      },
      ''
    )

  // A row that is off can go. Without that it would count towards the limit of saved connections for good.
  const disconnectCustom = async (row: McpConnection): Promise<void> => {
    const done = { connectionId: row.id, remove: !row.connected }
    setError(null)
    try {
      const reply = await window.toto.mcpDisconnect(done)
      if (!reply.ok) setError(reply.error ?? FAILED)
      await patch({ mcpConnections: afterDisconnect(settings.mcpConnections, done) })
    } catch {
      setError(FAILED)
    }
  }

  return (
    <div
      data-connection-row="custom"
      className="flex flex-col gap-2 rounded-[10px] border border-[var(--cl-border)] p-3"
    >
      <div className="flex items-center gap-1.5 text-[12px] font-medium text-[color:var(--cl-foreground)]">
        <Server size={12} aria-hidden />
        Add custom MCP
      </div>
      <p className="text-[11px] text-[color:var(--cl-muted-foreground)]">
        {rule
          ? `Your organisation decides which tool servers can be used, so you cannot add your own. (rule: ${rule})`
          : 'Gives the coach whatever that server can search. HTTPS only. The token stays on this computer.'}
      </p>
      {saved.map((row) => (
        <div key={row.id} data-connection-id={row.id} className="flex items-center justify-between gap-2 text-[11px]">
          <span>
            {row.label} · {rule ? 'Blocked by your organisation' : row.connected ? 'Connected' : 'Disconnected'} ·{' '}
            {lastSyncLabel(row.lastSyncAt)}
          </span>
          <span className="flex shrink-0 gap-2">
            <button
              type="button"
              className={secondary}
              disabled={busy && !row.connected}
              onClick={() => void disconnectCustom(row)}
            >
              {row.connected ? 'Disconnect' : 'Remove'}
            </button>
            {!row.connected && !rule && (row.commandArgv?.length ?? 0) > 0 ? (
              <button
                type="button"
                data-connect-row={row.id}
                className={secondary}
                disabled={busy}
                onClick={() => void reconnect(row)}
              >
                Connect
              </button>
            ) : null}
          </span>
        </div>
      ))}
      {rule ? null : (
        <>
          {field('Name', label, setLabel)}
          {field('Server URL', endpointUrl, setEndpointUrl)}
          {field('Auth header name (optional)', authHeaderName, setAuthHeaderName)}
          {field('Token (optional)', apiKey, setApiKey, 'password')}
          <label className="flex items-center gap-2 text-[11px] text-[color:var(--cl-foreground)]">
            <input type="checkbox" checked={advanced} onChange={(event) => setAdvanced(event.target.checked)} />
            Advanced: I confirm this local program. It starts when I connect, not when the app opens.
          </label>
          {advanced ? (
            <textarea
              className={'min-h-[64px] w-full ' + ctl}
              placeholder={'One argument per line\nnode\nserver.mjs'}
              value={command}
              onChange={(event) => setCommand(event.target.value)}
            />
          ) : null}
          <button type="button" className={primaryBtnStyle} disabled={busy} onClick={() => void connect()}>
            {busy ? 'Connecting…' : 'Connect'}
          </button>
        </>
      )}
      {error ? (
        <p role="alert" className="text-[11px] text-[color:var(--cl-destructive)]">
          {error}
        </p>
      ) : null}
    </div>
  )
}

const CONNECTOR_TAB_LABEL: Record<ConnectorTab, string> = {
  pipedream: 'Pipedream · 3,000+ apps',
  custom: 'Custom MCP server'
}
const CONNECTOR_TAB_ICON: Record<ConnectorTab, typeof PlugZap> = { pipedream: PlugZap, custom: Server }

function connectorTabStyle(active: boolean): string {
  return [
    'no-drag cl-focus flex flex-1 items-center justify-center gap-1.5 rounded-full px-3 py-1 text-[12px] font-medium',
    'transition-colors',
    active
      ? 'bg-[var(--cl-primary-soft)] text-[color:var(--color-accent-text)]'
      : 'text-[color:var(--cl-muted-foreground)] hover:bg-white/[0.05] hover:text-[color:var(--cl-foreground)]'
  ].join(' ')
}

/**
 * Pipedream and custom MCP servers in one card. Both panels stay mounted (the inactive one is hidden) so a
 * half-typed form or a running test keeps its state when the owner switches tabs.
 */
export function CustomConnectorsCard({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  const [tab, setTab] = useState<ConnectorTab>(() => defaultConnectorTab(settings))
  const baseId = useId()
  const tabRefs = useRef<Partial<Record<ConnectorTab, HTMLButtonElement | null>>>({})
  const tabId = (id: ConnectorTab): string => `${baseId}-tab-${id}`
  const panelId = (id: ConnectorTab): string => `${baseId}-panel-${id}`

  const onTabKeyDown = (
    from: ConnectorTab,
    event: Pick<KeyboardEvent<HTMLButtonElement>, 'key' | 'preventDefault'>
  ): void => {
    const next = nextConnectorTab(from, event.key)
    if (!next) return
    event.preventDefault()
    setTab(next)
    tabRefs.current[next]?.focus()
  }

  return (
    <div
      data-connector-group="custom-connectors"
      className="flex flex-col gap-3 rounded-[10px] border border-[var(--cl-border)] p-3"
    >
      <div className="flex items-center gap-1.5 text-[12px] font-medium text-[color:var(--cl-foreground)]">
        <Puzzle size={12} aria-hidden />
        Custom connectors
      </div>
      <div
        role="tablist"
        aria-label="Custom connector type"
        className="flex gap-1 rounded-full border border-[var(--cl-border)] bg-white/[0.02] p-0.5"
      >
        {CONNECTOR_TABS.map((id) => {
          const Icon = CONNECTOR_TAB_ICON[id]
          const active = tab === id
          return (
            <button
              key={id}
              ref={(el) => {
                tabRefs.current[id] = el
              }}
              type="button"
              role="tab"
              id={tabId(id)}
              aria-selected={active}
              aria-controls={panelId(id)}
              tabIndex={active ? 0 : -1}
              className={connectorTabStyle(active)}
              onClick={() => setTab(id)}
              onKeyDown={(event) => onTabKeyDown(id, event)}
            >
              <Icon size={12} aria-hidden />
              {CONNECTOR_TAB_LABEL[id]}
            </button>
          )
        })}
      </div>
      <div
        role="tabpanel"
        id={panelId('pipedream')}
        aria-labelledby={tabId('pipedream')}
        data-connector-panel="pipedream"
        data-connection-row="pipedream"
        hidden={tab !== 'pipedream'}
      >
        <PipedreamConnectionCard settings={settings} patch={patch} />
      </div>
      <div
        role="tabpanel"
        id={panelId('custom')}
        aria-labelledby={tabId('custom')}
        data-connector-panel="custom"
        hidden={tab !== 'custom'}
      >
        <div className="flex flex-col gap-3">
          <CustomConnectionCard settings={settings} patch={patch} />
          <CustomMcpSection embedded />
        </div>
      </div>
    </div>
  )
}

export function BrainConnectionsSection({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  return (
    <Section title="Connections" icon={Link2}>
      <div className="flex flex-col gap-3">
        <div data-connection-row="bidstack">
          <McpConnectionCard
            settings={settings}
            patch={patch}
            kind="bidstack"
            defaultLabel="Polo Pre-Sales"
            title="Polo Pre-Sales · your CRM"
            desc="Sends meeting recaps. Nothing sends itself."
            endpointPlaceholder="http://localhost:4001/mcp"
            apiKeyHint="Bearer token from Polo Pre-Sales"
          />
        </div>
        <OdooConnectionCard settings={settings} patch={patch} />
        <div data-connection-row="hubspot">
          <McpConnectionCard
            settings={settings}
            patch={patch}
            kind="hubspot"
            defaultLabel="HubSpot"
            title="HubSpot"
            desc="Gives the coach companies, contacts, deals and notes. Read only."
            endpointPlaceholder="https://mcp.hubspot.com/mcp"
            apiKeyHint="Private app token, read-only CRM scopes"
            lockedEndpoint={HUBSPOT_MCP_ENDPOINT}
          />
        </div>
        <div data-connection-row="spotlight-ref">
          <McpConnectionCard
            settings={settings}
            patch={patch}
            kind="spotlight-ref"
            defaultLabel="Spotlight Ref"
            title="Spotlight Ref"
            desc="Gives the coach your reference projects. You provide the endpoint."
            endpointPlaceholder="https://your-server.example/mcp"
            apiKeyHint="Token from the owner of this server"
            needsEndpoint
          />
        </div>
        <CustomConnectorsCard settings={settings} patch={patch} />
      </div>
    </Section>
  )
}

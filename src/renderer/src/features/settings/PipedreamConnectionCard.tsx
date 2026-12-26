/**
 * Pipedream MCP 1-click plug-and-play connector card for Settings > AI & Connections > Connections.
 * Clicking any app tile signs in to Pipedream MCP via OAuth 2.1 + PKCE and links that app account
 * in the browser. Advanced manual token and enterprise endpoint settings stay tucked in a closed disclosure.
 */
import { useId, useMemo, useRef, useState } from 'react'
import { AlertCircle, Check, CircleCheck, ExternalLink, PlugZap, Search, X } from 'lucide-react'
import { lastSyncLabel, mcpEndpointError, redactConnectorToken } from '@shared/brain-connectors'
import type { McpConnection, PublicSettings } from '@shared/ipc'
import {
  PIPEDREAM_CURATED_APPS,
  PIPEDREAM_MAX_APPS,
  PIPEDREAM_MCP_ENDPOINT,
  buildPipedreamExtraHeaders,
  filterPipedreamApps,
  normalizePipedreamAppSlug,
  pipedreamAppDisplayName,
  prioritizePipedreamTools
} from '@shared/pipedream-apps'
import { InlineOrb } from '../../components/AgentStatus'
import { ctl } from '../../ui/ctl'
import { activePillStyle, primaryBtnStyle } from './ProductConnections'
import { errorText, hasOkFlag, readMcp, runExclusive, toolNames } from './mcp-card-result'

const FAILED_CONNECT = 'Could not connect this Pipedream app. Try again.'
const FAILED_OPEN_ACCOUNT = 'Could not open Pipedream in your browser.'
const FAILED_DISCONNECT_APP = 'Could not disconnect this app. Try again.'
const FAILED_TEST = 'Could not reach Pipedream MCP. Check the URL and token.'
const FAILED_SAVE = 'Could not save the Pipedream connection. Try again.'
const FAILED_DISCONNECT = 'Could not disconnect Pipedream. Try again.'

const secondaryBtn =
  'no-drag cl-focus focus-ring inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--cl-input)] bg-white/[0.04] px-2.5 py-1.5 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.08] disabled:opacity-50'
const subtleActionBtn =
  'no-drag cl-focus focus-ring inline-flex items-center gap-1 rounded-[6px] px-1.5 py-0.5 text-[11px] text-[color:var(--cl-muted-foreground)] hover:bg-white/[0.08] hover:text-[color:var(--cl-foreground)] disabled:opacity-50'
const tileConnected = 'border-[var(--cl-primary)] bg-[var(--cl-primary-soft)]/50 text-[color:var(--cl-foreground)]'
const tileIdle =
  'border-[var(--cl-border)] bg-white/[0.02] text-[color:var(--cl-muted-foreground)] hover:border-[var(--cl-input)] hover:text-[color:var(--cl-foreground)]'

const CURATED_SLUGS = new Set(PIPEDREAM_CURATED_APPS.map((app) => app.slug))

interface AdvancedState {
  phase: 'idle' | 'testing' | 'tested' | 'saving' | 'error'
  error: string | null
  tools: string[] | null
}

const safeCardError = (raw: unknown, fallback: string, token = ''): string =>
  redactConnectorToken(errorText(raw, fallback), token)

export function PipedreamConnectionCard({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  const propConn = settings.mcpConnections.find((row) => row.id === 'pipedream')
  const [optimistic, setOptimistic] = useState<{ base: McpConnection | undefined; value: McpConnection } | null>(null)
  const conn = optimistic && optimistic.base === propConn ? optimistic.value : propConn
  const connected = conn?.connected === true
  const connectedApps = conn?.pipedreamApps ?? []

  const [appQuery, setAppQuery] = useState('')
  const [connectingSlug, setConnectingSlug] = useState<string | null>(null)
  const [disconnectingSlug, setDisconnectingSlug] = useState<string | null>(null)
  const [disconnectingAll, setDisconnectingAll] = useState(false)
  const [cardError, setCardError] = useState<string | null>(null)

  const [endpointUrl, setEndpointUrl] = useState(conn?.endpointUrl || PIPEDREAM_MCP_ENDPOINT)
  const [apiKey, setApiKey] = useState('')
  const [projectId, setProjectId] = useState(conn?.extraHeaders?.['x-pd-project-id'] || '')
  const [environment, setEnvironment] = useState(conn?.extraHeaders?.['x-pd-environment'] || '')
  const [externalUserId, setExternalUserId] = useState(conn?.extraHeaders?.['x-pd-external-user-id'] || '')
  const [advState, setAdvState] = useState<AdvancedState>({ phase: 'idle', error: null, tools: null })

  const connectAttempt = useRef(0)
  const testAttempt = useRef(0)
  const held = useRef(false)
  const endpointId = useId()
  const keyId = useId()

  const connectedSet = useMemo(() => new Set(connectedApps), [connectedApps])
  const filteredCurated = useMemo(() => filterPipedreamApps(appQuery), [appQuery])
  const customConnectedApps = useMemo(() => {
    const needle = appQuery.trim().toLowerCase()
    return connectedApps
      .filter((slug) => !CURATED_SLUGS.has(slug))
      .map((slug) => ({
        slug,
        name: pipedreamAppDisplayName(slug),
        category: 'Custom' as const,
        hint: `Connected Pipedream app (${slug})`
      }))
      .filter((app) => !needle || app.name.toLowerCase().includes(needle) || app.slug.toLowerCase().includes(needle))
  }, [connectedApps, appQuery])

  const customQuerySlug = useMemo(() => {
    const trimmed = appQuery.trim()
    if (!trimmed) return null
    const slug = normalizePipedreamAppSlug(trimmed)
    if (!slug) return null
    if (CURATED_SLUGS.has(slug) || connectedSet.has(slug)) return null
    return slug
  }, [appQuery, connectedSet])

  const previewTools = useMemo(
    () => (advState.tools ? prioritizePipedreamTools(advState.tools, connectedApps) : []),
    [advState.tools, connectedApps]
  )
  const matchedPreviewCount = useMemo(() => previewTools.filter((t) => t.matched).length, [previewTools])

  const applyConnection = async (nextConn: McpConnection): Promise<void> => {
    setOptimistic({ base: propConn, value: nextConn })
    await patch({
      mcpConnections: [...settings.mcpConnections.filter((row) => row.id !== 'pipedream'), nextConn]
    })
  }

  const connectApp = async (slug: string): Promise<void> => {
    if (connectingSlug || disconnectingAll) return
    if (!connectedSet.has(slug) && connectedApps.length >= PIPEDREAM_MAX_APPS) {
      setCardError(`You can connect up to ${PIPEDREAM_MAX_APPS} apps at once.`)
      return
    }
    const attempt = ++connectAttempt.current
    setCardError(null)
    setConnectingSlug(slug)
    try {
      const raw = await readMcp(() => window.toto.pipedreamConnectApp({ appSlug: slug }))
      if (connectAttempt.current !== attempt) return
      if (!raw || typeof raw.ok !== 'boolean' || !raw.ok) {
        setCardError(safeCardError(raw?.error, FAILED_CONNECT))
        return
      }
      const nextConn: McpConnection = raw.connection ?? {
        id: 'pipedream',
        kind: 'pipedream',
        label: 'Pipedream',
        endpointUrl: conn?.endpointUrl || PIPEDREAM_MCP_ENDPOINT,
        connected: true,
        tools: toolNames(raw.tools),
        extraHeaders: buildPipedreamExtraHeaders({
          projectId,
          environment,
          externalUserId,
          apps: connectedSet.has(slug) ? connectedApps : [...connectedApps, slug]
        }),
        pipedreamApps: connectedSet.has(slug) ? connectedApps : [...connectedApps, slug],
        lastSyncAt: Date.now()
      }
      await applyConnection(nextConn)
      if (!CURATED_SLUGS.has(slug)) setAppQuery('')
    } catch {
      if (connectAttempt.current === attempt) {
        setCardError('Connected, but the screen could not update. Try again.')
      }
    } finally {
      if (connectAttempt.current === attempt) setConnectingSlug(null)
    }
  }

  const cancelConnect = async (): Promise<void> => {
    connectAttempt.current += 1
    setConnectingSlug(null)
    try {
      await window.toto.pipedreamCancelConnect?.()
    } catch {
      // Best-effort cancel.
    }
  }

  const openAccount = async (slug?: string): Promise<void> => {
    setCardError(null)
    const raw = await readMcp(() => window.toto.pipedreamOpenAccount(slug ? { appSlug: slug } : {}))
    const result = hasOkFlag(raw) ? raw : undefined
    if (!result || !result.ok) {
      setCardError(safeCardError(result?.error, FAILED_OPEN_ACCOUNT))
    }
  }

  const disconnectApp = async (slug: string): Promise<void> => {
    if (connectingSlug || disconnectingSlug || disconnectingAll) return
    setCardError(null)
    setDisconnectingSlug(slug)
    try {
      const raw = await readMcp(() => window.toto.pipedreamDisconnectApp({ appSlug: slug }))
      if (!raw || typeof raw.ok !== 'boolean' || !raw.ok) {
        setCardError(safeCardError(raw?.error, FAILED_DISCONNECT_APP))
        return
      }
      const nextApps = connectedApps.filter((item) => item !== slug)
      const nextConn: McpConnection = raw.connection ?? {
        ...(conn ?? {
          id: 'pipedream',
          kind: 'pipedream',
          label: 'Pipedream',
          endpointUrl: PIPEDREAM_MCP_ENDPOINT,
          connected: true,
          tools: [],
          extraHeaders: {}
        }),
        pipedreamApps: nextApps,
        extraHeaders: buildPipedreamExtraHeaders({
          projectId: conn?.extraHeaders?.['x-pd-project-id'],
          environment: conn?.extraHeaders?.['x-pd-environment'],
          externalUserId: conn?.extraHeaders?.['x-pd-external-user-id'],
          apps: nextApps
        }),
        lastSyncAt: Date.now()
      }
      await applyConnection(nextConn)
    } catch {
      setCardError('Disconnected app, but the screen could not update.')
    } finally {
      setDisconnectingSlug(null)
    }
  }

  const disconnectAll = (): Promise<void> =>
    runExclusive(held, testAttempt, async () => {
      connectAttempt.current += 1
      setConnectingSlug(null)
      setDisconnectingAll(true)
      setCardError(null)
      try {
        const result = await window.toto.mcpDisconnect({ connectionId: 'pipedream' }).catch(() => undefined)
        if (!result || typeof result.ok !== 'boolean') {
          setCardError(FAILED_DISCONNECT)
          return
        }
        const nextConn: McpConnection = {
          ...(conn ?? {
            id: 'pipedream',
            kind: 'pipedream',
            label: 'Pipedream',
            endpointUrl: PIPEDREAM_MCP_ENDPOINT,
            connected: false,
            tools: [],
            extraHeaders: {}
          }),
          connected: false,
          tools: []
        }
        try {
          await applyConnection(nextConn)
        } catch {
          setCardError('Disconnected, but the screen could not update.')
          return
        }
        setApiKey('')
        if (!result.ok) {
          setCardError(safeCardError(result.error, FAILED_DISCONNECT))
          return
        }
        setAdvState({ phase: 'idle', error: null, tools: null })
      } finally {
        setDisconnectingAll(false)
      }
    })

  const buildAdvancedHeaders = (): Record<string, string> =>
    buildPipedreamExtraHeaders({ projectId, environment, externalUserId, apps: connectedApps })

  const readValidatedManualInputs = (): { url: string; token: string } | null => {
    const url = endpointUrl.trim() || PIPEDREAM_MCP_ENDPOINT
    const urlErr = mcpEndpointError('pipedream', url)
    if (urlErr) {
      setAdvState({ phase: 'error', error: urlErr, tools: null })
      return null
    }
    const token = apiKey.trim()
    if (!token) {
      setAdvState({ phase: 'error', error: 'Enter your Pipedream API key or bearer token.', tools: null })
      return null
    }
    return { url, token }
  }

  const testManualConnection = async (): Promise<void> => {
    if (held.current) return
    const creds = readValidatedManualInputs()
    if (!creds) return
    const attempt = ++testAttempt.current
    setAdvState({ phase: 'testing', error: null, tools: null })
    const raw = await readMcp(() =>
      window.toto.mcpTestConnection({
        connectionId: 'pipedream',
        endpointUrl: creds.url,
        apiKey: creds.token,
        extraHeaders: buildAdvancedHeaders()
      })
    )
    if (testAttempt.current !== attempt) return
    const result = hasOkFlag(raw) ? raw : undefined
    if (!result || !result.ok) {
      setAdvState({ phase: 'error', error: safeCardError(result?.error, FAILED_TEST, creds.token), tools: null })
      return
    }
    setAdvState({ phase: 'tested', error: null, tools: toolNames(result.tools) })
  }

  const saveManualConnection = (): Promise<void> =>
    runExclusive(held, testAttempt, async () => {
      const creds = readValidatedManualInputs()
      if (!creds) return
      setAdvState((prev) => ({ ...prev, phase: 'saving', error: null }))
      const headers = buildAdvancedHeaders()
      const raw = await readMcp(() =>
        window.toto.mcpSaveConnection({
          connectionId: 'pipedream',
          endpointUrl: creds.url,
          apiKey: creds.token,
          extraHeaders: headers,
          label: 'Pipedream',
          pipedreamApps: connectedApps
        })
      )
      const result = hasOkFlag(raw) ? raw : undefined
      if (!result || !result.ok) {
        setAdvState({ phase: 'error', error: safeCardError(result?.error, FAILED_SAVE, creds.token), tools: null })
        return
      }
      try {
        await applyConnection({
          id: 'pipedream',
          kind: 'pipedream',
          label: 'Pipedream',
          endpointUrl: creds.url,
          connected: true,
          tools: toolNames(result.tools),
          extraHeaders: headers,
          pipedreamApps: connectedApps,
          lastSyncAt: Date.now()
        })
      } catch {
        setAdvState({ phase: 'error', error: 'Saved, but the screen could not update. Try again.', tools: null })
        return
      }
      setApiKey('')
      setAdvState({ phase: 'idle', error: null, tools: null })
    })

  const advBusy = advState.phase === 'testing' || advState.phase === 'saving'
  const busy = Boolean(connectingSlug) || Boolean(disconnectingSlug) || disconnectingAll || advBusy
  const readyTools = conn?.tools.length ?? 0
  const displayedApps = [...customConnectedApps, ...filteredCurated]

  return (
    <div
      aria-busy={busy}
      className={[
        'flex flex-col gap-3 rounded-[10px] border p-3 transition-colors',
        connected
          ? 'border-[var(--cl-primary)] bg-[var(--cl-primary-soft)]/35'
          : 'border-[var(--cl-border)] bg-white/[0.02]'
      ].join(' ')}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex items-center gap-1.5 text-[12px] font-medium text-[color:var(--cl-foreground)]">
            <PlugZap size={13} aria-hidden className="shrink-0 text-[color:var(--color-accent-text)]" />
            <span>Pipedream</span>
          </div>
          <p className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
            Click any app to sign in and connect your account. Nothing sends itself.
          </p>
          <p className="text-[11px] text-[color:var(--cl-muted-foreground)]">
            {connected
              ? `${connectedApps.length} ${connectedApps.length === 1 ? 'app' : 'apps'} connected · ${readyTools} ${readyTools === 1 ? 'tool' : 'tools'} ready · ${lastSyncLabel(conn?.lastSyncAt)}`
              : lastSyncLabel(conn?.lastSyncAt)}
          </p>
        </div>
        {connected ? (
          <div className="flex shrink-0 items-center gap-1.5">
            <span className={activePillStyle}>
              <CircleCheck size={12} /> Connected
            </span>
            <button type="button" className={secondaryBtn} disabled={busy} onClick={() => void disconnectAll()}>
              Disconnect
            </button>
          </div>
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <div className="relative">
          <Search
            size={12}
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-[color:var(--cl-muted-foreground)]"
          />
          <input
            type="text"
            data-pipedream-filter="true"
            aria-label="Search Pipedream apps"
            placeholder="Search 3,000+ apps, e.g. Slack, Notion, Gmail, HubSpot..."
            className={'w-full pl-7 ' + ctl}
            value={appQuery}
            onChange={(event) => {
              setAppQuery(event.target.value)
              if (cardError) setCardError(null)
            }}
          />
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          {customQuerySlug ? (
            <button
              type="button"
              data-pipedream-app={customQuerySlug}
              data-pipedream-custom-connect="true"
              aria-pressed={false}
              disabled={busy && connectingSlug !== customQuerySlug}
              onClick={() => void connectApp(customQuerySlug)}
              className={`no-drag cl-focus focus-ring flex items-center justify-between gap-1.5 rounded-[8px] border px-2.5 py-2 text-left transition-colors ${tileIdle}`}
            >
              <span className="flex min-w-0 items-center gap-1.5 truncate text-[12px] font-medium text-[color:var(--cl-foreground)]">
                {connectingSlug === customQuerySlug ? (
                  <>
                    <InlineOrb kind="connecting" />
                    <span className="truncate">Connecting...</span>
                  </>
                ) : (
                  <span className="truncate">Connect "{pipedreamAppDisplayName(customQuerySlug)}"</span>
                )}
              </span>
              <span className="shrink-0 rounded-full bg-white/[0.06] px-1.5 py-0.5 text-[11px] text-[color:var(--cl-muted-foreground)]">
                App
              </span>
            </button>
          ) : null}

          {displayedApps.map((app) => {
            const isConnecting = connectingSlug === app.slug
            const isConnected = connected && connectedSet.has(app.slug)
            const isDisconnecting = disconnectingSlug === app.slug

            if (isConnecting) {
              return (
                <div
                  key={app.slug}
                  data-pipedream-app={app.slug}
                  data-pipedream-state="connecting"
                  className={`flex items-center justify-between gap-1.5 rounded-[8px] border px-2.5 py-2 ${tileConnected}`}
                >
                  <span className="flex min-w-0 items-center gap-1.5 truncate text-[12px] font-medium">
                    <InlineOrb kind="connecting" />
                    <span className="truncate">Connecting...</span>
                  </span>
                  <button type="button" className={subtleActionBtn} onClick={() => void cancelConnect()}>
                    Cancel
                  </button>
                </div>
              )
            }

            if (isConnected) {
              return (
                <div
                  key={app.slug}
                  data-pipedream-app={app.slug}
                  data-pipedream-state="connected"
                  title={app.hint}
                  className={`flex items-center justify-between gap-1.5 rounded-[8px] border px-2.5 py-2 transition-colors ${tileConnected}`}
                >
                  <span className="flex min-w-0 items-center gap-1.5 truncate text-[12px] font-medium">
                    <Check size={12} aria-hidden className="shrink-0 text-[var(--color-success)]" />
                    <span className="truncate">{app.name}</span>
                  </span>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      className={subtleActionBtn}
                      disabled={busy}
                      onClick={() => void openAccount(app.slug)}
                    >
                      Manage
                    </button>
                    <button
                      type="button"
                      aria-label={`Disconnect ${app.name}`}
                      className={subtleActionBtn}
                      disabled={busy || isDisconnecting}
                      onClick={() => void disconnectApp(app.slug)}
                    >
                      <X size={11} aria-hidden />
                    </button>
                  </div>
                </div>
              )
            }

            return (
              <button
                key={app.slug}
                type="button"
                data-pipedream-app={app.slug}
                aria-pressed={false}
                title={app.hint}
                disabled={busy}
                onClick={() => void connectApp(app.slug)}
                className={`no-drag cl-focus focus-ring flex items-center justify-between gap-1.5 rounded-[8px] border px-2.5 py-2 text-left transition-colors ${tileIdle}`}
              >
                <span className="truncate text-[12px] font-medium text-[color:var(--cl-foreground)]">{app.name}</span>
                <span className="shrink-0 rounded-full bg-white/[0.06] px-1.5 py-0.5 text-[11px] text-[color:var(--cl-muted-foreground)]">
                  {app.category}
                </span>
              </button>
            )
          })}
        </div>

        {displayedApps.length === 0 && !customQuerySlug ? (
          <p className="text-[11px] text-[color:var(--cl-muted-foreground)]">
            No app matches "{appQuery.trim()}". Use 2 to 40 lowercase letters, numbers, hyphens, or underscores.
          </p>
        ) : null}

        {cardError ? (
          <p role="alert" className="flex items-start gap-1.5 text-[11px] text-[color:var(--cl-destructive)]">
            <AlertCircle size={12} aria-hidden className="mt-0.5 shrink-0" />
            <span>{cardError}</span>
          </p>
        ) : null}
      </div>

      <details
        data-pipedream-advanced="true"
        className="rounded-[8px] border border-[var(--cl-border)] bg-white/[0.02] px-2.5 py-2"
      >
        <summary className="no-drag cl-focus focus-ring cursor-pointer list-none text-[11px] font-medium text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]">
          Advanced: manual token or enterprise endpoint
        </summary>
        <div className="mt-2.5 flex flex-col gap-2">
          <label
            htmlFor={endpointId}
            className="flex flex-col gap-1 text-[11px] font-medium text-[color:var(--cl-muted-foreground)]"
          >
            Pipedream MCP URL
            <input
              id={endpointId}
              type="url"
              autoComplete="off"
              className={'w-full ' + ctl}
              placeholder={PIPEDREAM_MCP_ENDPOINT}
              value={endpointUrl}
              onChange={(event) => setEndpointUrl(event.target.value)}
            />
          </label>

          <label
            htmlFor={keyId}
            className="flex flex-col gap-1 text-[11px] font-medium text-[color:var(--cl-muted-foreground)]"
          >
            API key or Bearer token (stored encrypted on this device)
            <input
              id={keyId}
              type="password"
              autoComplete="off"
              className={'w-full ' + ctl}
              placeholder="Paste Pipedream API key or MCP bearer token"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
            />
          </label>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <label className="flex flex-col gap-1 text-[11px] font-medium text-[color:var(--cl-muted-foreground)]">
              Project ID
              <input
                type="text"
                autoComplete="off"
                placeholder="proj_..."
                className={'w-full ' + ctl}
                value={projectId}
                onChange={(event) => setProjectId(event.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1 text-[11px] font-medium text-[color:var(--cl-muted-foreground)]">
              Environment
              <select
                className={'w-full ' + ctl}
                value={environment}
                onChange={(event) => setEnvironment(event.target.value)}
              >
                <option value="">Default</option>
                <option value="production">production</option>
                <option value="development">development</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-[11px] font-medium text-[color:var(--cl-muted-foreground)]">
              External user ID
              <input
                type="text"
                autoComplete="off"
                placeholder="Optional user id"
                className={'w-full ' + ctl}
                value={externalUserId}
                onChange={(event) => setExternalUserId(event.target.value)}
              />
            </label>
          </div>

          {advState.phase === 'tested' && advState.tools ? (
            <div className="flex flex-col gap-1 rounded-[8px] border border-[var(--cl-border)] bg-white/[0.03] px-2.5 py-2 text-[11px]">
              <div className="flex items-center gap-1.5 font-medium text-[color:var(--cl-foreground)]">
                <CircleCheck size={12} aria-hidden className="text-[var(--color-success)]" />
                <span>
                  Found {advState.tools.length} {advState.tools.length === 1 ? 'tool' : 'tools'}
                  {connectedApps.length > 0 ? ` (${matchedPreviewCount} matching your connected apps)` : ''}
                </span>
              </div>
              {previewTools.length > 0 ? (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {previewTools.slice(0, 4).map((tool) => (
                    <span
                      key={tool.name}
                      className="rounded-md bg-white/[0.05] px-1.5 py-0.5 text-[11px] text-[color:var(--cl-foreground)]"
                    >
                      {tool.label}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {advState.phase === 'error' && advState.error ? (
            <p role="alert" className="flex items-start gap-1.5 text-[11px] text-[color:var(--cl-destructive)]">
              <AlertCircle size={12} aria-hidden className="mt-0.5 shrink-0" />
              <span>{advState.error}</span>
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={secondaryBtn}
                disabled={busy}
                onClick={() => void testManualConnection()}
              >
                {advState.phase === 'testing' ? <InlineOrb kind="connecting" /> : null}
                Test
              </button>
              <button
                type="button"
                className={primaryBtnStyle}
                disabled={busy}
                onClick={() => void saveManualConnection()}
              >
                {advState.phase === 'saving' ? <InlineOrb kind="connecting" /> : null}
                Save
              </button>
            </div>
            <button type="button" className={subtleActionBtn} disabled={busy} onClick={() => void openAccount()}>
              Open Pipedream portal
              <ExternalLink size={11} aria-hidden />
            </button>
          </div>
        </div>
      </details>
    </div>
  )
}

/**
 * Pipedream Remote MCP connector card for Settings > AI & Connections > Connections.
 * Lets the user pick which third-party apps Metis can push meeting recaps and action items to.
 * Token stays encrypted in main via mcpSecrets.ts and is cleared from React state right after save.
 */
import { useId, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  ExternalLink,
  PlugZap,
  Plus,
  Search,
  X
} from 'lucide-react'
import { lastSyncLabel, mcpEndpointError, redactConnectorToken } from '@shared/brain-connectors'
import type { PublicSettings } from '@shared/ipc'
import {
  PIPEDREAM_CONNECT_URL,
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

const FAILED_TEST = 'Could not reach Pipedream MCP. Check the URL and token.'
const FAILED_SAVE = 'Could not save the Pipedream connection. Try again.'
const FAILED_DISCONNECT = 'Could not disconnect Pipedream. Try again.'

const secondaryBtn =
  'no-drag cl-focus focus-ring inline-flex items-center gap-1.5 rounded-[8px] border border-[var(--cl-input)] bg-white/[0.04] px-2.5 py-1.5 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.08] disabled:opacity-50'
const linkBtn =
  'no-drag cl-focus focus-ring inline-flex items-center gap-1 text-[11px] text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]'
const pillSelected = 'border-[var(--cl-primary)] bg-[var(--cl-primary-soft)]/50 text-[color:var(--cl-foreground)]'
const pillIdle =
  'border-[var(--cl-border)] bg-white/[0.02] text-[color:var(--cl-muted-foreground)] hover:border-[var(--cl-input)] hover:text-[color:var(--cl-foreground)]'

interface TestState {
  phase: 'idle' | 'testing' | 'tested' | 'saving' | 'disconnecting' | 'error'
  error: string | null
  tools: string[] | null
}

const safeCardError = (raw: unknown, fallback: string, token: string): string =>
  redactConnectorToken(errorText(raw, fallback), token)

export function PipedreamConnectionCard({
  settings,
  patch
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
}): JSX.Element {
  const conn = settings.mcpConnections.find((row) => row.id === 'pipedream')
  const connected = conn?.connected === true
  const [drawerOpen, setDrawerOpen] = useState(!connected)
  const [routingOpen, setRoutingOpen] = useState(
    Boolean(
      conn?.extraHeaders?.['x-pd-project-id'] ||
        conn?.extraHeaders?.['x-pd-environment'] ||
        conn?.extraHeaders?.['x-pd-external-user-id']
    )
  )
  const [selectedApps, setSelectedApps] = useState<string[]>(conn?.pipedreamApps ?? [])
  const [appQuery, setAppQuery] = useState('')
  const [customSlug, setCustomSlug] = useState('')
  const [slugError, setSlugError] = useState<string | null>(null)
  const [endpointUrl, setEndpointUrl] = useState(conn?.endpointUrl || PIPEDREAM_MCP_ENDPOINT)
  const [apiKey, setApiKey] = useState('')
  const [projectId, setProjectId] = useState(conn?.extraHeaders?.['x-pd-project-id'] || '')
  const [environment, setEnvironment] = useState(conn?.extraHeaders?.['x-pd-environment'] || '')
  const [externalUserId, setExternalUserId] = useState(conn?.extraHeaders?.['x-pd-external-user-id'] || '')
  const [testState, setTestState] = useState<TestState>({ phase: 'idle', error: null, tools: null })

  const testAttempt = useRef(0)
  const held = useRef(false)
  const endpointId = useId()
  const keyId = useId()

  const filteredApps = useMemo(() => filterPipedreamApps(appQuery), [appQuery])
  const selectedSet = useMemo(() => new Set(selectedApps), [selectedApps])
  const previewTools = useMemo(
    () => (testState.tools ? prioritizePipedreamTools(testState.tools, selectedApps) : []),
    [testState.tools, selectedApps]
  )
  const matchedPreviewCount = useMemo(() => previewTools.filter((t) => t.matched).length, [previewTools])

  const buildHeaders = (): Record<string, string> =>
    buildPipedreamExtraHeaders({ projectId, environment, externalUserId, apps: selectedApps })

  const readValidatedInputs = (): { url: string; token: string } | null => {
    const url = endpointUrl.trim() || PIPEDREAM_MCP_ENDPOINT
    const urlErr = mcpEndpointError('pipedream', url)
    if (urlErr) {
      setTestState({ phase: 'error', error: urlErr, tools: null })
      return null
    }
    const token = apiKey.trim()
    if (!token) {
      setTestState({ phase: 'error', error: 'Enter your Pipedream API key or bearer token.', tools: null })
      return null
    }
    return { url, token }
  }

  const toggleApp = (slug: string): void => {
    setSlugError(null)
    setSelectedApps((prev) => {
      if (prev.includes(slug)) return prev.filter((item) => item !== slug)
      if (prev.length >= PIPEDREAM_MAX_APPS) {
        setSlugError(`You can pick up to ${PIPEDREAM_MAX_APPS} apps at once.`)
        return prev
      }
      return [...prev, slug]
    })
  }

  const addCustomSlug = (): void => {
    const normalized = normalizePipedreamAppSlug(customSlug)
    if (!normalized) {
      setSlugError('Use 2 to 40 lowercase letters, numbers, hyphens, or underscores (for example: zendesk).')
      return
    }
    if (selectedApps.includes(normalized)) {
      setCustomSlug('')
      setSlugError(null)
      return
    }
    if (selectedApps.length >= PIPEDREAM_MAX_APPS) {
      setSlugError(`You can pick up to ${PIPEDREAM_MAX_APPS} apps at once.`)
      return
    }
    setSelectedApps((prev) => [...prev, normalized])
    setCustomSlug('')
    setSlugError(null)
  }

  const testConnection = async (): Promise<void> => {
    if (held.current) return
    const creds = readValidatedInputs()
    if (!creds) return
    const attempt = ++testAttempt.current
    setTestState({ phase: 'testing', error: null, tools: null })
    const raw = await readMcp(() =>
      window.toto.mcpTestConnection({
        connectionId: 'pipedream',
        endpointUrl: creds.url,
        apiKey: creds.token,
        extraHeaders: buildHeaders()
      })
    )
    if (testAttempt.current !== attempt) return
    const result = hasOkFlag(raw) ? raw : undefined
    if (!result || !result.ok) {
      setTestState({ phase: 'error', error: safeCardError(result?.error, FAILED_TEST, creds.token), tools: null })
      return
    }
    setTestState({ phase: 'tested', error: null, tools: toolNames(result.tools) })
  }

  const saveConnection = (): Promise<void> =>
    runExclusive(held, testAttempt, async () => {
      const creds = readValidatedInputs()
      if (!creds) return
      setTestState((prev) => ({ ...prev, phase: 'saving', error: null }))
      const headers = buildHeaders()
      const raw = await readMcp(() =>
        window.toto.mcpSaveConnection({
          connectionId: 'pipedream',
          endpointUrl: creds.url,
          apiKey: creds.token,
          extraHeaders: headers,
          label: 'Pipedream',
          pipedreamApps: selectedApps
        })
      )
      const result = hasOkFlag(raw) ? raw : undefined
      if (!result || !result.ok) {
        setTestState({ phase: 'error', error: safeCardError(result?.error, FAILED_SAVE, creds.token), tools: null })
        return
      }
      try {
        await patch({
          mcpConnections: [
            ...settings.mcpConnections.filter((row) => row.id !== 'pipedream'),
            {
              id: 'pipedream',
              kind: 'pipedream',
              label: 'Pipedream',
              endpointUrl: creds.url,
              connected: true,
              tools: toolNames(result.tools),
              extraHeaders: headers,
              pipedreamApps: selectedApps,
              lastSyncAt: Date.now()
            }
          ]
        })
      } catch {
        setTestState({ phase: 'error', error: 'Saved, but the screen could not update. Try again.', tools: null })
        return
      }
      setApiKey('')
      setTestState({ phase: 'idle', error: null, tools: null })
      setDrawerOpen(false)
    })

  const disconnect = (): Promise<void> =>
    runExclusive(held, testAttempt, async () => {
      setTestState((prev) => ({ ...prev, phase: 'disconnecting', error: null }))
      const result = await window.toto.mcpDisconnect({ connectionId: 'pipedream' }).catch(() => undefined)
      if (!result || typeof result.ok !== 'boolean') {
        setTestState({ phase: 'error', error: FAILED_DISCONNECT, tools: null })
        setDrawerOpen(true)
        return
      }
      try {
        await patch({
          mcpConnections: settings.mcpConnections.map((row) =>
            row.id === 'pipedream' ? { ...row, connected: false, tools: [] } : row
          )
        })
      } catch {
        setTestState({ phase: 'error', error: 'Disconnected, but the screen could not update.', tools: null })
        return
      }
      setApiKey('')
      if (!result.ok) {
        setTestState({ phase: 'error', error: safeCardError(result.error, FAILED_DISCONNECT, ''), tools: null })
        setDrawerOpen(true)
        return
      }
      setTestState({ phase: 'idle', error: null, tools: null })
      setDrawerOpen(true)
    })

  const busy = testState.phase === 'testing' || testState.phase === 'saving' || testState.phase === 'disconnecting'
  const activeCount = selectedApps.length
  const readyTools = conn?.tools.length ?? 0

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
            <PlugZap size={13} aria-hidden className="shrink-0 text-[color:var(--cl-primary)]" />
            <span>Pipedream</span>
          </div>
          <p className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
            Pick any app to push meeting recaps and action items. Nothing sends itself.
          </p>
          <p className="text-[11px] text-[color:var(--cl-muted-foreground)]">
            {connected
              ? `${activeCount} ${activeCount === 1 ? 'app' : 'apps'} selected · ${readyTools} ${readyTools === 1 ? 'tool' : 'tools'} ready · ${lastSyncLabel(conn?.lastSyncAt)}`
              : lastSyncLabel(conn?.lastSyncAt)}
          </p>
        </div>
        {connected ? (
          <span className={activePillStyle}>
            <CircleCheck size={12} /> Connected
          </span>
        ) : null}
      </div>

      {selectedApps.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {selectedApps.map((slug) => (
            <span
              key={slug}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--cl-primary)] bg-[var(--cl-primary-soft)]/50 px-2 py-0.5 text-[11px] font-medium text-[color:var(--cl-foreground)]"
            >
              <span>{pipedreamAppDisplayName(slug)}</span>
              <button
                type="button"
                aria-label={`Remove ${pipedreamAppDisplayName(slug)}`}
                className="no-drag cl-focus focus-ring rounded-full p-0.5 hover:bg-white/[0.12]"
                onClick={() => toggleApp(slug)}
              >
                <X size={10} aria-hidden />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {connected && !drawerOpen ? (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <span
            className="min-w-0 flex-1 truncate text-[11px] text-[color:var(--cl-muted-foreground)]"
            title={conn?.endpointUrl || PIPEDREAM_MCP_ENDPOINT}
          >
            {conn?.endpointUrl || PIPEDREAM_MCP_ENDPOINT}
          </span>
          <div className="flex items-center gap-2">
            <button type="button" className={secondaryBtn} disabled={busy} onClick={() => setDrawerOpen(true)}>
              Edit apps
            </button>
            <button type="button" className={secondaryBtn} disabled={busy} onClick={() => void disconnect()}>
              Disconnect
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2.5">
          <div className="flex flex-col gap-2 rounded-[8px] border border-[var(--cl-border)] bg-white/[0.02] p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-medium text-[color:var(--cl-foreground)]">Destination apps</span>
              <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">
                {activeCount}/{PIPEDREAM_MAX_APPS} selected
              </span>
            </div>

            <div className="relative">
              <Search
                size={12}
                aria-hidden
                className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-[color:var(--cl-muted-foreground)]"
              />
              <input
                type="text"
                data-pipedream-filter="true"
                aria-label="Filter Pipedream apps"
                placeholder="Filter apps, e.g. Slack, Notion, Linear..."
                className={'w-full pl-7 ' + ctl}
                value={appQuery}
                onChange={(event) => setAppQuery(event.target.value)}
              />
            </div>

            {filteredApps.length > 0 ? (
              <div className="grid grid-cols-2 gap-1.5">
                {filteredApps.map((app) => {
                  const selected = selectedSet.has(app.slug)
                  return (
                    <button
                      key={app.slug}
                      type="button"
                      data-pipedream-app={app.slug}
                      aria-pressed={selected}
                      title={app.hint}
                      onClick={() => toggleApp(app.slug)}
                      className={`no-drag cl-focus focus-ring flex items-center justify-between gap-1.5 rounded-[8px] border px-2.5 py-1.5 text-left transition-colors ${selected ? pillSelected : pillIdle}`}
                    >
                      <span className="flex min-w-0 items-center gap-1.5 truncate text-[12px] font-medium">
                        {selected ? (
                          <Check size={11} aria-hidden className="shrink-0 text-[color:var(--cl-primary)]" />
                        ) : null}
                        <span className="truncate">{app.name}</span>
                      </span>
                      <span className="shrink-0 rounded-full bg-white/[0.06] px-1.5 py-0.5 text-[11px] text-[color:var(--cl-muted-foreground)]">
                        {app.category}
                      </span>
                    </button>
                  )
                })}
              </div>
            ) : (
              <p className="text-[11px] text-[color:var(--cl-muted-foreground)]">
                No curated app matches "{appQuery.trim()}". Add any Pipedream app slug below.
              </p>
            )}

            <div className="flex items-center gap-1.5 pt-0.5">
              <input
                type="text"
                data-pipedream-custom-slug="true"
                aria-label="Add another Pipedream app slug"
                placeholder="Add another Pipedream app slug (e.g. zendesk)"
                className={'min-w-0 flex-1 ' + ctl}
                value={customSlug}
                onChange={(event) => {
                  setCustomSlug(event.target.value)
                  if (slugError) setSlugError(null)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    addCustomSlug()
                  }
                }}
              />
              <button type="button" className={secondaryBtn} onClick={addCustomSlug}>
                <Plus size={12} aria-hidden />
                Add
              </button>
            </div>
            {slugError ? (
              <p role="alert" className="text-[11px] text-[color:var(--cl-destructive)]">
                {slugError}
              </p>
            ) : null}
          </div>

          <div className="flex flex-col gap-2">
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

            <button type="button" className={linkBtn + ' w-fit'} onClick={() => setRoutingOpen((prev) => !prev)}>
              {routingOpen ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
              Project & User routing (optional)
            </button>

            {routingOpen ? (
              <div className="grid grid-cols-1 gap-2 rounded-[8px] border border-[var(--cl-border)] bg-white/[0.02] p-2.5 sm:grid-cols-3">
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
            ) : null}
          </div>

          {testState.phase === 'tested' && testState.tools ? (
            <div className="flex flex-col gap-1 rounded-[8px] border border-[var(--cl-border)] bg-white/[0.03] px-2.5 py-2 text-[11px]">
              <div className="flex items-center gap-1.5 font-medium text-[color:var(--cl-foreground)]">
                <CircleCheck size={12} aria-hidden className="text-[var(--color-success)]" />
                <span>
                  Found {testState.tools.length} {testState.tools.length === 1 ? 'tool' : 'tools'}
                  {selectedApps.length > 0 ? ` (${matchedPreviewCount} matching your selected apps)` : ''}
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

          {testState.phase === 'error' && testState.error ? (
            <p role="alert" className="flex items-start gap-1.5 text-[11px] text-[color:var(--cl-destructive)]">
              <AlertCircle size={12} aria-hidden className="mt-0.5 shrink-0" />
              <span>{testState.error}</span>
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={secondaryBtn} disabled={busy} onClick={() => void testConnection()}>
                {testState.phase === 'testing' ? <InlineOrb kind="connecting" /> : null}
                Test
              </button>
              <button type="button" className={primaryBtnStyle} disabled={busy} onClick={() => void saveConnection()}>
                {testState.phase === 'saving' ? <InlineOrb kind="connecting" /> : null}
                {connected ? 'Save & reconnect' : 'Connect'}
              </button>
              {connected ? (
                <button type="button" className={secondaryBtn} disabled={busy} onClick={() => void disconnect()}>
                  Disconnect
                </button>
              ) : null}
            </div>
            <a href={PIPEDREAM_CONNECT_URL} target="_blank" rel="noopener noreferrer" className={linkBtn}>
              Authorize apps in Pipedream
              <ExternalLink size={11} aria-hidden />
            </a>
          </div>
        </div>
      )}
    </div>
  )
}

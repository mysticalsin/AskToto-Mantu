import { useId, useRef, useState } from 'react'
import { Check, AlertCircle, RefreshCw, Link2, CircleCheck } from 'lucide-react'
import type { McpConnectionKind, PublicSettings } from '@shared/ipc'
import { lastSyncLabel } from '@shared/brain-connectors'
import { InlineOrb } from '../../components/AgentStatus'
import { ctl } from '../../ui/ctl'
import { applyTestResult, errorText, hasOkFlag, readMcp, runExclusive, toolNames } from './mcp-card-result'

const MCP_SAVE_FAILED = 'Could not save the connection. Try again.'
const MCP_SAVE_SCREEN = 'Saved, but the screen could not update. Try again.'
const MCP_DISCONNECT_FAILED = 'Could not disconnect. Try again.'
const MCP_DISCONNECT_SCREEN = 'Disconnected, but the screen could not update. Try again.'
const MCP_DISCONNECT_KEY = 'Disconnected, but the stored key could not be removed.'

export function McpConnectionCard({
  settings,
  patch,
  kind,
  defaultLabel,
  title,
  desc,
  endpointPlaceholder,
  apiKeyHint,
  extraFields,
  lockedEndpoint,
  needsEndpoint
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
  kind: McpConnectionKind
  defaultLabel: string
  title: string
  desc: string
  endpointPlaceholder: string
  apiKeyHint: string
  /** Extra transport-header inputs beyond the bearer key. */
  extraFields?: { key: string; label: string; placeholder: string }[]
  /** When set, the card always uses this URL and hides the URL field. */
  lockedEndpoint?: string
  /** Show "Needs endpoint" until the owner types one. */
  needsEndpoint?: boolean
}): JSX.Element {
  const connectionId = kind
  const conn = settings.mcpConnections.find((c) => c.id === connectionId)
  const [open, setOpen] = useState(false)
  const [endpointUrl, setEndpointUrl] = useState(conn?.endpointUrl || '')
  const [apiKey, setApiKey] = useState('')
  const [extraValues, setExtraValues] = useState<Record<string, string>>(
    Object.fromEntries((extraFields ?? []).map((f) => [f.key, conn?.extraHeaders?.[f.key] || '']))
  )
  const [testState, setTestState] = useState<{
    phase: 'idle' | 'testing' | 'tested' | 'saving' | 'disconnecting' | 'error'
    error: string | null
    tools: string[] | null
  }>({ phase: 'idle', error: null, tools: null })
  const testAttempt = useRef(0)
  const held = useRef(false)
  const dropInFlightTest = (): void => {
    testAttempt.current += 1
    setTestState((s) => (s.phase === 'saving' ? s : { phase: 'idle', error: null, tools: null }))
  }

  const connected = conn?.connected ?? false
  const endpointId = useId()
  const keyId = useId()
  const urlForCall = (lockedEndpoint || endpointUrl).trim()
  const shownUrl = lockedEndpoint || conn?.endpointUrl || ''

  const extraHeaders = (): Record<string, string> =>
    Object.fromEntries(
      Object.entries(extraValues)
        .filter(([, v]) => v.trim())
        .map(([k, v]) => [k, v.trim()])
    )

  const testConnection = async (): Promise<void> => {
    if (held.current) return
    const id = ++testAttempt.current
    setTestState({ phase: 'testing', error: null, tools: null })
    const raw = await readMcp(() =>
      window.toto.mcpTestConnection({
        connectionId,
        endpointUrl: urlForCall,
        apiKey: apiKey.trim(),
        extraHeaders: extraHeaders()
      })
    )
    if (testAttempt.current !== id) return
    applyTestResult(raw, setTestState)
  }

  const saveConnection = (): Promise<void> =>
    runExclusive(held, testAttempt, async () => {
      setTestState((s) => ({ ...s, phase: 'saving' }))
      const raw = await readMcp(() =>
        window.toto.mcpSaveConnection({
          connectionId,
          endpointUrl: urlForCall,
          apiKey: apiKey.trim(),
          extraHeaders: extraHeaders(),
          label: conn?.label || defaultLabel
        })
      )
      const r = hasOkFlag(raw) ? raw : undefined
      if (!r) {
        setTestState({ phase: 'error', error: MCP_SAVE_FAILED, tools: null })
        return
      }
      if (!r.ok) {
        setTestState({ phase: 'error', error: errorText(r.error, 'Could not save the connection.'), tools: null })
        return
      }
      try {
        await patch({
          mcpConnections: [
            ...settings.mcpConnections.filter((c) => c.id !== connectionId),
            {
              id: connectionId,
              kind,
              label: conn?.label || defaultLabel,
              endpointUrl: urlForCall,
              lastSyncAt: Date.now(),
              connected: true,
              tools: toolNames(r.tools),
              extraHeaders: extraHeaders()
            }
          ]
        })
      } catch {
        setTestState({ phase: 'error', error: MCP_SAVE_SCREEN, tools: null })
        return
      }
      setApiKey('')
      setTestState({ phase: 'idle', error: null, tools: null })
      setOpen(false)
    })

  const disconnect = async (): Promise<void> => {
    // MQA-091: main returns ok:false + an explanation when the on-disk key file survived the delete (a
    // locked/read-only key file). Discarding it told the user their credential was removed when it was not.
    await runExclusive(held, testAttempt, async () => {
      setTestState((s) => ({ ...s, phase: 'disconnecting' }))
      const r = await window.toto.mcpDisconnect({ connectionId }).catch(() => undefined)
      if (!r || typeof r.ok !== 'boolean') {
        setTestState({ phase: 'error', error: MCP_DISCONNECT_FAILED, tools: null })
        setOpen(true)
        return
      }
      try {
        await patch({
          mcpConnections: settings.mcpConnections.map((c) =>
            c.id === connectionId ? { ...c, connected: false, tools: [] } : c
          )
        })
      } catch {
        setTestState({ phase: 'error', error: MCP_DISCONNECT_SCREEN, tools: null })
        setOpen(true)
        return
      }
      setEndpointUrl('')
      setApiKey('')
      if (!r.ok) {
        // Keep the panel open so the error strip below is on screen. The connection is off either way,
        // but the surviving key file needs a manual cleanup the user can only do if they are told.
        setTestState({
          phase: 'error',
          error: r.error ? errorText(r.error, MCP_DISCONNECT_KEY) : MCP_DISCONNECT_KEY,
          tools: null
        })
        setOpen(true)
        return
      }
      setTestState({ phase: 'idle', error: null, tools: null })
      setOpen(false)
    })
  }

  const cardBusy = testState.phase === 'testing' || testState.phase === 'saving' || testState.phase === 'disconnecting'
  return (
    <div
      aria-busy={cardBusy}
      className={[
        'flex flex-col gap-2 rounded-[10px] border p-3',
        connected
          ? 'border-[var(--cl-primary)] bg-[var(--cl-primary-soft)]/40'
          : 'border-[var(--cl-border)] bg-white/[0.02]'
      ].join(' ')}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <span className="text-[12px] font-medium text-[color:var(--cl-foreground)]">{title}</span>
          <span className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">{desc}</span>
          <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">{lastSyncLabel(conn?.lastSyncAt)}</span>
          {needsEndpoint && !shownUrl ? (
            <span className="text-[11px] font-medium text-[color:var(--cl-foreground)]">Needs endpoint</span>
          ) : null}
        </div>
        {connected ? (
          <span className={activePillStyle}>
            <CircleCheck size={12} /> Connected
          </span>
        ) : null}
      </div>

      {connected && !open ? (
        <div className="flex items-center gap-3">
          <span
            className="min-w-0 flex-1 truncate text-[11px] text-[color:var(--cl-muted-foreground)]"
            title={shownUrl}
          >
            {shownUrl}
          </span>
          <button
            type="button"
            onClick={() => {
              // A same-tick click lands before disabled is painted. The lock is what ignores it.
              if (held.current) return
              setEndpointUrl(conn?.endpointUrl || '')
              setExtraValues(
                Object.fromEntries((extraFields ?? []).map((f) => [f.key, conn?.extraHeaders?.[f.key] || '']))
              )
              setOpen(true)
            }}
            disabled={testState.phase === 'disconnecting'}
            className="no-drag cl-focus shrink-0 text-[11px] text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]"
          >
            Reconnect
          </button>
          <button
            type="button"
            onClick={() => void disconnect()}
            disabled={testState.phase === 'disconnecting'}
            className="no-drag cl-focus shrink-0 text-[11px] text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-destructive)]"
          >
            Disconnect
          </button>
        </div>
      ) : !open ? (
        <button type="button" onClick={() => setOpen(true)} className={secondaryBtnStyle}>
          <Link2 size={12} />
          Set up
        </button>
      ) : (
        <div className="flex flex-col gap-2">
          {lockedEndpoint ? null : (
            <div className="flex flex-col gap-1">
              <label htmlFor={endpointId} className="text-[11px] font-medium text-[color:var(--cl-muted-foreground)]">
                MCP endpoint URL
              </label>
              <input
                id={endpointId}
                value={endpointUrl}
                onChange={(e) => {
                  setEndpointUrl(e.target.value)
                  dropInFlightTest()
                }}
                placeholder={endpointPlaceholder}
                className={'w-full ' + ctl}
              />
            </div>
          )}
          <div className="flex flex-col gap-1">
            <label htmlFor={keyId} className="text-[11px] font-medium text-[color:var(--cl-muted-foreground)]">
              API key
            </label>
            <input
              id={keyId}
              type="password"
              value={apiKey}
              onChange={(e) => {
                setApiKey(e.target.value)
                dropInFlightTest()
              }}
              placeholder={apiKeyHint}
              className={'w-full ' + ctl}
            />
          </div>

          {(extraFields ?? []).map((f) => {
            const fieldId = `${keyId}-${f.key}`
            return (
              <div key={f.key} className="flex flex-col gap-1">
                <label htmlFor={fieldId} className="text-[11px] font-medium text-[color:var(--cl-muted-foreground)]">
                  {f.label}
                </label>
                <input
                  id={fieldId}
                  value={extraValues[f.key] || ''}
                  onChange={(e) => {
                    setExtraValues((s) => ({ ...s, [f.key]: e.target.value }))
                    dropInFlightTest()
                  }}
                  placeholder={f.placeholder}
                  className={'w-full ' + ctl}
                />
              </div>
            )
          })}

          {testState.phase === 'error' && testState.error && (
            <div role="alert" className="flex items-start gap-1.5 text-[11px] text-[color:var(--cl-destructive)]">
              <AlertCircle size={13} className="mt-px shrink-0" />
              <span>{testState.error}</span>
            </div>
          )}
          {testState.phase === 'tested' && testState.tools && (
            <div className="flex items-start gap-1.5 text-[11px] text-[color:var(--cl-success)]">
              <CircleCheck size={13} className="mt-px shrink-0" />
              <span>
                Connected.{' '}
                {testState.tools.length > 0
                  ? `Found ${testState.tools.length} tool${testState.tools.length === 1 ? '' : 's'}: ${testState.tools.join(', ')}`
                  : `${defaultLabel} reported no tools for this key’s scope.`}
              </span>
            </div>
          )}

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void testConnection()}
              disabled={!urlForCall || !apiKey.trim() || testState.phase === 'testing' || testState.phase === 'saving'}
              className={secondaryBtnStyle}
            >
              {testState.phase === 'testing' ? <InlineOrb kind="connecting" /> : <RefreshCw size={12} />}
              Test connection
            </button>
            <button
              type="button"
              onClick={() => void saveConnection()}
              disabled={testState.phase !== 'tested'}
              title={testState.phase !== 'tested' ? 'Test the connection successfully first' : undefined}
              className={primaryBtnStyle}
            >
              {testState.phase === 'saving' ? <InlineOrb kind="loading" /> : <Check size={12} />}
              Save
            </button>
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                setApiKey('')
                dropInFlightTest()
              }}
              className={secondaryBtnStyle}
            >
              Cancel
            </button>
          </div>
          {/* The other cards on this form only read, and say their own scope above. */}
          {kind === 'bidstack' && (
            <span className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
              Request only the <code className="rounded bg-white/[0.08] px-1">mcp + write</code> scope. This is a
              push-only integration. The endpoint depends on where your {defaultLabel} backend runs; there's no default
              beyond the placeholder shown above.
            </span>
          )}
        </div>
      )}
    </div>
  )
}

// Shared button styles for McpConnectionCard (module scope — CliIntegration's own primaryBtn/secondaryBtn
// are local to that component and not exported, so this is a small deliberate duplicate, not a shared import).
export const primaryBtnStyle =
  'no-drag cl-focus flex items-center gap-1.5 rounded-[8px] bg-[var(--cl-primary)] px-3 py-1.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50'
const secondaryBtnStyle =
  'no-drag cl-focus flex items-center gap-1.5 rounded-[8px] border border-[var(--cl-input)] bg-white/[0.04] px-3 py-1.5 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.08] disabled:opacity-50'
export const activePillStyle =
  'flex shrink-0 items-center gap-1 rounded-full bg-[var(--cl-primary-soft)] px-2 py-0.5 text-[11px] font-medium text-[color:var(--color-accent-text)]'

export const OPERATOR_ENTITLEMENT_LABELS: Record<string, string> = {
  ask: 'Ask',
  listen: 'Listen',
  recap: 'Recap',
  crm_push: 'CRM push',
  operator_keys: 'Operator-funded providers',
  intelligence: 'Intelligence indexing',
  integrations: 'Integrations'
}

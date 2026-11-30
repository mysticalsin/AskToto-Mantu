import { useEffect, useId, useReducer, useRef, useState } from 'react'
import { Check } from 'lucide-react'
import { CUSTOM_MCP_ID, type CustomMcpDraftPayload, type CustomMcpView } from '@shared/custom-mcp'
import type { PublicSettings } from '@shared/ipc'
import { SPOTLIGHT_REF_ID } from '@shared/live-coach/sources'
import type { CatalogSheetTile } from '@shared/mcp-catalog'
import { ctl } from '../../../ui/ctl'
import { ManagedChip } from '../../../ui/ManagedChip'
import { Toggle } from '../../../ui/Toggle'
import { M365ConnectSection } from '../M365ConnectSection'
import { ClickupCard, McpConnectionCard, PlaneCard } from '../ProductConnections'
import { buildHttpsDraft } from '../custom-mcp-view-model'
import { useSourceToggles } from '../useSourceToggles'
import {
  canConnect,
  catalogTestPayload,
  connectFlow,
  initialConnectFlow,
  refusalQuiet,
  type CatalogAuthForm,
  type CatalogTestPayload
} from './connect-flow'
import { researchableToolNames } from './connections-view-model'

type DraftResult = { ok: true; server: CustomMcpView } | { ok: false; error?: string; rule?: string }

type Hub = {
  draft?: (payload: CustomMcpDraftPayload) => Promise<DraftResult>
  draftFromCatalog?: (input: CatalogTestPayload) => Promise<DraftResult>
  requestEnable?: (id: string) => Promise<DraftResult>
  setResearchTools?: (id: string, tools: string[]) => Promise<unknown>
}

const EMPTY_FORM: CatalogAuthForm = { kind: '', secret: '', headerName: '' }
const HEADER = /^X-[A-Za-z0-9-]{1,40}$/
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g

function customHub(): Hub {
  if (typeof window === 'undefined' || !window.toto) return {}
  return window.toto.customMcp as Hub
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches === true
  } catch {
    return false
  }
}

function sheetStyle(reduced: boolean, risen: boolean): { opacity: number; transform?: string; transition?: string } {
  if (reduced) return { opacity: 1 }
  return {
    opacity: risen ? 1 : 0,
    transform: risen ? 'translateY(0)' : 'translateY(6px)',
    transition: 'opacity 180ms ease, transform 180ms ease'
  }
}

function otherDraft(
  url: string,
  form: CatalogAuthForm
): { ok: true; payload: CustomMcpDraftPayload } | { ok: false; message: string } {
  if (form.kind === '') return { ok: false, message: 'Choose how this server signs in.' }
  const named = buildHttpsDraft({
    label: 'Other server',
    url,
    auth: form.kind === 'bearer' ? 'bearer' : 'none',
    secret: form.kind === 'bearer' ? form.secret : ''
  })
  if (!named.ok) return named
  let host = 'Other server'
  try {
    const parsed = new URL(url.trim())
    if (parsed.hostname) host = parsed.hostname.slice(0, 60)
  } catch {
    host = 'Other server'
  }
  if (form.kind === 'header') {
    if (!HEADER.test(form.headerName) || !form.secret) {
      return { ok: false, message: 'Enter the header name and value.' }
    }
    return {
      ok: true,
      payload: {
        ...named.payload,
        label: host,
        auth: { type: 'header', headerName: form.headerName },
        secret: form.secret
      }
    }
  }
  return {
    ok: true,
    payload: { ...named.payload, label: host }
  }
}

function toolLine(server: CustomMcpView | null): string {
  if (!server || !Array.isArray(server.tools)) return ''
  const names = server.tools.map((tool) => tool.name.replace(UNSAFE, '').slice(0, 64)).filter((name) => name.length > 0)
  return names.join(', ')
}

/**
 * In-settings catalog. Not a window: a dialog, dismissed with Escape, focus returned to Add.
 * Admin tiles call draftFromCatalog with only the fields their auth needs. Built-in tiles reuse the
 * existing cards. A Test that finishes after Cancel cannot move the step.
 */
export function CatalogSheet({
  open,
  onClose,
  addButton,
  tiles,
  settings,
  patch,
  onOpenRow
}: {
  open: boolean
  onClose: () => void
  addButton: { readonly current: { focus(): void } | null }
  tiles: readonly CatalogSheetTile[]
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => void
  onOpenRow: (rowId: string) => void
}): JSX.Element | null {
  const titleId = useId()
  const hintId = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const [flow, dispatch] = useReducer(connectFlow, undefined, initialConnectFlow)
  const epochRef = useRef(0)
  // Non-zero while Test or Connect is out. Tickets only climb, so a late finish cannot clear the next call.
  const flight = useRef(0)
  const nextFlight = useRef(0)
  // Tickets only climb, so a refused Ask write cannot clear a newer choice.
  const askSeq = useRef(0)
  // Last accepted Ask value. A refusal restores this value, never an unconfirmed click.
  const askAccepted = useRef(false)
  const [pickedId, setPickedId] = useState<string | null>(null)
  const [form, setForm] = useState<CatalogAuthForm>(EMPTY_FORM)
  const [url, setUrl] = useState('')
  const [draft, setDraft] = useState<CustomMcpView | null>(null)
  const [note, setNote] = useState('')
  const [askOn, setAskOn] = useState(false)
  const [risen, setRisen] = useState(false)
  const toggles = useSourceToggles({ saved: settings.liveCoachSources ?? {} })
  const reduced = prefersReducedMotion()
  const picked = tiles.find((tile) => tile.id === pickedId) ?? null

  const takeFlight = (): number | null => {
    if (flight.current !== 0) return null
    nextFlight.current += 1
    flight.current = nextFlight.current
    return flight.current
  }

  const endFlight = (ticket: number): void => {
    if (flight.current === ticket) flight.current = 0
  }

  const dropFlight = (): void => {
    flight.current = 0
  }

  // Back, Close, and a new Connect drop an in-flight Ask choice so it cannot restore onto the next connection.
  const retireAsk = (): void => {
    askSeq.current += 1
    askAccepted.current = false
    setAskOn(false)
  }

  const close = (): void => {
    dropFlight()
    epochRef.current += 1
    retireAsk()
    dispatch({ type: 'cancel' })
    onClose()
    addButton.current?.focus()
  }

  const bump = (): void => {
    dropFlight()
    epochRef.current += 1
    retireAsk()
    dispatch({ type: 'cancel' })
  }

  useEffect(() => {
    if (!open) {
      flight.current = 0
      epochRef.current += 1
      dispatch({ type: 'reset' })
      setPickedId(null)
      setForm(EMPTY_FORM)
      setUrl('')
      setDraft(null)
      setNote('')
      retireAsk()
    }
  }, [open])

  useEffect(() => {
    if (open) dialogRef.current?.focus()
    if (!open || reduced) {
      setRisen(true)
      return
    }
    setRisen(false)
    if (typeof requestAnimationFrame !== 'function') {
      setRisen(true)
      return
    }
    const frame = requestAnimationFrame(() => setRisen(true))
    return () => cancelAnimationFrame(frame)
  }, [open, reduced])

  const applyResult = (epoch: number, result: DraftResult, kind: 'test' | 'connect'): void => {
    if (epoch !== epochRef.current) return
    if (!result.ok) {
      if (kind === 'connect' && result.error === 'not_approved') {
        dispatch({ type: 'confirm-declined', epoch })
        return
      }
      dispatch({
        type: kind === 'test' ? 'test-fail' : 'connect-fail',
        epoch,
        refusal: result.error,
        rule: result.rule
      })
      return
    }
    if (kind === 'test') {
      if (!result.server || !CUSTOM_MCP_ID.test(result.server.id)) {
        dispatch({ type: 'test-fail', epoch, refusal: 'invalid_input' })
        return
      }
      setDraft(result.server)
      dispatch({ type: 'test-ok', epoch, serverId: result.server.id })
      return
    }
    retireAsk()
    dispatch({ type: 'connect-ok', epoch })
  }

  const runCall = async (epoch: number, pending: Promise<DraftResult>, kind: 'test' | 'connect'): Promise<void> => {
    let result: DraftResult
    try {
      result = await pending
    } catch {
      result = { ok: false, error: 'call_failed' }
    } finally {
      setForm((prev) => ({ ...prev, secret: '' }))
    }
    applyResult(epoch, result, kind)
  }

  const onTest = (): void => {
    if (!picked || flight.current !== 0) return
    if (flow.step === 'testing' || flow.step === 'connecting') return
    const epoch = epochRef.current
    const hub = customHub()
    const start = (pending: Promise<DraftResult>): void => {
      const ticket = takeFlight()
      if (ticket === null) return
      setNote('')
      dispatch({ type: 'begin-test' })
      void runCall(epoch, pending, 'test').finally(() => endFlight(ticket))
    }
    if (picked.kind === 'other') {
      const built = otherDraft(url, form)
      if (!built.ok) {
        setNote(built.message)
        return
      }
      if (!hub.draft) {
        setNote('Something went wrong.')
        return
      }
      start(hub.draft(built.payload))
      return
    }
    if (!picked.key || !picked.auth) return
    const payload = catalogTestPayload(picked.auth, picked.key, form)
    if (!payload) return
    if (!hub.draftFromCatalog) {
      setNote('Something went wrong.')
      return
    }
    start(hub.draftFromCatalog(payload))
  }

  const onConnect = (): void => {
    if (flight.current !== 0) return
    if (!canConnect(flow) || !flow.serverId) return
    const hub = customHub()
    if (!hub.requestEnable) {
      setNote('Something went wrong.')
      return
    }
    const ticket = takeFlight()
    if (ticket === null) return
    const epoch = epochRef.current
    const id = flow.serverId
    dispatch({ type: 'begin-connect' })
    void runCall(epoch, hub.requestEnable(id), 'connect').finally(() => endFlight(ticket))
  }

  const pick = (tile: CatalogSheetTile): void => {
    if (tile.connectedRowId) {
      onOpenRow(tile.connectedRowId)
      close()
      return
    }
    bump()
    setPickedId(tile.id)
    setForm(EMPTY_FORM)
    setUrl('')
    setDraft(null)
    setNote('')
  }

  const onKeyDown = (event: {
    key: string
    shiftKey?: boolean
    preventDefault?: () => void
    currentTarget?: { querySelectorAll?: (selector: string) => ArrayLike<{ focus?: () => void }> }
  }): void => {
    if (event.key === 'Escape') {
      event.preventDefault?.()
      close()
      return
    }
    if (event.key !== 'Tab' || !event.currentTarget?.querySelectorAll) return
    const nodes = Array.from(event.currentTarget.querySelectorAll('button, input, select, textarea, a'))
    const first = nodes[0]
    const last = nodes[nodes.length - 1]
    if (!first?.focus || !last?.focus) return
    const active = typeof document !== 'undefined' ? document.activeElement : null
    if (event.shiftKey && active === first) {
      event.preventDefault?.()
      last.focus()
    } else if (!event.shiftKey && active === last) {
      event.preventDefault?.()
      first.focus()
    }
  }

  if (!open) return null

  const status = note || (flow.refusal ? refusalQuiet(flow.refusal, flow.rule) : '')
  const names = draft ? researchableToolNames(draft) : []
  const sourceId = picked?.catalogId === SPOTLIGHT_REF_ID ? SPOTLIGHT_REF_ID : flow.serverId
  const coachLocked = (settings.managedKeys ?? []).includes('liveCoachSources')
  const coachOff = settings.liveCoach !== true
  const testReady = testIsReady(picked, form, url)
  const step = picked ? flow.step : 'tiles'

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-step={step}
      tabIndex={-1}
      className="cl-card flex flex-col gap-3 p-3"
      style={sheetStyle(reduced, risen)}
      onKeyDown={onKeyDown}
    >
      <div className="flex items-center gap-2">
        <h2 id={titleId} className="min-w-0 flex-1 text-[14px] font-medium text-[color:var(--cl-foreground)]">
          Add a connection
        </h2>
        <button
          type="button"
          className="no-drag cl-focus text-[12px] text-[color:var(--cl-foreground)]"
          aria-label="Close"
          onClick={close}
        >
          Close
        </button>
      </div>
      {!picked && (
        <div className="grid grid-cols-2 gap-2">
          {tiles.map((tile) => (
            <button
              key={tile.id}
              type="button"
              data-tile={tile.id}
              className={[
                'no-drag cl-focus flex items-center gap-2 rounded-[10px] border px-3 py-2 text-left text-[13px]',
                'border-[var(--cl-border)] text-[color:var(--cl-foreground)]'
              ].join(' ')}
              aria-label={connectedLabel(tile)}
              onClick={() => pick(tile)}
            >
              <span className="min-w-0 flex-1 truncate">{tile.label}</span>
              {tile.connectedRowId && <Check size={14} aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
      {picked && (
        <div className="flex flex-col gap-3">
          <button
            type="button"
            className="no-drag cl-focus self-start text-[12px] text-[color:var(--cl-foreground)]"
            aria-label="Back"
            onClick={() => pickBack(setPickedId, bump)}
          >
            Back
          </button>
          {builtinBody(picked, settings, patch)}
          {picked.kind !== 'builtin' && flow.step !== 'connected' && (
            <form className="flex flex-col gap-2" onSubmit={(event) => event.preventDefault()}>
              {picked.kind === 'other' && (
                <input
                  className={ctl}
                  aria-label="Server address"
                  value={url}
                  onChange={(event) => setUrl(event.target.value)}
                />
              )}
              {(picked.auth === 'choose' || picked.kind === 'other') && authFields(form, setForm)}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="no-drag cl-focus text-[12px] text-[color:var(--cl-primary)]"
                  aria-label="Test"
                  disabled={!testReady || flow.step === 'testing' || flow.step === 'connecting'}
                  onClick={onTest}
                >
                  Test
                </button>
                <button
                  type="button"
                  className="no-drag cl-focus text-[12px] text-[color:var(--cl-primary)]"
                  aria-label="Connect"
                  disabled={!canConnect(flow)}
                  onClick={onConnect}
                >
                  Connect
                </button>
                <button
                  type="button"
                  className="no-drag cl-focus text-[12px] text-[color:var(--cl-foreground)]"
                  aria-label="Cancel"
                  onClick={bump}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
          {status && flow.step !== 'connected' && (
            <p role="status" className="text-[12px] text-[color:var(--cl-muted-foreground)]">
              {status}
            </p>
          )}
          {flow.step === 'reviewed' && toolLine(draft) && (
            <p className="text-[12px] text-[color:var(--cl-foreground)]">{toolLine(draft)}</p>
          )}
          {flow.step === 'connected' && sourceId && (
            <div className="flex flex-col gap-2">
              <span className="flex items-center gap-2">
                <span className="text-[12px] text-[color:var(--cl-foreground)]">Ask</span>
                <Toggle
                  label="Ask"
                  ariaLabel="Ask"
                  on={askOn}
                  disabled={names.length === 0}
                  onChange={(on) => writeAsk(flow.serverId, names, on, setAskOn, askAccepted, askSeq)}
                />
              </span>
              <span className="flex items-center gap-2">
                <span className="text-[12px] text-[color:var(--cl-foreground)]">Coach</span>
                <Toggle
                  label="Coach"
                  ariaLabel="Coach"
                  on={toggles.isOn(sourceId)}
                  disabled={coachOff || coachLocked}
                  describedBy={coachOff ? hintId : undefined}
                  onChange={(on) => {
                    if (coachOff || coachLocked || !sourceId) return
                    toggles.setSource(sourceId, on, (merged) => patch({ liveCoachSources: merged }))
                  }}
                />
                {coachOff && (
                  <span id={hintId} className="text-[11px] text-[color:var(--cl-muted-foreground)]">
                    Coach is off
                  </span>
                )}
                {coachLocked && <ManagedChip keys={settings.managedKeys ?? []} k="liveCoachSources" />}
              </span>
              <button
                type="button"
                className="no-drag cl-focus self-start text-[12px] text-[color:var(--cl-primary)]"
                aria-label="Done"
                onClick={close}
              >
                Done
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function connectedLabel(tile: CatalogSheetTile): string {
  return tile.connectedRowId ? `${tile.label}, connected` : tile.label
}

function researchRefused(result: unknown): boolean {
  if (typeof result !== 'object' || result === null || !('ok' in result)) return false
  return result.ok === false
}

function writeAsk(
  id: string | null,
  names: readonly string[],
  on: boolean,
  setOn: (next: boolean) => void,
  accepted: { current: boolean },
  tickets: { current: number }
): void {
  if (!id) return
  const ticket = ++tickets.current
  setOn(on)
  const tools = on ? [...names] : []
  const revert = (): void => {
    if (ticket !== tickets.current) return
    setOn(accepted.current)
  }
  const hub = customHub()
  const write = hub.setResearchTools
  if (!write) {
    revert()
    return
  }
  void Promise.resolve()
    .then(() => write.call(hub, id, tools))
    .then((result) => {
      if (researchRefused(result)) {
        revert()
        return
      }
      if (ticket === tickets.current) accepted.current = on
    })
    .catch(() => revert())
}

function pickBack(setPickedId: (id: string | null) => void, bump: () => void): void {
  bump()
  setPickedId(null)
}

function testIsReady(picked: CatalogSheetTile | null, form: CatalogAuthForm, url: string): boolean {
  if (!picked) return false
  // Other server stays clickable once an address and a sign-in kind are present, so a refused
  // address can say why. The call itself still waits for a payload otherDraft accepts.
  if (picked.kind === 'other') return url.trim().length > 0 && form.kind !== ''
  if (!picked.key || !picked.auth) return false
  return catalogTestPayload(picked.auth, picked.key, form) !== null
}

function authFields(form: CatalogAuthForm, setForm: (next: CatalogAuthForm) => void): JSX.Element {
  return (
    <>
      <select
        className={ctl}
        aria-label="Authentication"
        value={form.kind}
        onChange={(event) => setForm({ ...form, kind: event.target.value as CatalogAuthForm['kind'], secret: '' })}
      >
        <option value="">Choose</option>
        <option value="none">No credential</option>
        <option value="bearer">Access token</option>
        <option value="header">Header</option>
      </select>
      {form.kind === 'bearer' && (
        <input
          className={ctl}
          type="password"
          aria-label="Access token"
          value={form.secret}
          onChange={(event) => setForm({ ...form, secret: event.target.value })}
        />
      )}
      {form.kind === 'header' && (
        <>
          <input
            className={ctl}
            aria-label="Header name"
            value={form.headerName}
            onChange={(event) => setForm({ ...form, headerName: event.target.value })}
          />
          <input
            className={ctl}
            type="password"
            aria-label="Header value"
            value={form.secret}
            onChange={(event) => setForm({ ...form, secret: event.target.value })}
          />
        </>
      )}
    </>
  )
}

function builtinBody(
  tile: CatalogSheetTile,
  settings: PublicSettings,
  patch: (p: Partial<PublicSettings>) => void
): JSX.Element | null {
  if (tile.builtinId === 'bidstack') {
    return (
      <McpConnectionCard
        settings={settings}
        patch={patch}
        kind="bidstack"
        defaultLabel="Polo Pre-Sales"
        title="Polo Pre-Sales · your CRM"
        desc="Sends: meeting recaps. Nothing sends itself."
        endpointPlaceholder="http://localhost:4001/mcp"
        apiKeyHint={'Bearer token from Polo Pre-Sales → Developer access → API keys (mcp + write scope)'}
      />
    )
  }
  if (tile.builtinId === 'plane') return <PlaneCard settings={settings} patch={patch} />
  if (tile.builtinId === 'clickup') return <ClickupCard settings={settings} patch={patch} />
  if (tile.builtinId === 'm365') return <M365ConnectSection />
  return null
}

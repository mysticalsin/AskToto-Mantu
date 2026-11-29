import type { JSX } from 'react'
import type { OdooPublicStatus } from '@shared/odoo-mcp'
import { ctl } from '../../../ui/ctl'

export interface OdooConnectionDraft {
  baseUrl: string
  database: string
  login: string
  credential: string
}

export interface OdooConnectionPhase {
  phase: 'idle' | 'testing' | 'tested' | 'connecting' | 'error'
  message: string | null
}

const primary = [
  'no-drag cl-focus rounded-[8px] bg-[var(--cl-primary)] px-3 py-1.5 text-[12px]',
  'font-medium text-white hover:opacity-90 disabled:opacity-50'
].join(' ')
const secondary = [
  'no-drag cl-focus rounded-[8px] border border-[var(--cl-input)] bg-white/[0.04]',
  'px-3 py-1.5 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.08] disabled:opacity-50'
].join(' ')

export function odooDraftReady(draft: OdooConnectionDraft): boolean {
  return [draft.baseUrl, draft.database, draft.login, draft.credential].every((value) => value.trim() !== '')
}

function Field({
  id,
  label,
  type,
  value,
  disabled,
  onChange
}: {
  id: string
  label: string
  type: 'text' | 'password' | 'url'
  value: string
  disabled: boolean
  onChange: (value: string) => void
}): JSX.Element {
  return (
    <label htmlFor={id} className="flex flex-col gap-1 text-[11px] text-[color:var(--cl-muted-foreground)]">
      {label}
      <input
        id={id}
        type={type}
        value={value}
        disabled={disabled}
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
        className={ctl}
      />
    </label>
  )
}

/** Presentational Odoo card. The credential stays in the password field until the caller clears it. */
export function OdooConnectionView({
  status,
  phase,
  draft,
  onDraft,
  onTest,
  onConnect,
  onDisconnect
}: {
  status: OdooPublicStatus
  phase: OdooConnectionPhase
  draft: OdooConnectionDraft
  onDraft: (draft: OdooConnectionDraft) => void
  onTest: () => void
  onConnect: () => void
  onDisconnect: () => void
}): JSX.Element {
  const busy = phase.phase === 'testing' || phase.phase === 'connecting'
  const disabled = busy || !odooDraftReady(draft)
  const set = (key: keyof OdooConnectionDraft) => (value: string) => onDraft({ ...draft, [key]: value })
  return (
    <div className="flex flex-col gap-2 rounded-[10px] border border-[var(--cl-border)] bg-white/[0.02] p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12px] font-medium text-[color:var(--cl-foreground)]">Odoo</span>
        <span role="status" className="text-[11px] text-[color:var(--cl-muted-foreground)]">
          {status.connected
            ? status.login
              ? `Connected as ${status.login} at ${status.host}`
              : `Connected at ${status.host}`
            : 'Not connected'}
        </span>
      </div>
      <p className="text-[11px] text-[color:var(--cl-muted-foreground)]">A change waits until you confirm it.</p>
      {Field({
        id: 'odoo-url',
        label: 'Server URL',
        type: 'url',
        value: draft.baseUrl,
        disabled: busy,
        onChange: set('baseUrl')
      })}
      {Field({
        id: 'odoo-database',
        label: 'Database',
        type: 'text',
        value: draft.database,
        disabled: busy,
        onChange: set('database')
      })}
      {Field({
        id: 'odoo-login',
        label: 'Login',
        type: 'text',
        value: draft.login,
        disabled: busy,
        onChange: set('login')
      })}
      {Field({
        id: 'odoo-credential',
        label: 'Password or API key',
        type: 'password',
        value: draft.credential,
        disabled: busy,
        onChange: set('credential')
      })}
      {phase.message ? (
        <p role="alert" className="text-[11px] text-[color:var(--cl-foreground)]">
          {phase.message}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={secondary} disabled={disabled} onClick={onTest}>
          Test
        </button>
        <button type="button" className={primary} disabled={disabled} onClick={onConnect}>
          Connect
        </button>
        {status.connected ? (
          <button type="button" className={secondary} disabled={busy} onClick={onDisconnect}>
            Disconnect
          </button>
        ) : null}
      </div>
    </div>
  )
}

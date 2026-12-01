/**
 * AiConnectConnector.tsx: the Settings scan for every AI command-line tool on this device.
 * One button, one switch per tool, one accent. Onboarding keeps its own compact card.
 */
import type { ReactNode } from 'react'
import { cliVersionLabel, type AiCliKey } from '@shared/ai-clis'

const PRIMARY = [
  'no-drag cl-focus rounded-[8px] bg-[var(--cl-primary)] px-3 py-1.5 text-[12px]',
  'font-medium text-white hover:opacity-90 disabled:opacity-50'
].join(' ')

const RESCAN = [
  'no-drag cl-focus bg-transparent px-0 py-1 text-[12px] font-medium',
  'text-[color:var(--cl-primary)] underline-offset-2 hover:underline disabled:opacity-50'
].join(' ')

/** Shown once under the tool list. The old Claude/Codex banner used this same sentence. */
export const CLI_FALLBACK_LINE =
  'If it reaches its usage limit, Métis switches to your other login, then to company AI.'

export interface ConnectorUseFirst {
  pressed: boolean
  disabled: boolean
}

export interface ConnectorRow {
  key: AiCliKey
  label: string
  version: string | null | undefined
  status: string
  how: string | null
  selected: boolean
  toggleOn: boolean
  toggleDisabled: boolean
  ariaLabel: string
  useFirst: ConnectorUseFirst | null
  limit: ReactNode
}

function mark(label: string): string {
  const parts = label.split(/\s+/).filter(Boolean)
  const letters = parts.length >= 2 ? `${parts[0]?.[0] ?? ''}${parts[1]?.[0] ?? ''}` : label.slice(0, 2)
  return letters.toUpperCase()
}

export function AiConnectConnector({
  busy,
  locked,
  status,
  showList,
  rows,
  fallback,
  onConnect,
  onRescan,
  onToggle,
  onUseFirst
}: {
  busy: boolean
  locked: boolean
  status: string | null
  showList: boolean
  rows: ConnectorRow[]
  fallback: string | null
  onConnect: () => void
  onRescan: () => void
  onToggle: (key: AiCliKey, on: boolean) => void
  onUseFirst: (key: AiCliKey) => void
}): JSX.Element {
  return (
    <section
      className="ai-cli-connector flex flex-col gap-3 motion-reduce:transition-none"
      data-ai-connect="settings"
      aria-label="Connect your AI CLIs"
    >
      <p className="m-0 max-w-[42rem] text-[12px] leading-relaxed text-[color:var(--cl-muted-foreground)]">
        One check finds every AI command-line tool on this device. Nothing is installed.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={PRIMARY}
          disabled={busy || locked}
          aria-busy={busy}
          onClick={onConnect}
        >
          {busy ? 'Checking…' : 'Connect your AI CLIs'}
        </button>
        {showList ? (
          <button type="button" className={RESCAN} onClick={onRescan}>
            Re-scan
          </button>
        ) : null}
        <span className="text-[12px] text-[color:var(--cl-muted-foreground)]" role="status">
          {status}
        </span>
      </div>
      {showList && rows.length > 0 ? (
        <ul
          className="m-0 flex list-none flex-col gap-2.5 p-0"
          aria-label="AI tools on this device"
        >
          {rows.map((row) => {
            const version = cliVersionLabel(row.version ?? '')
            const selected = row.selected
            return (
              <li
                key={row.key}
                data-ai-cli={row.key}
                data-selected={selected ? 'true' : undefined}
                className={[
                  'flex flex-col gap-2 rounded-[12px] border px-3.5 py-3',
                  'transition-colors duration-150 motion-reduce:transition-none',
                  selected
                    ? 'border-[var(--cl-primary)] bg-[var(--cl-primary-soft)]'
                    : 'border-[var(--cl-border)] bg-[var(--cl-muted-30)]'
                ].join(' ')}
              >
                <div className="flex items-center gap-3">
                  <span
                    data-cli-icon=""
                    data-cli-dot=""
                    data-ready={selected ? 'true' : undefined}
                    aria-hidden="true"
                    className={[
                      'grid h-9 w-9 shrink-0 place-items-center rounded-[10px] border',
                      'border-[var(--cl-border)] text-[11px] font-medium'
                    ].join(' ')}
                    style={{ color: 'var(--cl-primary)', background: 'var(--cl-primary-soft)' }}
                  >
                    {mark(row.label)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2">
                      <span className="truncate text-[13px] font-medium text-[color:var(--cl-foreground)]">
                        {row.label}
                      </span>
                      {version ? (
                        <span className="shrink-0 text-[11px] text-[color:var(--cl-muted-foreground)]">{version}</span>
                      ) : null}
                    </div>
                    <span
                      className={[
                        'text-[12px] leading-snug',
                        selected
                          ? 'text-[color:var(--cl-foreground)]'
                          : 'text-[color:var(--cl-muted-foreground)]'
                      ].join(' ')}
                    >
                      {row.status}
                    </span>
                  </div>
                  {row.useFirst ? (
                    <button
                      type="button"
                      aria-pressed={row.useFirst.pressed}
                      aria-label={`Use ${row.label} first`}
                      disabled={row.useFirst.disabled}
                      onClick={() => onUseFirst(row.key)}
                      className={[
                        'no-drag cl-focus shrink-0 rounded-[6px] px-2 py-1 text-[11px] font-medium',
                        'transition-colors duration-150 motion-reduce:transition-none',
                        'disabled:cursor-not-allowed disabled:opacity-50',
                        row.useFirst.pressed
                          ? 'bg-[var(--cl-primary)] text-white'
                          : 'text-[color:var(--cl-primary)] hover:bg-[var(--cl-primary-soft)]'
                      ].join(' ')}
                    >
                      {'Use first'}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={row.toggleOn}
                    aria-label={row.ariaLabel}
                    disabled={row.toggleDisabled}
                    onClick={() => onToggle(row.key, !row.toggleOn)}
                    className={[
                      'no-drag cl-focus relative h-[24px] w-[42px] shrink-0 rounded-full',
                      'transition-colors duration-150 motion-reduce:transition-none',
                      'disabled:cursor-not-allowed disabled:opacity-50',
                      row.toggleOn
                        ? 'bg-[var(--cl-primary)]'
                        : 'bg-[color-mix(in_oklab,var(--cl-foreground)_28%,transparent)]'
                    ].join(' ')}
                  >
                    <span
                      aria-hidden="true"
                      className={[
                        'absolute left-[2px] top-[2px] h-[20px] w-[20px] rounded-full bg-white',
                        'transition-transform duration-150 motion-reduce:transition-none',
                        row.toggleOn ? 'translate-x-[18px]' : 'translate-x-0'
                      ].join(' ')}
                    />
                  </button>
                </div>
                {row.how ? (
                  <p className="m-0 pl-12 text-[11px] leading-relaxed text-[color:var(--cl-muted-foreground)]">
                    <span className="font-medium text-[color:var(--cl-foreground)]">How to install</span>
                    <span className="mt-0.5 block select-text break-all">{row.how}</span>
                  </p>
                ) : null}
                {row.limit}
              </li>
            )
          })}
        </ul>
      ) : null}
      {showList && rows.length > 0 && fallback ? (
        <p
          data-cli-fallback=""
          className="m-0 text-[12px] leading-snug text-[color:var(--cl-muted-foreground)]"
        >
          {fallback}
        </p>
      ) : null}
    </section>
  )
}

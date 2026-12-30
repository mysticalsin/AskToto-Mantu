import { useCallback, useEffect, useRef, useState } from 'react'
import { Plug } from 'lucide-react'
import type { CustomMcpCatalogEntry, CustomMcpResponse, CustomMcpView } from '@shared/custom-mcp'
import { Section } from '../../ui/Section'
import { ctl } from '../../ui/ctl'
import {
  approvedDraft,
  approvedLine,
  buildHttpsDraft,
  describeError,
  serverActions,
  researchDisclosure,
  reviewAndTurnOn,
  toggleResearchTool,
  showableServer,
  toServerRow,
  type ChipTone
} from './custom-mcp-view-model'

const CUSTOM_SERVER_DESC =
  'Read-only research sources you add yourself. Nothing is used until you review its tools and turn it on, ' +
  'and your organisation can block any server. A tool you tick for Ask receives the question you type; ' +
  'it is the only thing sent.'

const btn =
  'no-drag cl-focus rounded-[8px] border border-[var(--cl-input)] bg-white/[0.04] px-3 py-1.5 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.08] disabled:opacity-50'
const TONE: Record<ChipTone, string> = {
  ok: 'bg-[var(--cl-primary-soft)] text-[color:var(--color-accent-text)]',
  warn: 'bg-amber-500/15 text-amber-300',
  bad: 'bg-red-500/15 text-red-300',
  neutral: 'bg-white/[0.06] text-[color:var(--cl-muted-foreground)]'
}

/** Connect takes the tile away and puts a row into the list, which can be out of sight. */
const intoView = (el: HTMLElement | null): void => el?.scrollIntoView({ block: 'nearest' })

/**
 * Custom MCP servers (CAP-30). Main owns every decision: policy, effect class and the enable confirm card.
 * This panel offers the servers the company approved, lists, adds (https only; stdio is policy-managed), refreshes,
 * enables, disables and removes, and lets the owner opt read tools in to Ask research. Tool descriptions are rendered
 * as plain text nodes only.
 */
export function CustomMcpSection({ embedded = false }: { embedded?: boolean }): JSX.Element | null {
  const [servers, setServers] = useState<CustomMcpView[]>([])
  const [approved, setApproved] = useState<CustomMcpCatalogEntry[]>([])
  const [tokens, setTokens] = useState<Record<string, string>>({})
  /** `at`: the server whose button was pressed. */
  const [message, setMessage] = useState<{ text: string; at?: string } | null>(null)
  const [connected, setConnected] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [label, setLabel] = useState('')
  const [url, setUrl] = useState('')
  const [auth, setAuth] = useState<'none' | 'bearer'>('none')
  const [secret, setSecret] = useState('')

  const loadAttempt = useRef(0)
  const running = useRef(false)
  const reload = useCallback(async (keepMessage = false): Promise<void> => {
    const id = ++loadAttempt.current
    void window.toto.customMcp.catalog().then(
      (r) => {
        if (loadAttempt.current === id && r.ok) setApproved(r.entries.filter((entry) => !entry.added))
      },
      () => undefined
    )
    try {
      const r = await window.toto.customMcp.list()
      if (loadAttempt.current !== id) return
      if (r?.ok === true && Array.isArray(r.servers) && r.servers.every(showableServer)) {
        setServers(r.servers)
        return
      }
      if (keepMessage) return
      // A missing or unusable list uses one fixed sentence. A refusal keeps its own copy.
      setMessage({ text: r && r.ok === false ? describeError(r) : 'Could not load custom servers. Try again.' })
    } catch {
      if (loadAttempt.current !== id || keepMessage) return
      setMessage({ text: 'Could not load custom servers. Try again.' })
    }
  }, [])
  useEffect(() => {
    void reload()
  }, [reload])

  const run = async (op: () => Promise<CustomMcpResponse>, at?: string): Promise<boolean> => {
    if (running.current) return false
    running.current = true
    setBusy(true)
    setMessage(null)
    try {
      const r = await op()
      if (!r || r.ok !== true) {
        const text = r && r.ok === false ? describeError(r) : 'Could not update custom servers. Try again.'
        setMessage({ text, at: (r && !r.ok && r.serverId) || at })
        await reload(true)
        return false
      }
      await reload()
      return true
    } catch {
      setMessage({ text: 'Could not update custom servers. Try again.', at })
      return false
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  const add = async (): Promise<void> => {
    const built = buildHttpsDraft({ label, url, auth, secret })
    if (!built.ok) {
      setMessage({ text: built.message })
      return
    }
    try {
      const ok = await run(() => window.toto.customMcp.draft(built.payload))
      if (ok) {
        setLabel('')
        setUrl('')
      }
    } finally {
      // The secret lives only in this field until the draft call returns; clear it even when the call throws.
      setSecret('')
    }
  }

  const connectApproved = async (entry: CustomMcpCatalogEntry): Promise<void> => {
    const call = approvedDraft(entry, tokens[entry.key] ?? '')
    setTokens({}) // a typed token leaves the page with the call
    await run(async () => {
      const r = await window.toto.customMcp.draftFromCatalog(call)
      setConnected((r?.ok ? r.server.id : r?.serverId) ?? null)
      return r
    }, entry.key)
  }

  // What went wrong stands at the pressed server: the end of the list can be out of sight.
  const place = [...approved.map((entry) => entry.key), ...servers.map((v) => v.id)].find((key) => key === message?.at)
  const note = (at?: string): JSX.Element | null =>
    message && at === place ? (
      <p role="alert" className="w-full text-[11px] text-amber-300">
        {message.text}
      </p>
    ) : null

  if (embedded && servers.length === 0 && approved.length === 0 && !message) return null
  const body = (
    <>
      <div className="flex flex-col gap-2">
        {approved.map((entry) => (
          <div
            key={entry.key}
            data-approved-server={entry.key}
            className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[var(--cl-border)] bg-white/[0.02] p-3"
          >
            <span className="min-w-0">
              <span className="block text-[12px] font-medium text-[color:var(--cl-foreground)]">{entry.label}</span>
              <span className="block text-[11px] text-[color:var(--cl-muted-foreground)]">{approvedLine(entry)}</span>
            </span>
            {entry.auth === 'choose' && (
              <input
                className={ctl}
                type="password"
                autoComplete="off"
                aria-label={`Access token for ${entry.label}`}
                placeholder="Access token, if this server needs one"
                value={tokens[entry.key] ?? ''}
                onChange={(e) => setTokens({ ...tokens, [entry.key]: e.target.value })}
              />
            )}
            <button
              type="button"
              className={btn}
              aria-label={`Connect ${entry.label}`}
              disabled={busy}
              onClick={() => void connectApproved(entry)}
            >
              Connect
            </button>
            {note(entry.key)}
          </div>
        ))}
        {servers.length === 0 && !message && !embedded && (
          <p className="text-[11px] text-[color:var(--cl-muted-foreground)]">No custom servers yet.</p>
        )}
        {servers.map((v) => {
          const row = toServerRow(v)
          const act = serverActions(v)
          return (
            <div
              key={row.id}
              ref={row.id === connected ? intoView : undefined}
              data-tool-server={row.id}
              className="flex flex-col gap-2 rounded-[10px] border border-[var(--cl-border)] bg-white/[0.02] p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] font-medium text-[color:var(--cl-foreground)]">{row.label}</span>
                <span
                  className={`flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${TONE[row.chip.tone]}`}
                >
                  {row.chip.label}
                  {row.chip.detail ? ` (${row.chip.detail})` : ''}
                </span>
              </div>
              <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">
                {row.transport === 'stdio' ? 'Local program (set by your organisation)' : row.target}
                {row.authType !== 'none' ? (row.hasSecret ? ' · credential saved' : ' · no credential') : ''}
              </span>
              {row.lastError && place !== row.id && (
                <span className="text-[11px] text-amber-300">{describeError({ ok: false, error: row.lastError })}</span>
              )}
              {row.tools.length > 0 && (
                <ul className="flex flex-col gap-1">
                  {row.tools.map((t) => (
                    <li key={t.name} className="flex items-start justify-between gap-2 text-[11px]">
                      <span className="min-w-0">
                        <span className="font-medium text-[color:var(--cl-foreground)]">{t.name}</span>
                        {t.effect === 'read' ? '' : ' · changes data'}
                        {/* Plain text node only: React escapes it; never raw HTML or markdown. */}
                        <span className="block whitespace-pre-wrap break-words text-[color:var(--cl-muted-foreground)]">
                          {t.description}
                        </span>
                      </span>
                      {t.canUseForAsk && (
                        <label className="flex shrink-0 items-center gap-1 text-[color:var(--cl-foreground)]">
                          <input
                            type="checkbox"
                            checked={t.useForAsk}
                            disabled={busy}
                            onChange={(e) =>
                              void run(
                                () =>
                                  window.toto.customMcp.setResearchTools(
                                    row.id,
                                    toggleResearchTool(row, t.name, e.target.checked)
                                  ),
                                row.id
                              )
                            }
                          />
                          Use for Ask (sends your question to this server)
                        </label>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {researchDisclosure(row) && (
                <p className="text-[11px] text-[color:var(--cl-muted-foreground)]">{researchDisclosure(row)}</p>
              )}
              <div className="flex flex-wrap gap-2">
                {act.enable && (
                  <button
                    type="button"
                    className={btn}
                    disabled={busy}
                    onClick={() => void run(() => reviewAndTurnOn(window.toto.customMcp, row.id), row.id)}
                  >
                    Review and turn on
                  </button>
                )}
                {act.disable && (
                  <button
                    type="button"
                    className={btn}
                    disabled={busy}
                    onClick={() => void run(() => window.toto.customMcp.disable(row.id), row.id)}
                  >
                    Turn off
                  </button>
                )}
                {act.refresh && (
                  <button
                    type="button"
                    className={btn}
                    disabled={busy}
                    onClick={() => void run(() => window.toto.customMcp.refresh(row.id), row.id)}
                  >
                    Refresh tools
                  </button>
                )}
                {act.remove && (
                  <button
                    type="button"
                    className={btn}
                    disabled={busy}
                    onClick={() => void run(() => window.toto.customMcp.remove(row.id), row.id)}
                  >
                    Remove
                  </button>
                )}
              </div>
              {note(row.id)}
            </div>
          )
        })}

        {embedded ? null : (
          <div className="flex flex-col gap-2 rounded-[10px] border border-dashed border-[var(--cl-border)] p-3">
            <span className="text-[12px] font-medium text-[color:var(--cl-foreground)]">Add an https server</span>
            <input
              className={ctl}
              placeholder="Name"
              maxLength={60}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
            />
            <input
              className={ctl}
              placeholder="https://example.com/mcp"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
            <select
              className={ctl}
              value={auth}
              onChange={(e) => setAuth(e.target.value === 'bearer' ? 'bearer' : 'none')}
            >
              <option value="none">No authentication</option>
              <option value="bearer">Access token</option>
            </select>
            {auth === 'bearer' && (
              <input
                className={ctl}
                type="password"
                autoComplete="off"
                placeholder="Access token"
                value={secret}
                onChange={(e) => setSecret(e.target.value)}
              />
            )}
            <p className="text-[11px] text-[color:var(--cl-muted-foreground)]">
              Local-program (stdio) servers can only be set up by your organisation.
            </p>
            <div>
              <button type="button" className={btn} disabled={busy} onClick={() => void add()}>
                Add server
              </button>
            </div>
          </div>
        )}
        {note()}
      </div>
    </>
  )
  if (embedded) return body
  return (
    <Section title="Custom MCP servers" desc={CUSTOM_SERVER_DESC} notice="privacy" icon={Plug}>
      {body}
    </Section>
  )
}

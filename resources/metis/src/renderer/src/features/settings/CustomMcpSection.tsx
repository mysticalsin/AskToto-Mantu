import { useCallback, useEffect, useState } from 'react'
import { Plug } from 'lucide-react'
import type { CustomMcpResponse, CustomMcpView } from '@shared/custom-mcp'
import { Section } from '../../ui/Section'
import { ctl } from '../../ui/ctl'
import {
  buildHttpsDraft,
  describeError,
  serverActions,
  researchDisclosure,
  toggleResearchTool,
  toServerRow,
  LOCAL_PROGRAM_FORM_NOTE,
  type ChipTone
} from './custom-mcp-view-model'

const btn =
  'no-drag cl-focus rounded-[8px] border border-[var(--cl-input)] bg-white/[0.04] px-3 py-1.5 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.08] disabled:opacity-50'
const TONE: Record<ChipTone, string> = {
  ok: 'bg-[var(--cl-primary-soft)] text-[color:var(--cl-primary)]',
  warn: 'bg-amber-500/15 text-amber-300',
  bad: 'bg-red-500/15 text-red-300',
  neutral: 'bg-white/[0.06] text-[color:var(--cl-muted-foreground)]'
}

/**
 * Custom MCP servers (CAP-30). Main owns every decision: policy, effect class and the enable confirm card.
 * This panel lists, adds (https only; stdio is policy-managed), refreshes, enables, disables and removes, and
 * lets the owner opt read tools in to Ask research. Tool descriptions are rendered as plain text nodes only.
 */
export function CustomMcpSection(): JSX.Element {
  const [servers, setServers] = useState<CustomMcpView[]>([])
  const [message, setMessage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [label, setLabel] = useState('')
  const [url, setUrl] = useState('')
  const [auth, setAuth] = useState<'none' | 'bearer'>('none')
  const [secret, setSecret] = useState('')

  const reload = useCallback(async (): Promise<void> => {
    const r = await window.toto.customMcp.list()
    if (r.ok) setServers(r.servers)
    else setMessage(describeError(r))
  }, [])
  useEffect(() => {
    void reload()
  }, [reload])

  const run = async (op: () => Promise<CustomMcpResponse>): Promise<boolean> => {
    setBusy(true)
    setMessage(null)
    try {
      const r = await op()
      if (!r.ok) setMessage(describeError(r))
      await reload()
      return r.ok
    } finally {
      setBusy(false)
    }
  }

  const add = async (): Promise<void> => {
    const built = buildHttpsDraft({ label, url, auth, secret })
    if (!built.ok) {
      setMessage(built.message)
      return
    }
    const ok = await run(() => window.toto.customMcp.draft(built.payload))
    // The secret lives only in this field until the draft call returns; clear it either way.
    setSecret('')
    if (ok) {
      setLabel('')
      setUrl('')
    }
  }

  return (
    <Section
      title="Servers you add"
      desc="Research sources you add yourself. Nothing is used until you look at what the server can do and turn it on. Your organisation can block a server. Only the question you type is sent."
      notice="privacy"
      icon={Plug}
    >
      <div className="flex flex-col gap-2">
        {servers.length === 0 && (
          <p className="text-[11px] text-[color:var(--cl-muted-foreground)]">No servers yet.</p>
        )}
        {servers.map((v) => {
          const row = toServerRow(v)
          const act = serverActions(v)
          return (
            <div
              key={row.id}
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
              {row.lastError && (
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
                              void run(() =>
                                window.toto.customMcp.setResearchTools(
                                  row.id,
                                  toggleResearchTool(row, t.name, e.target.checked)
                                )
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
                    onClick={() => void run(() => window.toto.customMcp.requestEnable(row.id))}
                  >
                    Review and turn on
                  </button>
                )}
                {act.disable && (
                  <button
                    type="button"
                    className={btn}
                    disabled={busy}
                    onClick={() => void run(() => window.toto.customMcp.disable(row.id))}
                  >
                    Turn off
                  </button>
                )}
                {act.refresh && (
                  <button
                    type="button"
                    className={btn}
                    disabled={busy}
                    onClick={() => void run(() => window.toto.customMcp.refresh(row.id))}
                  >
                    Refresh tools
                  </button>
                )}
                {act.remove && (
                  <button
                    type="button"
                    className={btn}
                    disabled={busy}
                    onClick={() => void run(() => window.toto.customMcp.remove(row.id))}
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>
          )
        })}

        <div className="flex flex-col gap-2 rounded-[10px] border border-dashed border-[var(--cl-border)] p-3">
          <span className="text-[12px] font-medium text-[color:var(--cl-foreground)]">Add a server address</span>
          <input
            className={ctl}
            aria-label="Server name"
            placeholder="Name"
            maxLength={60}
            value={label}
            onChange={(e) => {
              setLabel(e.target.value)
              setMessage(null)
            }}
          />
          <input
            className={ctl}
            aria-label="Server address"
            placeholder="https://example.com/server"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value)
              setMessage(null)
            }}
          />
          <select
            className={ctl}
            aria-label="Sign-in"
            value={auth}
            onChange={(e) => {
              setAuth(e.target.value === 'bearer' ? 'bearer' : 'none')
              setMessage(null)
            }}
          >
            <option value="none">No sign-in</option>
            <option value="bearer">Needs a token</option>
          </select>
          {auth === 'bearer' && (
            <input
              className={ctl}
              type="password"
              autoComplete="off"
              aria-label="Token"
              placeholder="Paste the token"
              value={secret}
              onChange={(e) => {
                setSecret(e.target.value)
                setMessage(null)
              }}
            />
          )}
          <p className="text-[11px] text-[color:var(--cl-muted-foreground)]">{LOCAL_PROGRAM_FORM_NOTE}</p>
          <div>
            <button type="button" className={btn} disabled={busy} onClick={() => void add()}>
              Add server
            </button>
          </div>
        </div>
        {message && (
          <p role="status" className="text-[11px] text-amber-300">
            {message}
          </p>
        )}
      </div>
    </Section>
  )
}

import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Cpu, QrCode, RefreshCw, Smartphone } from 'lucide-react'
import type { LocalMcpStatus, LocalToolsApi, McpClientId, PhoneCompanionStatus } from '@shared/local-tools'
import { Section } from '../../ui/Section'
import { Toggle } from '../../ui/Toggle'

const btn =
  'no-drag cl-focus rounded-[8px] border border-[var(--cl-input)] bg-white/[0.04] px-2.5 py-1.5 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.08] disabled:opacity-50'

function getWindowLocalToolsApi(): LocalToolsApi | undefined {
  const win = typeof window !== 'undefined' ? (window as unknown as { toto?: { localTools?: LocalToolsApi } }) : null
  return win?.toto?.localTools
}

export function LocalToolsSection({ api: injectedApi }: { api?: LocalToolsApi } = {}): JSX.Element {
  const api = injectedApi ?? getWindowLocalToolsApi()
  const [mcp, setMcp] = useState<LocalMcpStatus | null>(null)
  const [phone, setPhone] = useState<PhoneCompanionStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const running = useRef(false)

  const reload = useCallback(async (): Promise<void> => {
    if (!api) return
    try {
      const [mRes, pRes] = await Promise.all([api.mcpStatus(), api.phoneStatus()])
      if (mRes?.ok) setMcp(mRes.status)
      if (pRes?.ok) setPhone(pRes.status)
    } catch {
      setNotice('Could not load local tools status. Try again.')
    }
  }, [api])

  useEffect(() => {
    void reload()
  }, [reload])

  // A phone pairs on the local network, and nothing tells this page: ask again while the companion is on.
  const phoneOn = Boolean(phone?.enabled)
  useEffect(() => {
    if (!api || !phoneOn) return
    const poll = setInterval(() => {
      // An action in flight brings its own, newer status.
      if (running.current) return
      api.phoneStatus().then(
        (res) => {
          if (res.ok && !running.current) setPhone(res.status)
        },
        () => {}
      )
    }, 3000)
    return () => clearInterval(poll)
  }, [api, phoneOn])

  const runAction = async (work: () => Promise<boolean | void>): Promise<boolean> => {
    if (!api || running.current) return false
    running.current = true
    setBusy(true)
    setNotice(null)
    try {
      const result = await work()
      return result !== false
    } catch {
      setNotice('Action failed. Please try again.')
      return false
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  const toggleMcp = (enabled: boolean): void => {
    void runAction(async () => {
      const res = await api!.mcpSetEnabled(enabled)
      if (res.ok) setMcp(res.status)
      else setNotice('Could not update Local MCP Server.')
    })
  }

  const toggleClient = (clientId: McpClientId, installed: boolean): void => {
    void runAction(async () => {
      const res = installed ? await api!.mcpUninstallClient(clientId) : await api!.mcpInstallClient(clientId)
      if (res.ok) {
        setMcp(res.status)
        return
      }
      // Say which file was not changed, and why, from a fresh look at it.
      const after = await api!.mcpStatus()
      if (after.ok) setMcp(after.status)
      const client = after.ok ? after.status.clients.find((c) => c.id === clientId) : undefined
      setNotice(
        client
          ? `Could not change ${client.configPath}. ${client.detail ?? 'Check that Métis may write to this file.'}`
          : 'Could not update client configuration.'
      )
    })
  }

  const togglePhone = (enabled: boolean): void => {
    void runAction(async () => {
      const res = await api!.phoneSetEnabled(enabled)
      if (res.ok) setPhone(res.status)
      else setNotice('Could not toggle Phone Companion.')
    })
  }

  const rotatePin = (): void => {
    void runAction(async () => {
      const res = await api!.phoneRotatePin()
      if (res.ok) setPhone(res.status)
      else setNotice('Could not rotate pairing PIN.')
    })
  }

  const mcpEnabled = Boolean(mcp?.enabled)
  const phoneEnabled = Boolean(phone?.enabled)
  const qrDataUri = phone?.qrSvg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(phone.qrSvg)}` : ''

  return (
    <div className="flex flex-col gap-4">
      <Section
        title="Local AI Tools (MCP Server)"
        desc="Loopback-only context server on 127.0.0.1 with a per-session bearer token."
        notice="privacy"
        chip={mcpEnabled && mcp?.port ? `127.0.0.1:${mcp.port}` : 'Off'}
        icon={Cpu}
      >
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[12px] font-medium text-[color:var(--cl-foreground)]">
                Expose read-only Metis context to local AI tools
              </div>
              {mcpEnabled && mcp?.url && (
                <div className="text-[11px] text-[color:var(--cl-muted-foreground)]">
                  {mcp.url} · Token {mcp.tokenPreview || 'active'}
                </div>
              )}
            </div>
            <Toggle on={mcpEnabled} onChange={toggleMcp} label="Enable Local MCP Server" disabled={busy || !api} />
          </div>

          {mcp && mcp.clients.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-1">
              {mcp.clients.map((client) => {
                // An entry with an old key is refused: a press writes it anew, it does not remove it.
                const works = client.installed && !client.outdated
                return (
                  <button
                    key={client.id}
                    type="button"
                    disabled={busy || !mcpEnabled}
                    onClick={() => toggleClient(client.id, works)}
                    className={[
                      'no-drag cl-focus flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-medium transition-colors disabled:opacity-50',
                      works
                        ? 'border-[var(--cl-primary)] bg-[var(--cl-primary-soft)] text-[color:var(--cl-foreground)]'
                        : 'border-[var(--cl-border)] bg-white/[0.03] text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]'
                    ].join(' ')}
                  >
                    {works && <Check size={12} />}
                    <span>{client.label}</span>
                    <span className="opacity-75">
                      {works ? 'Installed' : client.installed ? 'Install again' : 'Install'}
                    </span>
                  </button>
                )
              })}
            </div>
          )}
        </div>
      </Section>

      <Section
        title="Phone Companion (Wi-Fi QR)"
        desc="Local Wi-Fi capture paired by a rotating 6-digit PIN. Stays on your local network."
        notice="privacy"
        chip={phoneEnabled ? `${phone?.connectedClients ?? 0} paired` : 'Off'}
        icon={Smartphone}
      >
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 text-[12px] font-medium text-[color:var(--cl-foreground)]">
              Allow local phone capture over Wi-Fi
            </div>
            <Toggle on={phoneEnabled} onChange={togglePhone} label="Enable Phone Companion" disabled={busy || !api} />
          </div>

          {phoneEnabled && phone && (
            <div className="flex flex-wrap items-center gap-4 rounded-[12px] border border-[var(--cl-border)] bg-white/[0.03] p-3">
              {qrDataUri ? (
                <img
                  src={qrDataUri}
                  alt="Phone Companion QR Code"
                  className="h-[120px] w-[120px] shrink-0 rounded-[8px] border border-[var(--cl-border)]"
                />
              ) : (
                <span className="flex h-[120px] w-[120px] items-center justify-center rounded-[8px] border border-[var(--cl-border)] text-[color:var(--cl-muted-foreground)]">
                  <QrCode size={28} />
                </span>
              )}
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <div>
                  <div className="text-[11px] text-[color:var(--cl-muted-foreground)]">Local URL</div>
                  <div className="truncate font-mono text-[12px] text-[color:var(--cl-foreground)]">{phone.url}</div>
                </div>
                <div>
                  <div className="text-[11px] text-[color:var(--cl-muted-foreground)]">6-digit pairing PIN</div>
                  <div className="font-mono text-[18px] font-semibold tracking-[0.2em] text-[color:var(--cl-foreground)]">
                    {phone.pairingPin}
                  </div>
                </div>
                <div>
                  <button
                    type="button"
                    className={`${btn} inline-flex items-center gap-1.5`}
                    disabled={busy}
                    onClick={rotatePin}
                  >
                    <RefreshCw size={12} />
                    Rotate PIN
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </Section>

      {notice && (
        <p role="alert" className="text-[11px] text-[color:var(--color-warn)]">
          {notice}
        </p>
      )}
    </div>
  )
}

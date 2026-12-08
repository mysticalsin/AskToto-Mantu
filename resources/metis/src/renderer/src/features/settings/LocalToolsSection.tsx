import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Cpu, QrCode, RefreshCw, Smartphone } from 'lucide-react'
import type {
  LocalMcpStatus,
  LocalToolsApi,
  McpClientId,
  MeetingWebhookConfig,
  MeetingWebhookEvent,
  PhoneCompanionStatus,
  VoiceCommandRoute,
  VoiceCommandTargetKind
} from '@shared/local-tools'
import { Section } from '../../ui/Section'
import { Toggle } from '../../ui/Toggle'
import { LocalToolsWebhooksCard } from './LocalToolsWebhooksCard'

const btn =
  'no-drag cl-focus rounded-[8px] border border-[var(--cl-input)] bg-white/[0.04] px-2.5 py-1.5 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.08] disabled:opacity-50'

function getWindowLocalToolsApi(): LocalToolsApi | undefined {
  const win = typeof window !== 'undefined' ? (window as unknown as { toto?: { localTools?: LocalToolsApi } }) : null
  return win?.toto?.localTools
}

export function LocalToolsSection({ api: injectedApi }: { api?: LocalToolsApi } = {}): JSX.Element {
  const api = injectedApi ?? getWindowLocalToolsApi()
  const [mcp, setMcp] = useState<LocalMcpStatus | null>(null)
  const [webhooks, setWebhooks] = useState<MeetingWebhookConfig[]>([])
  const [routes, setRoutes] = useState<VoiceCommandRoute[]>([])
  const [phone, setPhone] = useState<PhoneCompanionStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [testNote, setTestNote] = useState<Record<string, string>>({})
  const running = useRef(false)

  const reload = useCallback(async (): Promise<void> => {
    if (!api) return
    try {
      const [mRes, wRes, rRes, pRes] = await Promise.all([
        api.mcpStatus(),
        api.webhooksList(),
        api.voiceRoutesList(),
        api.phoneStatus()
      ])
      if (mRes?.ok) setMcp(mRes.status)
      if (wRes?.ok) setWebhooks(wRes.webhooks)
      if (rRes?.ok) setRoutes(rRes.routes)
      if (pRes?.ok) setPhone(pRes.status)
    } catch {
      setNotice('Could not load local tools status. Try again.')
    }
  }, [api])

  useEffect(() => {
    void reload()
  }, [reload])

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
      if (res.ok) setMcp(res.status)
      else setNotice('Could not update client configuration.')
    })
  }

  const saveWebhook = (input: {
    name: string
    url: string
    secret?: string
    events: MeetingWebhookEvent[]
  }): Promise<boolean> => {
    if (!input.name || !input.url) {
      setNotice('Enter a webhook name and an https:// or localhost URL.')
      return Promise.resolve(false)
    }
    return runAction(async () => {
      const res = await api!.webhooksSave({ ...input, enabled: true })
      if (res.ok) {
        await reload()
        return true
      }
      setNotice('Could not save webhook. Check the URL and try again.')
      return false
    })
  }

  const testWebhook = (id: string): void => {
    void runAction(async () => {
      const res = await api!.webhooksTest(id)
      if (res.ok) {
        const summary = res.result.ok
          ? `OK (${res.result.httpStatus ?? 200}, ${res.result.latencyMs}ms)`
          : `Failed (${res.result.error ?? 'error'})`
        setTestNote((prev) => ({ ...prev, [id]: summary }))
      } else {
        setTestNote((prev) => ({ ...prev, [id]: 'Test failed' }))
      }
    })
  }

  const removeWebhook = (id: string): void => {
    void runAction(async () => {
      const res = await api!.webhooksRemove(id)
      if (res.ok) await reload()
      else setNotice('Could not remove webhook.')
    })
  }

  const saveRoute = (input: {
    triggerPhrase: string
    targetKind: VoiceCommandTargetKind
    target: string
  }): Promise<boolean> => {
    if (!input.triggerPhrase || !input.target) {
      setNotice('Enter both a spoken trigger phrase and a target.')
      return Promise.resolve(false)
    }
    return runAction(async () => {
      const res = await api!.voiceRoutesSave({ ...input, enabled: true })
      if (res.ok) {
        await reload()
        return true
      }
      setNotice('Could not save voice command route.')
      return false
    })
  }

  const removeRoute = (id: string): void => {
    void runAction(async () => {
      const res = await api!.voiceRoutesRemove(id)
      if (res.ok) await reload()
      else setNotice('Could not remove voice command route.')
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
        desc="Opt-in loopback-only context server on 127.0.0.1 protected by a per-session bearer token."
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
              <div className="text-[11px] text-[color:var(--cl-muted-foreground)]">
                {mcpEnabled && mcp?.url
                  ? `${mcp.url} · Token ${mcp.tokenPreview || 'active'}`
                  : 'Off by default. Turn on to connect Claude Code, Codex, Cursor, and more.'}
              </div>
            </div>
            <Toggle on={mcpEnabled} onChange={toggleMcp} label="Enable Local MCP Server" disabled={busy || !api} />
          </div>

          {mcp && mcp.clients.length > 0 && (
            <div className="flex flex-wrap gap-2 pt-1">
              {mcp.clients.map((client) => (
                <button
                  key={client.id}
                  type="button"
                  disabled={busy || !mcpEnabled}
                  onClick={() => toggleClient(client.id, client.installed)}
                  className={[
                    'no-drag cl-focus flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-medium transition-colors disabled:opacity-50',
                    client.installed
                      ? 'border-[var(--cl-primary)] bg-[var(--cl-primary-soft)] text-[color:var(--cl-foreground)]'
                      : 'border-[var(--cl-border)] bg-white/[0.03] text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]'
                  ].join(' ')}
                >
                  {client.installed && <Check size={12} />}
                  <span>{client.label}</span>
                  <span className="opacity-75">{client.installed ? 'Installed' : 'Install'}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </Section>

      <LocalToolsWebhooksCard
        webhooks={webhooks}
        routes={routes}
        busy={busy}
        disabled={!api}
        testNote={testNote}
        onSaveWebhook={saveWebhook}
        onTestWebhook={testWebhook}
        onRemoveWebhook={removeWebhook}
        onSaveRoute={saveRoute}
        onRemoveRoute={removeRoute}
      />

      <Section
        title="Phone Companion (Wi-Fi QR)"
        desc="Local Wi-Fi capture page paired by a rotating 6-digit PIN. Audio and text stay on your local network."
        notice="privacy"
        chip={phoneEnabled ? `${phone?.connectedClients ?? 0} paired` : 'Off'}
        icon={Smartphone}
      >
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-[12px] font-medium text-[color:var(--cl-foreground)]">
                Allow local phone capture over Wi-Fi
              </div>
              <div className="text-[11px] text-[color:var(--cl-muted-foreground)]">
                Scan the QR code from your phone to send voice memos or quick dictations straight into Metis.
              </div>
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
                  <div className="font-mono text-[20px] font-semibold tracking-[0.2em] text-[color:var(--cl-foreground)]">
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

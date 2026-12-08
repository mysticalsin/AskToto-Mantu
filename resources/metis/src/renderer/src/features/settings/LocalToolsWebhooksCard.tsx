import { useState } from 'react'
import { Trash2, Webhook } from 'lucide-react'
import {
  MEETING_WEBHOOK_EVENTS,
  type MeetingWebhookConfig,
  type MeetingWebhookEvent,
  type VoiceCommandRoute,
  type VoiceCommandTargetKind
} from '@shared/local-tools'
import { Section } from '../../ui/Section'
import { ctl } from '../../ui/ctl'

const btn =
  'no-drag cl-focus rounded-[8px] border border-[var(--cl-input)] bg-white/[0.04] px-2.5 py-1.5 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.08] disabled:opacity-50'
const primaryBtn =
  'no-drag cl-focus rounded-[8px] bg-[var(--cl-primary)] px-3 py-1.5 text-[12px] font-medium text-[color:var(--cl-primary-foreground)] hover:opacity-90 disabled:opacity-50'

const EVENT_LABELS: Record<MeetingWebhookEvent, string> = {
  'meeting.started': 'Started',
  'meeting.completed': 'Completed',
  'meeting.recap_ready': 'Recap ready'
}

export interface LocalToolsWebhooksCardProps {
  webhooks: MeetingWebhookConfig[]
  routes: VoiceCommandRoute[]
  busy: boolean
  disabled: boolean
  testNote: Record<string, string>
  onSaveWebhook: (input: {
    name: string
    url: string
    secret?: string
    events: MeetingWebhookEvent[]
  }) => Promise<boolean>
  onTestWebhook: (id: string) => void
  onRemoveWebhook: (id: string) => void
  onSaveRoute: (input: {
    triggerPhrase: string
    targetKind: VoiceCommandTargetKind
    target: string
  }) => Promise<boolean>
  onRemoveRoute: (id: string) => void
}

export function LocalToolsWebhooksCard({
  webhooks,
  routes,
  busy,
  disabled,
  testNote,
  onSaveWebhook,
  onTestWebhook,
  onRemoveWebhook,
  onSaveRoute,
  onRemoveRoute
}: LocalToolsWebhooksCardProps): JSX.Element {
  const [showAddHook, setShowAddHook] = useState(false)
  const [hookName, setHookName] = useState('')
  const [hookUrl, setHookUrl] = useState('')
  const [hookSecret, setHookSecret] = useState('')
  const [hookEvents, setHookEvents] = useState<MeetingWebhookEvent[]>(['meeting.recap_ready'])

  const [showAddRoute, setShowAddRoute] = useState(false)
  const [routePhrase, setRoutePhrase] = useState('')
  const [routeKind, setRouteKind] = useState<VoiceCommandTargetKind>('cli')
  const [routeTarget, setRouteTarget] = useState('')

  const toggleEvent = (ev: MeetingWebhookEvent): void => {
    setHookEvents((prev) =>
      prev.includes(ev) ? (prev.length > 1 ? prev.filter((e) => e !== ev) : prev) : [...prev, ev]
    )
  }

  const submitWebhook = async (): Promise<void> => {
    try {
      const ok = await onSaveWebhook({
        name: hookName.trim(),
        url: hookUrl.trim(),
        secret: hookSecret.trim() || undefined,
        events: hookEvents
      })
      if (ok) {
        setHookName('')
        setHookUrl('')
        setShowAddHook(false)
      }
    } finally {
      setHookSecret('')
    }
  }

  const submitRoute = async (): Promise<void> => {
    const ok = await onSaveRoute({
      triggerPhrase: routePhrase.trim(),
      targetKind: routeKind,
      target: routeTarget.trim()
    })
    if (ok) {
      setRoutePhrase('')
      setRouteTarget('')
      setShowAddRoute(false)
    }
  }

  return (
    <Section
      title="Automations & Webhooks"
      desc="Send HMAC-SHA256 signed meeting lifecycle events to HTTPS or localhost endpoints and route spoken commands."
      notice="privacy"
      chip={`${webhooks.length} hooks`}
      icon={Webhook}
    >
      <div className="flex flex-col gap-3">
        {webhooks.length === 0 ? (
          <p className="text-[11px] text-[color:var(--cl-muted-foreground)]">No meeting webhooks configured yet.</p>
        ) : (
          <div className="flex flex-col gap-2">
            {webhooks.map((hook) => (
              <div
                key={hook.id}
                className="flex flex-col gap-1.5 rounded-[10px] border border-[var(--cl-border)] bg-white/[0.02] p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-medium text-[color:var(--cl-foreground)]">{hook.name}</span>
                  <div className="flex items-center gap-1.5">
                    <button type="button" className={btn} disabled={busy} onClick={() => onTestWebhook(hook.id)}>
                      Test
                    </button>
                    <button
                      type="button"
                      className={btn}
                      aria-label={`Remove ${hook.name}`}
                      disabled={busy}
                      onClick={() => onRemoveWebhook(hook.id)}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
                <div className="truncate text-[11px] text-[color:var(--cl-muted-foreground)]">{hook.url}</div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {hook.events.map((ev) => (
                    <span
                      key={ev}
                      className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[10px] text-[color:var(--cl-muted-foreground)]"
                    >
                      {EVENT_LABELS[ev]}
                    </span>
                  ))}
                  {testNote[hook.id] && (
                    <span className="text-[11px] text-[color:var(--color-accent-text)]">{testNote[hook.id]}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        <div>
          <button
            type="button"
            className={btn}
            disabled={busy || disabled}
            onClick={() => setShowAddHook((v) => !v)}
          >
            {showAddHook ? 'Cancel webhook' : 'Add webhook'}
          </button>
        </div>

        {showAddHook && (
          <div className="flex flex-col gap-2 rounded-[10px] border border-dashed border-[var(--cl-border)] p-3">
            <input
              className={ctl}
              placeholder="Webhook name"
              value={hookName}
              onChange={(e) => setHookName(e.target.value)}
            />
            <input
              className={ctl}
              placeholder="https://hooks.example.com/metis"
              value={hookUrl}
              onChange={(e) => setHookUrl(e.target.value)}
            />
            <input
              className={ctl}
              type="password"
              autoComplete="off"
              placeholder="Signing secret (optional)"
              value={hookSecret}
              onChange={(e) => setHookSecret(e.target.value)}
            />
            <div className="flex flex-wrap gap-3 pt-1">
              {MEETING_WEBHOOK_EVENTS.map((ev) => (
                <label key={ev} className="flex items-center gap-1.5 text-[11px] text-[color:var(--cl-foreground)]">
                  <input type="checkbox" checked={hookEvents.includes(ev)} onChange={() => toggleEvent(ev)} />
                  {EVENT_LABELS[ev]}
                </label>
              ))}
            </div>
            <div>
              <button type="button" className={primaryBtn} disabled={busy} onClick={() => void submitWebhook()}>
                Save webhook
              </button>
            </div>
          </div>
        )}

        <div className="border-t border-[var(--cl-border)] pt-3">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-[12px] font-medium text-[color:var(--cl-foreground)]">Voice Command Routes</span>
            <button
              type="button"
              className={btn}
              disabled={busy || disabled}
              onClick={() => setShowAddRoute((v) => !v)}
            >
              {showAddRoute ? 'Cancel route' : 'Add route'}
            </button>
          </div>
          {routes.length === 0 ? (
            <p className="text-[11px] text-[color:var(--cl-muted-foreground)]">
              No voice routes yet (for example, &quot;ask claude code&quot; or &quot;send to webhook&quot;).
            </p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {routes.map((route) => (
                <div
                  key={route.id}
                  className="flex items-center justify-between gap-2 rounded-[8px] border border-[var(--cl-border)] bg-white/[0.02] px-3 py-2 text-[11px]"
                >
                  <div className="min-w-0">
                    <span className="font-medium text-[color:var(--cl-foreground)]">&quot;{route.triggerPhrase}&quot;</span>
                    <span className="ml-2 text-[color:var(--cl-muted-foreground)]">
                      [{route.targetKind}] {route.target}
                    </span>
                  </div>
                  <button
                    type="button"
                    className={btn}
                    aria-label={`Remove route ${route.triggerPhrase}`}
                    disabled={busy}
                    onClick={() => onRemoveRoute(route.id)}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          )}
          {showAddRoute && (
            <div className="mt-2 flex flex-col gap-2 rounded-[10px] border border-dashed border-[var(--cl-border)] p-3">
              <input
                className={ctl}
                placeholder="Trigger phrase (e.g. ask claude code)"
                value={routePhrase}
                onChange={(e) => setRoutePhrase(e.target.value)}
              />
              <select
                className={ctl}
                value={routeKind}
                onChange={(e) => setRouteKind(e.target.value === 'webhook' ? 'webhook' : 'cli')}
              >
                <option value="cli">Local CLI target</option>
                <option value="webhook">Webhook URL</option>
              </select>
              <input
                className={ctl}
                placeholder={routeKind === 'cli' ? 'CLI name (e.g. claude)' : 'https://hooks.example.com/voice'}
                value={routeTarget}
                onChange={(e) => setRouteTarget(e.target.value)}
              />
              <div>
                <button type="button" className={primaryBtn} disabled={busy} onClick={() => void submitRoute()}>
                  Save route
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </Section>
  )
}

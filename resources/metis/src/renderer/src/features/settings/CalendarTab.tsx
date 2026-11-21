import { useEffect, useId, useRef, useState } from 'react'
import { Bell, Calendar, CircleCheck, ExternalLink, ShieldCheck, Video } from 'lucide-react'
import type { AuthStatus, PublicSettings } from '@shared/ipc'
import { AgendaView } from '../../components/AgendaView'
import { InlineOrb } from '../../components/AgentStatus'
import { ManagedChip } from '../../ui/ManagedChip'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'
import { ctl } from '../../ui/ctl'
import { patchSettingsChecked } from '../../lib/settings-patch-result'
import { useConfirm } from '../../ui/confirm-context'
import { notificationsView, useSettingsOsState } from './os-state'
import { OsSettingsHint } from './OsSettingsHint'
import { OUTLOOK_SIGN_OUT_CONFIRMATION } from './settings-confirmations'

// ---------------------------------------------------------------------------
// Calendar tab
// ---------------------------------------------------------------------------

// Last Outlook auth status fetched this session — reused on remount so revisiting the Calendar tab
// shows the prior connection state instantly instead of flashing a loading spinner again.
let lastOutlookAuthStatus: AuthStatus | null = null

/** Why a meeting switch is off and locked until Microsoft is connected: each switch carries its own line. */
const NEEDS_MICROSOFT = 'Works once Microsoft is connected.'
/** Connect Microsoft on a device with no IT configuration: both ways forward, in one message. */
const MICROSOFT_NOT_SET_UP =
  "Connect Microsoft needs your organization's app IDs. Enter them under IT setup below, or ask IT to deploy the Métis configuration."

/**
 * Calendar tab: Microsoft / Outlook (Entra SSO) calendar connection plus the meeting notification toggle.
 */
export function CalendarTab({
  settings,
  patch,
  onSignOut
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => Promise<PublicSettings> | void
  /** The app's full log-out (flushes a live meeting, then refreshes the sign-in gate). Without it, the bare IPC. */
  onSignOut?: () => void | Promise<void>
}): JSX.Element {
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(lastOutlookAuthStatus)
  const [outlookBusy, setOutlookBusy] = useState(false)
  const [outlookErr, setOutlookErr] = useState<string | null>(null)
  const [savingOutlook, setSavingOutlook] = useState(false)
  const [clientId, setClientId] = useState(settings.azureClientId || '')
  const [tenantId, setTenantId] = useState(settings.azureTenantId || '')
  const [domain, setDomain] = useState(settings.azureAllowedDomain || '')
  // Guards state writes after unmount — signInOutlook awaits an unbounded OS-level OAuth flow, and the
  // user can switch to another Settings tab (unmounting this tab) before it resolves.
  const mountedRef = useRef(true)
  useEffect(() => {
    return () => {
      mountedRef.current = false
    }
  }, [])

  const refreshOutlook = (): void => {
    void window.toto
      .authStatus()
      .then((v) => {
        if (!mountedRef.current) return
        setAuthStatus(v)
        lastOutlookAuthStatus = v
      })
      .catch(() => {
        if (mountedRef.current) setAuthStatus(null)
      })
  }
  useEffect(refreshOutlook, [])

  // Locked when an org admin manages any of the three Entra IDs — mirrors the disabled+ManagedChip
  // pattern used elsewhere (e.g. temperature/overlayOpacity) so this flow can't falsely claim success
  // while setSettings silently drops the locked keys.
  //
  // `managedKeys` only reflects the flat top-level managed-config `locked` array (see main/store.ts
  // getLockedKeys) — it does NOT cover main/auth.ts's separate nested `{ azure: {...} }` managed-config
  // block, which readConfig() there resolves with HIGHER precedence than these in-app Settings fields.
  // When SSO is configured that way, "Change IDs" below would stay editable and saveOutlookIds would
  // close the form claiming success while readConfig() silently keeps using the managed values. There is
  // no renderer-visible signal that distinguishes "configured via the nested azure block" from
  // "configured via this same form" (authStatus only exposes configured/signedIn/enforced), so — once any
  // SSO config has resolved at all (authStatus.configured) — this form locks rather than risk the
  // false-success case. Trade-off: a genuinely self-serve (non-managed) org also loses the ability to
  // edit its own IDs after the first save; a clearly-locked, honest form beats one that sometimes
  // silently no-ops. The unconfigured first-time setup path is unaffected (configured is false until a
  // config resolves), so self-serve first setup still works exactly as before.
  const azureLocked =
    settings.managedKeys.includes('azureClientId') ||
    settings.managedKeys.includes('azureTenantId') ||
    settings.managedKeys.includes('azureAllowedDomain') ||
    !!authStatus?.configured

  const saveOutlookIds = async (): Promise<void> => {
    if (azureLocked) {
      setOutlookErr('The Microsoft IDs are managed by your organization and cannot be changed here.')
      return
    }
    const ci = clientId.trim()
    const ti = tenantId.trim()
    const dom = domain.trim().replace(/^@/, '')
    if (!ci || !ti || !dom) {
      setOutlookErr('All three fields are required.')
      return
    }
    setSavingOutlook(true)
    setOutlookErr(null)
    try {
      const saved = await patchSettingsChecked(patch, { azureClientId: ci, azureTenantId: ti, azureAllowedDomain: dom })
      if (!mountedRef.current) return
      if (!saved.ok) {
        setOutlookErr(saved.message)
        return
      }
      refreshOutlook()
    } finally {
      if (mountedRef.current) setSavingOutlook(false)
    }
  }

  const signInOutlook = async (): Promise<void> => {
    setOutlookBusy(true)
    setOutlookErr(null)
    try {
      const r = await window.toto.signIn()
      if (!mountedRef.current) return
      if (!r.ok) {
        const notSetUp = authStatus?.configured === false && /not configured/i.test(r.error ?? '')
        setOutlookErr(notSetUp ? MICROSOFT_NOT_SET_UP : r.error || 'Could not connect Microsoft.')
      }
    } catch {
      if (mountedRef.current) setOutlookErr('Could not connect Microsoft. Try again.')
    } finally {
      if (mountedRef.current) setOutlookBusy(false)
    }
    if (mountedRef.current) refreshOutlook()
  }

  // Signing out is uncommon and not undoable from here (sign-in is a full OAuth round trip): ask first (HIG A2).
  const askToConfirm = useConfirm()
  const signOutOutlook = async (): Promise<void> => {
    if (!(await askToConfirm(OUTLOOK_SIGN_OUT_CONFIRMATION))) return
    // Same path as the footer's Log out: flush a live meeting, then refresh the sign-in gate. The bare IPC skipped both.
    try {
      await (onSignOut ? onSignOut() : window.toto.signOut())
    } catch {
      if (mountedRef.current) setOutlookErr("Métis couldn't sign you out. Try again.")
      return
    }
    if (!mountedRef.current) return
    refreshOutlook()
  }

  const connectedPill = (
    <span className="flex shrink-0 items-center gap-1 rounded-full bg-[var(--cl-primary-soft)] px-2.5 py-1 text-[11px] font-medium text-[color:var(--cl-primary)]">
      <CircleCheck size={12} /> Connected
    </span>
  )

  const idField = (
    label: string,
    val: string,
    set: (v: string) => void,
    placeholder: string,
    managedKey: string
  ): JSX.Element => {
    // OR in azureLocked (not just this field's own managedKeys entry) so a config resolved via the
    // nested managed `azure` block — invisible to managedKeys — still disables the input, not just the
    // Save button below.
    const fieldLocked = settings.managedKeys.includes(managedKey) || azureLocked
    return (
      <label className="flex flex-col gap-1">
        <span className="flex items-center gap-1.5 text-[11px] font-medium text-[color:var(--cl-muted-foreground)]">
          {label}
          <ManagedChip keys={settings.managedKeys} k={managedKey} />
        </span>
        <input
          value={val}
          spellCheck={false}
          autoComplete="off"
          placeholder={placeholder}
          disabled={fieldLocked}
          onChange={(e) => set(e.target.value)}
          className={`${ctl} w-full ${fieldLocked ? 'opacity-60' : ''}`}
        />
      </label>
    )
  }

  const isOutlookConnected = !!authStatus?.signedIn
  // Meeting alerts show what the OS allows, with a way to fix it when it refuses (HIG).
  const { osState } = useSettingsOsState()
  const alerts = notificationsView(settings.meetingNotifications ?? true, osState?.notifications)
  const alertsHintId = useId()
  // Both switches need a calendar to act on: until Microsoft is connected each shows off and locked, with its own
  // reason (focusable, so the keyboard reaches it) and the fix. Connecting shows each one's stored value.
  const needsMicrosoft = authStatus !== null && !isOutlookConnected
  const alertsReasonId = useId()
  const autoRecordReasonId = useId()
  const reason = (id: string): JSX.Element => (
    <span id={id} tabIndex={0} className="cl-focus rounded text-[11px] text-[color:var(--cl-muted-foreground)]">
      {NEEDS_MICROSOFT}
    </span>
  )
  const describedByIds = (...ids: Array<string | false>): string | undefined =>
    ids.filter(Boolean).join(' ') || undefined

  return (
    <div className="flex flex-col gap-6">
      {/* Notifications — merged from former Notifications tab */}
      <Section title="Notifications" icon={Bell}>
        <ToggleRow
          label="Meeting alerts"
          on={alerts.on && !needsMicrosoft}
          onChange={(v) => void patch({ meetingNotifications: v })}
          disabled={settings.managedKeys.includes('meetingNotifications') || needsMicrosoft}
          managedChip={settings.managedKeys.includes('meetingNotifications')}
          icon={Bell}
          describedBy={describedByIds(!!alerts.hint && alertsHintId, needsMicrosoft && alertsReasonId)}
        />
        {alerts.hint && <OsSettingsHint id={alertsHintId} text={alerts.hint} pane="notifications" />}
        {needsMicrosoft && reason(alertsReasonId)}
        <ToggleRow
          label="Auto record meetings"
          desc="Start recording when a calendar meeting begins. Needs a connected Microsoft account."
          on={(settings.meetingAutoRecord ?? false) && !needsMicrosoft}
          onChange={(v) => void patch({ meetingAutoRecord: v })}
          disabled={settings.managedKeys.includes('meetingAutoRecord') || needsMicrosoft}
          managedChip={settings.managedKeys.includes('meetingAutoRecord')}
          icon={Video}
          describedBy={describedByIds(needsMicrosoft && autoRecordReasonId)}
        />
        {needsMicrosoft && (
          <div className="flex items-center justify-between gap-3">
            {reason(autoRecordReasonId)}
            <button
              type="button"
              disabled={outlookBusy}
              onClick={() => void signInOutlook()}
              className="no-drag cl-focus shrink-0 rounded-[8px] border border-[var(--cl-input)] px-2.5 py-1.5 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.06] disabled:opacity-50"
            >
              Connect Microsoft
            </button>
          </div>
        )}
      </Section>

      {/* Microsoft / Outlook */}
      <Section title="Microsoft / Outlook" icon={Calendar}>
        <p className="m-0 text-[12px] text-[color:var(--cl-muted-foreground)]">Read-only. Métis never changes your calendar.</p>
        <div className="flex flex-col gap-2">
          {authStatus === null && <InlineOrb kind="connecting" />}

          {isOutlookConnected && (
            <div className="cl-card flex items-center justify-between gap-3 px-3 py-2.5">
              <div className="flex items-center gap-2">
                {connectedPill}
                <span className="text-[12px] text-[color:var(--cl-foreground)]">{authStatus?.email}</span>
              </div>
              <button
                type="button"
                onClick={() => void signOutOutlook()}
                className="no-drag cl-focus rounded-[8px] border border-[var(--cl-input)] px-2.5 py-1.5 text-[12px] text-[color:var(--cl-foreground)] hover:bg-white/[0.06]"
              >
                Sign out
              </button>
            </div>
          )}

          {/* Managed or already configured IDs: the person only ever sees the Connect Microsoft button. */}
          {!isOutlookConnected && authStatus !== null && azureLocked && (
            <div className="flex flex-col gap-2">
              <button
                type="button"
                disabled={outlookBusy}
                onClick={() => void signInOutlook()}
                className="no-drag cl-focus flex items-center justify-center gap-2 rounded-[8px] bg-[var(--cl-primary)] px-3 py-2 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {outlookBusy ? <InlineOrb kind="connecting" /> : null}
                {settings.microsoftAuth === 'skipped' ? 'Sign in with Microsoft' : 'Connect Microsoft'}
              </button>
              {authStatus.domain && (
                <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">
                  Restricted to @{authStatus.domain}.
                </span>
              )}
            </div>
          )}

          {/* IT setup: only when no IDs are managed, behind a disclosure so it never fronts the page. */}
          {authStatus !== null && !azureLocked && (
            <details className="group rounded-[10px] border border-[var(--cl-input)] bg-white/[0.02] p-3">
              <summary className="cl-focus cursor-pointer text-[12px] font-medium text-[color:var(--cl-foreground)]">
                IT setup
              </summary>
              <div className="mt-2.5 flex flex-col gap-2.5">
                <div className="flex items-start gap-2">
                  <ShieldCheck size={14} className="mt-0.5 shrink-0 text-[color:var(--cl-primary)]" />
                  <p className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                    Register an app in{' '}
                    <a
                      href="https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-0.5 text-[color:var(--cl-primary)] underline underline-offset-2"
                    >
                      Microsoft Entra <ExternalLink size={10} />
                    </a>{' '}
                    (platform: Mobile &amp; desktop, redirect:{' '}
                    <code className="rounded bg-white/[0.06] px-1">http://localhost</code>). These are public IDs. No
                    secret needed.
                  </p>
                </div>
                {idField(
                  'Application (client) ID',
                  clientId,
                  setClientId,
                  '00000000-0000-0000-0000-000000000000',
                  'azureClientId'
                )}
                {idField(
                  'Directory (tenant) ID',
                  tenantId,
                  setTenantId,
                  '00000000-0000-0000-0000-000000000000',
                  'azureTenantId'
                )}
                {idField('Allowed email domain', domain, setDomain, 'mantu.com', 'azureAllowedDomain')}
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void saveOutlookIds()}
                    disabled={savingOutlook}
                    className="no-drag cl-focus flex items-center gap-1.5 rounded-[8px] bg-[var(--cl-primary)] px-3 py-1.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                  >
                    {savingOutlook ? <InlineOrb kind="loading" /> : null}
                    Save IDs
                  </button>
                </div>
              </div>
            </details>
          )}

          {outlookErr && (
            <span role="alert" className="text-[11px] text-[color:var(--cl-destructive)]">
              {outlookErr}
            </span>
          )}
        </div>
      </Section>

      {/* Agenda preview — shown once the Outlook calendar is connected */}
      {isOutlookConnected && (
        <Section title="Today's agenda" icon={Calendar}>
          <AgendaView />
        </Section>
      )}
    </div>
  )
}

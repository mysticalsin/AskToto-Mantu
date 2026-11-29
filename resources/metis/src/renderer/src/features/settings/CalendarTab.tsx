import { useEffect, useId, useRef, useState } from 'react'
import { Bell, Calendar, CircleCheck, ExternalLink, MessagesSquare, ShieldCheck, Video } from 'lucide-react'
import type { AuthStatus, PublicSettings } from '@shared/ipc'
import { AgendaView } from '../../components/AgendaView'
import { InlineOrb } from '../../components/AgentStatus'
import { ManagedChip } from '../../ui/ManagedChip'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'
import { ctl } from '../../ui/ctl'
import { patchSettingsChecked } from '../../lib/settings-patch-result'
import { useConfirm } from '../../ui/confirm-context'
import { useAudioDeviceCounts } from '../../components/CaptureRightRow'
import { autoRecordMeetingsControl } from './auto-record-copy'
import { meetingAlertsControl } from './meeting-alerts-copy'
import { notificationsView, useSettingsOsState } from './os-state'
import { OsSettingsHint } from './OsSettingsHint'
import { OUTLOOK_SIGN_OUT_CONFIRMATION } from './settings-confirmations'
import { SIGN_IN_TO_ENABLE, accountSurfaceForMicrosoftAuth } from '@shared/sso-onboarding'
import { microsoftAccountFromStatus } from '../../lib/microsoft-account'
import { teamsChatNoticeDesc } from './teams-notice-copy'

// ---------------------------------------------------------------------------
// Calendar tab
// ---------------------------------------------------------------------------

// Last Outlook auth status fetched this session — reused on remount so revisiting the Calendar tab
// shows the prior connection state instantly instead of flashing a loading spinner again.
let lastOutlookAuthStatus: AuthStatus | null = null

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
  const [showOutlookSetup, setShowOutlookSetup] = useState(false)
  const [savingOutlook, setSavingOutlook] = useState(false)
  const [clientId, setClientId] = useState(settings.azureClientId || '')
  const [tenantId, setTenantId] = useState(settings.azureTenantId || '')
  const [domain, setDomain] = useState(settings.azureAllowedDomain || '')
  // Guards state writes after unmount — signInOutlook awaits an unbounded OS-level OAuth flow, and the
  // user can switch to another Settings tab (unmounting this tab) before it resolves.
  const mountedRef = useRef(true)
  useEffect(() => {
    // StrictMode runs cleanup once on mount. Reset the flag or the first status read is dropped and the card stays a spinner.
    mountedRef.current = true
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
      setOutlookErr('Microsoft sign-in IDs are managed by your organization and cannot be changed here.')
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
      setShowOutlookSetup(false)
    } finally {
      if (mountedRef.current) setSavingOutlook(false)
    }
  }

  const signInOutlook = async (): Promise<void> => {
    if (accountSurfaceForMicrosoftAuth(settings.microsoftAuth)) return
    setOutlookBusy(true)
    setOutlookErr(null)
    try {
      const r = await window.toto.signIn()
      if (!mountedRef.current) return
      if (!r.ok) setOutlookErr(r.error || 'Sign-in failed.')
    } catch {
      if (mountedRef.current) setOutlookErr('Sign-in failed. Try again.')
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

  const account = microsoftAccountFromStatus(authStatus)
  const isOutlookConnected = account?.signedIn === true
  const accountSurface = accountSurfaceForMicrosoftAuth(settings.microsoftAuth)
  // Meeting alerts show what the OS allows, with a way to fix it when it refuses (HIG).
  // Without Microsoft sign-in there is no calendar to alert on, so the row stays off and does not write.
  const { osState } = useSettingsOsState()
  const alerts = notificationsView(settings.meetingNotifications ?? false, osState?.notifications)
  const alertsManaged = settings.managedKeys.includes('meetingNotifications')
  const audioDevices = useAudioDeviceCounts()
  const autoRecord = autoRecordMeetingsControl({
    signedIn: authStatus === null ? null : authStatus.signedIn === true,
    savedOn: settings.meetingAutoRecord === true,
    managed: settings.managedKeys.includes('meetingAutoRecord'),
    noAudio: audioDevices == null ? null : audioDevices.input === 0 && audioDevices.output === 0
  })
  const alertsControl = meetingAlertsControl({
    savedOn: settings.meetingNotifications === true,
    signedIn: authStatus === null ? null : authStatus.signedIn === true,
    osOn: alerts.on,
    managed: alertsManaged
  })
  const alertsHintId = useId()

  return (
    <div className="flex flex-col gap-6">
      {/* Notifications — merged from former Notifications tab */}
      <Section title="Notifications" icon={Bell}>
        <ToggleRow
          label="Meeting alerts"
          on={alertsControl.on}
          onChange={(v) => {
            if (!alertsControl.writes) return
            void patch({ meetingNotifications: v })
          }}
          disabled={alertsControl.disabled}
          managedChip={alertsControl.managedChip}
          icon={Bell}
          describedBy={!alertsControl.desc && alerts.hint ? alertsHintId : undefined}
        >
          {alertsControl.desc ? (
            <p className="m-0 mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
              {alertsControl.desc}
            </p>
          ) : null}
        </ToggleRow>
        {!alertsControl.desc && alerts.hint && (
          <OsSettingsHint id={alertsHintId} text={alerts.hint} pane="notifications" />
        )}
        <ToggleRow
          label="Auto record meetings"
          desc={!autoRecord.writes && !autoRecord.managedChip ? undefined : autoRecord.desc}
          on={autoRecord.on}
          onChange={(v) => {
            if (!autoRecord.writes) return
            void patch({ meetingAutoRecord: v })
          }}
          disabled={autoRecord.disabled}
          managedChip={autoRecord.managedChip}
          icon={Video}
        >
          {!autoRecord.writes && !autoRecord.managedChip ? (
            <p className="m-0 mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
              {autoRecord.desc}
            </p>
          ) : null}
        </ToggleRow>
        <ToggleRow
          label="Tell the Teams meeting chat"
          on={settings.teamsChatNotice === true}
          onChange={(v) => void patch({ teamsChatNotice: v })}
          disabled={settings.managedKeys.includes('teamsChatNotice')}
          managedChip={settings.managedKeys.includes('teamsChatNotice')}
          icon={Calendar}
        >
          <p className="m-0 mt-1 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
            {teamsChatNoticeDesc({
              signedIn: authStatus === null ? null : authStatus.signedIn === true,
              noAudio: audioDevices == null ? null : audioDevices.input === 0 && audioDevices.output === 0
            })}
          </p>
        </ToggleRow>
      </Section>

      {/* Microsoft / Outlook */}
      <Section title="Microsoft / Outlook" icon={Calendar}>
        <div className="flex flex-col gap-2">
          {authStatus === null && <InlineOrb kind="connecting" />}

          {isOutlookConnected && (
            <div className="cl-card flex items-center justify-between gap-3 px-3 py-2.5">
              <div className="flex items-center gap-2">
                {connectedPill}
                <span className="text-[12px] text-[color:var(--cl-foreground)]">{account?.email}</span>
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

          {accountSurface ? (
            <p className="text-[12px] text-[color:var(--cl-muted-foreground)]">{SIGN_IN_TO_ENABLE}</p>
          ) : !isOutlookConnected && authStatus?.configured && !showOutlookSetup ? (
            <div className="flex flex-col gap-2">
              <button
                type="button"
                disabled={outlookBusy}
                onClick={() => void signInOutlook()}
                className="no-drag cl-focus flex items-center justify-center gap-2 rounded-[8px] bg-[var(--cl-primary)] px-3 py-2 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                {outlookBusy ? <InlineOrb kind="connecting" /> : null}
                Connect Microsoft account
              </button>
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-[color:var(--cl-muted-foreground)]">
                  Restricted to @{authStatus.domain}.
                </span>
                <button
                  type="button"
                  onClick={() => setShowOutlookSetup(true)}
                  className="no-drag cl-focus text-[11px] text-[color:var(--cl-muted-foreground)] underline underline-offset-2 hover:text-[color:var(--cl-foreground)]"
                >
                  Change IDs
                </button>
              </div>
            </div>
          ) : null}

          {/* Paste-in setup — shown when not configured, or when user clicks "Change IDs" */}
          {authStatus !== null && (!authStatus.configured || showOutlookSetup) && (
            <div className="flex flex-col gap-2.5 rounded-[10px] border border-[var(--cl-input)] bg-white/[0.02] p-3">
              <div className="flex items-start gap-2">
                <ShieldCheck size={14} className="mt-0.5 shrink-0 text-[color:var(--cl-primary)]" />
                <p className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                  Paste the application ID, the directory ID, and the allowed email domain from your organization’s{' '}
                  <a
                    href="https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-0.5 text-[color:var(--cl-primary)] underline underline-offset-2"
                  >
                    Microsoft sign-in setup. <ExternalLink size={10} />
                  </a>{' '}
                  No secret is needed. The sign-in page must return to{' '}
                  <code className="rounded bg-white/[0.06] px-1">http://localhost</code>.
                </p>
              </div>
              {azureLocked && (
                <p className="flex items-center gap-1.5 text-[11px] leading-snug text-[color:var(--color-accent-text)]">
                  <ShieldCheck size={11} className="shrink-0" />
                  Microsoft sign-in is already configured for this app. These IDs are locked here. Contact your admin to
                  change them.
                </p>
              )}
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
              {idField('Allowed email domain', domain, setDomain, 'company.com', 'azureAllowedDomain')}
              {outlookErr && (
                <span role="alert" className="text-[11px] text-[color:var(--cl-destructive)]">
                  {outlookErr}
                </span>
              )}
              {!azureLocked && (!clientId.trim() || !tenantId.trim() || !domain.trim()) && (
                <p className="m-0 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                  Fill in all three first.
                </p>
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void saveOutlookIds()}
                  disabled={
                    savingOutlook ||
                    azureLocked ||
                    !clientId.trim() ||
                    !tenantId.trim() ||
                    !domain.trim()
                  }
                  title={
                    !clientId.trim() || !tenantId.trim() || !domain.trim()
                      ? 'Fill in all three first.'
                      : undefined
                  }
                  className="no-drag cl-focus flex items-center gap-1.5 rounded-[8px] bg-[var(--cl-primary)] px-3 py-1.5 text-[12px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  {savingOutlook ? <InlineOrb kind="loading" /> : null}
                  Save IDs
                </button>
                {showOutlookSetup && (
                  <button
                    type="button"
                    onClick={() => {
                      setShowOutlookSetup(false)
                      setOutlookErr(null)
                    }}
                    className="no-drag cl-focus rounded-[8px] px-2.5 py-1.5 text-[12px] text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Sign-in error — only when the setup form is closed (form shows its own error inline) */}
          {outlookErr && authStatus?.configured && !showOutlookSetup && (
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

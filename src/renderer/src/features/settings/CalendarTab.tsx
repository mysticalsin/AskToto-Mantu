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
import { SIGN_IN_TO_ENABLE, accountSurfaceForMicrosoftAuth } from '@shared/sso-onboarding'
import { microsoftAccountFromStatus } from '../../lib/microsoft-account'
import { TEAMS_NOTICE_TEXT } from '@shared/teams-chat-notice'
import { useAdminSettings } from './settings-visibility'

// ---------------------------------------------------------------------------
// Calendar tab
// ---------------------------------------------------------------------------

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
  // The Microsoft app ids (Entra client, tenant, domains) are set once by IT (specs/006-settings-focus, D-5).
  const admin = useAdminSettings()
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null)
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

  const refreshOutlook = (): void => {
    void window.toto
      .authStatus()
      .then((v) => {
        if (!mountedRef.current) return
        setAuthStatus(v)
      })
      .catch(() => {
        if (mountedRef.current) setAuthStatus(null)
      })
  }
  // Development mounts the page twice. The flag has to be true again on the second run, or the
  // status read is dropped and this card stays on the loading mark.
  useEffect(() => {
    mountedRef.current = true
    refreshOutlook()
    return () => {
      mountedRef.current = false
    }
  }, [])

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
    <span className="flex shrink-0 items-center gap-1 rounded-full bg-[var(--cl-primary-soft)] px-2.5 py-1 text-[11px] font-medium text-[color:var(--color-accent-text)]">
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
  const { osState } = useSettingsOsState()
  const alerts = notificationsView(settings.meetingNotifications ?? false, osState?.notifications)
  const alertsHintId = useId()
  const teamsNotice =
    'On by default. When you start Listen and the call window shows a Teams meeting from your calendar, ' +
    `Métis posts the Mantu recording and consent notice ("${TEAMS_NOTICE_TEXT}") with your selected language in that meeting's chat, as you. ` +
    'Once per meeting. Needs the ChatMessage.Send permission for the Métis app. ' +
    'If the call cannot be matched, nothing is posted and Métis tells you.'

  return (
    <div className="flex flex-col gap-6">
      {/* Notifications — merged from former Notifications tab */}
      <Section title="Notifications" icon={Bell}>
        <ToggleRow
          label="Meeting alerts"
          on={alerts.on}
          onChange={(v) => void patch({ meetingNotifications: v })}
          disabled={settings.managedKeys.includes('meetingNotifications')}
          icon={Bell}
          describedBy={alerts.hint ? alertsHintId : undefined}
        />
        {alerts.hint && <OsSettingsHint id={alertsHintId} text={alerts.hint} pane="notifications" />}
        <ToggleRow
          label="Auto record meetings"
          desc="Automatically start recording when a calendar meeting begins. When off, Meeting alerts asks if you want to record."
          on={settings.meetingAutoRecord ?? false}
          onChange={(v) => void patch({ meetingAutoRecord: v })}
          disabled={settings.managedKeys.includes('meetingAutoRecord')}
          icon={Video}
        />
        <ToggleRow
          label="Tell the Teams meeting chat"
          desc={teamsNotice}
          on={settings.teamsChatNotice === true}
          onChange={(v) => void patch({ teamsChatNotice: v, teamsChatNoticeSetByUser: true })}
          disabled={settings.managedKeys.includes('teamsChatNotice')}
          icon={Calendar}
        />
        {/* No presence service, no join: promise nothing that cannot happen. */}
        {!!settings.teamsPresenceUrl?.trim() && !!settings.teamsPresenceScope?.trim() && (
          <ToggleRow
            label="Join the call as Métis"
            desc="Always on (legal minimum) for Microsoft Teams. Métis joins as a visible participant and asks for recording consent. On other calls, tell the others yourself."
            on={true}
            onChange={() => {}}
            disabled={true}
            icon={Video}
          />
        )}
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
                {admin && (
                  <button
                    type="button"
                    onClick={() => setShowOutlookSetup(true)}
                    className="no-drag cl-focus text-[11px] text-[color:var(--cl-muted-foreground)] underline underline-offset-2 hover:text-[color:var(--cl-foreground)]"
                  >
                    Change IDs
                  </button>
                )}
              </div>
            </div>
          ) : null}

          {/* Without administrator settings, an unconfigured copy says who sets it up instead of asking for ids. */}
          {!admin && authStatus !== null && !authStatus.configured && (
            <p className="m-0 text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
              Microsoft sign-in is not set up on this copy of Métis yet. Your IT team sets it up, or turn on Show
              administrator settings in About to enter the app ids.
            </p>
          )}

          {/* Paste-in setup — shown when not configured, or when user clicks "Change IDs" */}
          {admin && authStatus !== null && (!authStatus.configured || showOutlookSetup) && (
            <div className="flex flex-col gap-2.5 rounded-[10px] border border-[var(--cl-input)] bg-white/[0.02] p-3">
              <div className="flex items-start gap-2">
                <ShieldCheck size={14} className="mt-0.5 shrink-0 text-[color:var(--color-accent-text)]" />
                <p className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                  Register an app in{' '}
                  <a
                    href="https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-0.5 text-[color:var(--color-accent-text)] underline underline-offset-2"
                  >
                    Microsoft Entra <ExternalLink size={10} />
                  </a>{' '}
                  (platform: Mobile &amp; desktop, redirect:{' '}
                  <code className="rounded bg-white/[0.06] px-1">http://localhost</code>). These are public IDs. No
                  secret needed.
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
              {idField('Allowed email domains', domain, setDomain, 'mantu.com, amaris.com', 'azureAllowedDomain')}
              {outlookErr && (
                <span role="alert" className="text-[11px] text-[color:var(--cl-destructive)]">
                  {outlookErr}
                </span>
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void saveOutlookIds()}
                  disabled={savingOutlook || azureLocked}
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

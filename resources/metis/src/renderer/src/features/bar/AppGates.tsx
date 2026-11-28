import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type {
  AuthStatus,
  LicenseGateVerdict,
  ProfileRecoveryResult,
  PublicSettings,
  SettingsPatch,
  SignInResult
} from '@shared/ipc'
import type { ProviderId } from '@shared/providers'
import type { OpenTab } from '../../lib/app-launch'
import type { RendererView } from '@shared/renderer-view'
import { LicenseGate } from '../../components/LicenseGate'
import { SignInWall } from '../../components/SignInWall'
import { OnboardingV2 } from '../../components/OnboardingExperience'
import { Panel } from '../../components/Panel'
import { AgentStatus } from '../../components/AgentStatus'
import { SettingsSheet } from '../../ui/PanelLoading'
import { isOnboardingBoot, provisionalOnboardingSettings } from '../../lib/onboarding-boot'
import { signInWallRequired } from '@shared/sso-onboarding'
import { DEMO } from '../../lib/app-demo'
import { useWindowDrag } from '../../lib/window-drag'

type WindowDrag = ReturnType<typeof useWindowDrag>

export interface AppBootInput {
  licenseEnforced: boolean
  settings: PublicSettings | null
  auth: { status: AuthStatus | null }
  bootError: string | null
  refresh: () => Promise<void>
}

export function useAppBootGates(input: AppBootInput) {
  const { licenseEnforced, settings, auth, bootError, refresh } = input
  const [bootSlow, setBootSlow] = useState(false)
  const [licenseGate, setLicenseGate] = useState<LicenseGateVerdict | null>(null)
  useEffect(() => {
    if (!licenseEnforced) {
      setLicenseGate(null)
      return
    }
    let cancelled = false
    // FITO-185-X: bound license:gate — a hung invoke must not pin the post-boot Loading strip forever.
    // Fail-open (allowed:true) on timeout/reject so Reload/bar can paint; LicenseGate still shows when
    // a real verdict says !allowed.
    const failOpen: LicenseGateVerdict = { gateEnabled: true, allowed: true }
    const timer = window.setTimeout(() => {
      if (!cancelled) setLicenseGate(failOpen)
    }, 5000)
    void window.toto
      .licenseGate()
      .then(
        (v) => {
          if (!cancelled) setLicenseGate(v)
        },
        () => {
          if (!cancelled) setLicenseGate(failOpen)
        }
      )
      .finally(() => {
        window.clearTimeout(timer)
      })
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [licenseEnforced])
  // Re-fetches the verdict AND the underlying settings (a successful activation changes both
  // licenseServerUrl and the server-authoritative license fields) — used by LicenseGate's Activate and
  // Retry actions. The gate drops on its own, once `licenseGate.allowed` flips true, on the next render.
  const recheckLicenseGate = useCallback(async () => {
    const [verdict] = await Promise.all([window.toto.licenseGate(), refresh()])
    setLicenseGate(verdict)
  }, [refresh])

  // FITO-185-X: mid-wait Reload on post-onboarding Loading strip (hooks must stay above early returns).
  useEffect(() => {
    const pendingLicense = licenseEnforced && licenseGate == null
    const onStrip = DEMO == null && !isOnboardingBoot(settings) && (auth.status == null || pendingLicense) && !bootError
    if (!onStrip) {
      setBootSlow(false)
      return
    }
    const t = window.setTimeout(() => setBootSlow(true), 5000)
    return () => window.clearTimeout(t)
  }, [settings, auth.status, licenseEnforced, licenseGate, bootError])
  return { licenseGate, recheckLicenseGate, bootSlow }
}

export interface AppGateProps {
  licenseEnforced: boolean
  licenseGate: LicenseGateVerdict | null
  recheckLicenseGate: () => Promise<void>
  settings: PublicSettings | null
  windowDrag: WindowDrag
  setRoot: (el: HTMLElement | null) => void
  ssoDismissed: boolean
  auth: {
    status: AuthStatus | null
    bootError: string | null
    signIn: () => Promise<SignInResult>
    refresh: () => Promise<void>
  }
  view: RendererView
  settingsBody: ReactNode
  setSsoDismissed: (dismissed: boolean) => void
  openSettings: (tab?: OpenTab, notice?: string) => void
  saveKey: (provider: ProviderId, key: string) => Promise<void>
  recoverEncryptedProfile: () => Promise<ProfileRecoveryResult>
  patch: (p: SettingsPatch) => Promise<PublicSettings>
  refresh: () => Promise<void>
  bootError: string | null
  settingsBootError: string | null
  bootSlow: boolean
}

export function renderAppGate(props: AppGateProps): JSX.Element | null {
  const {
    licenseEnforced,
    licenseGate,
    recheckLicenseGate,
    settings,
    windowDrag,
    setRoot,
    ssoDismissed,
    auth,
    view,
    settingsBody,
    setSsoDismissed,
    openSettings,
    saveKey,
    recoverEncryptedProfile,
    patch,
    refresh,
    bootError,
    settingsBootError,
    bootSlow
  } = props
  // A license-gate verdict is only ever pending when the gate itself is on (default off) — and
  // settings.licenseGateEnabled is already known the moment `settings` resolves, so this adds no extra
  // wait for the common case of an unlicensed build.
  const licenseGatePending = licenseEnforced && licenseGate == null

  // FITO-185-I: exclusive first-run must paint Act 1 (or at least the poster bed) WITHOUT waiting for
  // settings/auth IPC. Missing settings ≡ onboarding not done (same fail-closed as main's
  // onboardingExclusiveLive). Live settings replace provisional defaults when getSettings lands.
  const onboardingBoot = isOnboardingBoot(settings)
  const onboardingSettings = settings ?? provisionalOnboardingSettings()

  // License gate — outranks SSO and onboarding below: a revoked or unlicensed device must learn that
  // before it ever burns an SSO sign-in round trip (or sits behind onboarding). Only ever renders when
  // the gate is on (settings.licenseGateEnabled) AND the verdict says this device isn't allowed to run.
  if (DEMO == null && licenseEnforced && licenseGate && !licenseGate.allowed) {
    return (
      <div ref={setRoot} {...windowDrag} className="flex w-full flex-col gap-2 p-1.5">
        <Panel>
          <LicenseGate
            settings={settings as PublicSettings}
            reason={licenseGate.reason}
            onRecheck={recheckLicenseGate}
          />
        </Panel>
      </div>
    )
  }

  // Azure AD gate — after the tour, blocks the app when SSO is configured OR enforced
  // (managed-config/env requireAuth, sticky-configured — see AuthStatus.enforced) and the user
  // isn't signed in. First-run does not take this return: the lady paints first, and Next is
  // what reaches Sign-to-Metis inside the tour, before a later scene can save. There is no Skip
  // on that wall. A finished tour still hits this gate so a signed-out seat cannot use the app.
  const signInRequired =
    !ssoDismissed &&
    settings?.microsoftAuth !== 'skipped' &&
    !!auth.status &&
    signInWallRequired({
      configured: auth.status.configured,
      enforced: auth.status.enforced,
      signedIn: auth.status.signedIn,
      microsoftAuth: settings?.microsoftAuth,
      dismissed: ssoDismissed
    })
  const signInGate = (status: NonNullable<typeof auth.status>): JSX.Element => {
    // MQA-066: keep the Settings escape reachable when an organization has enforcement enabled but has
    // not supplied its Entra IDs. Main permits only the three bootstrap fields in this state.
    if (view === 'settings') {
      return (
        <div ref={setRoot} {...windowDrag} className="flex h-full min-h-0 w-full flex-col gap-2 p-1.5">
          <SettingsSheet>{settingsBody}</SettingsSheet>
        </div>
      )
    }
    return (
      <div ref={setRoot} className="onboard-stage onboard-stage--portal-open onboard-exclusive-lock">
        <div className="onboard-portal-content relative z-10 flex h-full min-h-0 w-full flex-col">
          <SignInWall
            status={status}
            onSignIn={auth.signIn}
            onDismiss={() => setSsoDismissed(true)}
            onOpenSettings={() =>
              openSettings('meetings', 'Enter your organization’s Microsoft sign-in IDs here, then sign in.')
            }
          />
        </div>
      </div>
    )
  }
  if (signInRequired && auth.status && DEMO == null && !onboardingBoot) return signInGate(auth.status)

  // Onboarding gate FIRST (before the loading strip). Do not block Act 1 on settings==null / auth.
  if (onboardingBoot && DEMO == null) {
    // Auth has a bounded 15-second boot budget. Without this recovery surface, a failed final auth
    // probe leaves Ready permanently disabled as “Checking…” even though the user has no way to retry.
    // Keep onboarding fail-closed, but make recovery explicit and never expose the native error text.
    if (auth.status === null && auth.bootError) {
      return (
        <div
          ref={setRoot}
          className="onboard-exclusive-lock flex h-full min-h-0 w-full items-center justify-center p-6"
        >
          <Panel>
            <div className="flex max-w-sm flex-col items-center gap-3 px-4 py-5 text-center">
              <h1 className="m-0 text-[18px] font-semibold text-[color:var(--color-ink)]">
                Métis needs to check access
              </h1>
              <p className="m-0 text-[12px] leading-snug text-[color:var(--color-ink-3)]">
                Your setup is still here. Retry the secure access check, or reload Métis if it keeps failing.
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => void auth.refresh()}
                  className={
                    'no-drag focus-ring rounded-lg bg-[var(--color-accent)] px-3.5 py-1.5 text-[12px] ' +
                    'font-medium text-white hover:brightness-110'
                  }
                >
                  Try again
                </button>
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className={
                    'no-drag focus-ring rounded-lg border border-white/15 px-3.5 py-1.5 text-[12px] ' +
                    'font-medium text-[color:var(--color-ink)] hover:bg-white/[0.08]'
                  }
                >
                  Reload
                </button>
              </div>
            </div>
          </Panel>
        </div>
      )
    }
    if (view === 'settings' && settings) {
      return (
        <div ref={setRoot} className="onboard-exclusive-lock flex h-full min-h-0 w-full flex-col gap-2 p-1.5">
          <SettingsSheet>{settingsBody}</SettingsSheet>
        </div>
      )
    }
    // Poster bed is always under #boot-bed / hero; sync OnboardingV2 so Suspense never masks a stalled chunk.
    return (
      <div ref={setRoot} className="onboard-stage onboard-stage--portal-open onboard-exclusive-lock">
        <div className="onboard-portal-content relative z-10 flex h-full min-h-0 w-full flex-col">
          <OnboardingV2
            settings={onboardingSettings}
            saveKey={saveKey}
            recoverEncryptedProfile={recoverEncryptedProfile}
            patch={patch}
            onOpenAiSettings={() => openSettings('ai')}
            onDone={() => void refresh()}
            authReady={auth.status !== null}
            signInRequired={Boolean(signInRequired)}
            authStatus={auth.status}
            onSignIn={auth.signIn}
            onOpenSettings={() =>
              openSettings('meetings', 'Enter your organization’s Microsoft sign-in IDs here, then sign in.')
            }
          />
        </div>
      </div>
    )
  }

  // Post-onboarding only: until auth (and optional license) resolve, slim loading strip — never an
  // interactive bar. DEMO bypasses so screenshots still work. Exclusive Act 1 never reaches here.
  // FITO-185-N: isOnboardingBoot already ORs ?exclusiveOnboarding=1 from main — belt keep strip off.
  if (DEMO == null && !isOnboardingBoot(settings) && (auth.status == null || licenseGatePending)) {
    // Boot load exhausted its retries without ever resolving (persistent getSettings/authStatus failure).
    // Show an actionable card with a Reload instead of spinning forever.
    if (bootError) {
      return (
        <div ref={setRoot} {...windowDrag} className="w-full p-1.5">
          <div className="glass flex w-full flex-col gap-2 rounded-2xl px-4 py-3.5 text-center">
            <span className="font-ui text-[13px] font-medium text-[color:var(--color-ink)]">Métis couldn’t start</span>
            <span className="font-ui text-[11px] leading-snug text-[color:var(--color-ink-3)]">
              {/* Attribute to whichever subsystem actually failed — settingsBootError takes priority in
                  the ?? above, so mirror that same check here instead of hardcoding "settings" copy. */}
              {settingsBootError ? 'Couldn’t load your settings.' : 'Couldn’t sign you in.'} {bootError}
            </span>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className={
                'no-drag focus-ring mx-auto mt-0.5 rounded-lg bg-[var(--color-accent)] px-3.5 py-1.5 ' +
                'text-[12px] font-medium text-white hover:brightness-110'
              }
            >
              Reload
            </button>
          </div>
        </div>
      )
    }
    if (bootSlow) {
      return (
        <div ref={setRoot} {...windowDrag} className="w-full p-1.5">
          <div className="glass flex w-full items-center gap-2 rounded-full px-4 py-2">
            <AgentStatus kind="loading" size="inline" caption />
            <button
              type="button"
              onClick={() => window.location.reload()}
              className={
                'no-drag focus-ring ml-auto rounded-lg bg-[var(--color-accent)] px-3 py-1 text-[12px] ' +
                'font-medium text-white hover:brightness-110'
              }
            >
              Reload
            </button>
          </div>
        </div>
      )
    }
    return (
      <div ref={setRoot} {...windowDrag} className="w-full p-1.5">
        <div className="glass flex h-[38px] w-full items-center rounded-full px-4">
          <AgentStatus kind="loading" size="inline" caption />
        </div>
      </div>
    )
  }
  return null
}

export function AppGateView(props: AppGateProps): JSX.Element | null {
  return renderAppGate(props)
}

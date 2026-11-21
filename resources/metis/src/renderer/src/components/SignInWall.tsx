import { useEffect, useRef, useState } from 'react'
import { ShieldCheck, AlertCircle, X } from 'lucide-react'
import { AgentStatus, InlineOrb } from './AgentStatus'
import type { AuthStatus, SignInResult } from '@shared/ipc'
import { ALLOW_TEMP_SSO_SKIP } from '@shared/temporary-sso-skip'
import { MantuLogo } from './MantuLogo'

function MsLogo({ size = 16 }: { size?: number }): JSX.Element {
  const g = size / 2 - 1
  return (
    <svg width={size} height={size} viewBox="0 0 21 21" aria-hidden="true">
      <rect x="0" y="0" width={g} height={g} fill="#F25022" />
      <rect x={g + 2} y="0" width={g} height={g} fill="#7FBA00" />
      <rect x="0" y={g + 2} width={g} height={g} fill="#00A4EF" />
      <rect x={g + 2} y={g + 2} width={g} height={g} fill="#FFB900" />
    </svg>
  )
}

/**
 * Turn a raw Entra sign-in error into one friendly, actionable line. The raw strings come from
 * main/auth.ts signIn() (timeout, wrong-tenant, wrong-domain) and from MSAL / the loopback server
 * (cancelled, no code, network). Keep the already-specific org/domain messages verbatim.
 */
function friendlyAuthError(raw: string, domainLabel: string): string {
  const e = raw.toLowerCase()
  if (/outside your organization/.test(e))
    return `That account isn't part of ${domainLabel}. Pick your ${domainLabel} work account in the browser.`
  if (/use your @/.test(e)) return raw // already names the exact domain to use
  if (/timed out|timeout/.test(e)) return 'The sign-in window timed out or was closed. Click to try again.'
  if (/no authorization code|cancel|denied|access_denied/.test(e))
    return 'Sign-in was cancelled before it finished. Click to try again.'
  if (/network|fetch failed|enotfound|econnrefused|getaddrinfo|offline|dns|socket|network_error/.test(e))
    return 'Could not reach Microsoft. Check your connection and try again.'
  if (/invalid state/.test(e)) return "Sign-in couldn't be verified for security. Try again."
  return raw
}

/** Hard gate shown when Azure SSO is configured but the user is not signed in. Blocks all app use. */
export function SignInWall({
  status,
  onSignIn,
  onOpenSettings,
  onSkip,
  allowSkip
}: {
  status: AuthStatus
  onSignIn: () => Promise<SignInResult>
  /** MQA-066: opens Settings OVER this wall (App.tsx renders it in place of the wall when view is
   *  'settings'). Without a route out of here, the not-configured remedy below names a screen the wall
   *  itself makes unreachable — and on a machine whose managed-config sets requireAuth with no tenant,
   *  that is the whole app. */
  onOpenSettings?: () => void
  /** Leave the wall without a Microsoft round trip. The name is required. */
  onSkip?: (name: string) => void | Promise<{ ok: boolean; error?: string } | void>
  /** When false, Skip and close stay on this wall. When omitted, the build-time flag and orgLock decide. */
  allowSkip?: boolean
}): JSX.Element {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [displayName, setDisplayName] = useState('')
  // Set alongside the not-configured error so the remedy is a button, not a sentence about a screen.
  const [showSetup, setShowSetup] = useState(false)
  // MQA-107 escape hatch. `idle` → show the subtle reset link; `confirm` → a one-line confirm; `busy` →
  // the reset is running. Kept separate from `busy` (sign-in) so a stuck sign-in and a reset never race.
  const [resetPhase, setResetPhase] = useState<'idle' | 'confirm' | 'busy'>('idle')
  const domainLabel = status.domain ? `@${status.domain}` : 'your organization'
  const nameReady = displayName.trim().length > 0
  const showSkip = (allowSkip ?? ALLOW_TEMP_SSO_SKIP) && status.orgLock === false
  const skip = async (): Promise<void> => {
    if (!showSkip) return
    const result = await onSkip?.(displayName.trim())
    if (result && result.ok === false) setErr(result.error || 'Could not skip sign-in.')
  }
  const dismiss = (): void => {
    if (resetPhase === 'confirm') {
      setResetPhase('idle')
      return
    }
    if (typeof window === 'undefined') return
    void window.toto.hide()
  }
  useEffect(() => {
    if (resetPhase !== 'confirm') return
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setResetPhase('idle')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [resetPhase])
  // The attempt that owns the wall. Cancel and the next click each start a new one, so a result that comes back for
  // an older attempt (the cancelled flow settling in main) is dropped instead of clearing busy or showing its error.
  const attempt = useRef(0)
  const go = async (): Promise<void> => {
    const id = ++attempt.current
    setBusy(true)
    setErr(null)
    let r: SignInResult
    try {
      r = await onSignIn()
    } catch (e) {
      r = { ok: false, error: e instanceof Error ? e.message : 'Sign-in failed.' }
    }
    if (id !== attempt.current) return
    setBusy(false)
    if (!r.ok) {
      setErr(friendlyAuthError(r.error || 'Sign-in failed.', domainLabel))
    } else if (r.configured === false) {
      // signIn() short-circuited: `ok:true` here means "nothing to do" (SSO isn't actually
      // configured), NOT "you're signed in" — this wall is only shown because sign-in is still
      // enforced (e.g. sticky-configured from a genuine prior sign-in, or org policy). Treating this
      // as success would silently strand the user behind the wall with a stopped spinner and no
      // feedback or way forward.
      //
      // MQA-066: the remedy names Settings → Calendar, which is where the Entra client/tenant/domain
      // fields actually live — there is no "Account" tab, so the old copy pointed at a screen that does
      // not exist, from behind a wall that made every Settings route unreachable anyway. The button
      // below is the route; main permits exactly those three fields to be written from this state.
      setErr(
        "Microsoft sign-in isn't set up on this device yet. Add your organization's IDs in Settings → Calendar, or contact your admin."
      )
      setShowSetup(true)
    }
  }
  /** Bails out of a stuck or abandoned browser sign-in: main closes its loopback server and frees its single-flight
   *  latch, so the next click starts a fresh flow instead of waiting out the full timeout. */
  const cancel = (): void => {
    attempt.current += 1
    void window.toto.cancelSignIn().catch(() => undefined)
    setBusy(false)
    setErr(null)
  }

  // MQA-107 — the ledger's own remedy item 2. A well-formed but factually-WRONG self-serve tenant GUID (a
  // digit-swap typo, or someone else's tenant) passes the shape check, so `configured` is true and this
  // wall is up, yet every sign-in fails the tenant compare and the Settings ID fields lock behind the wall
  // — an unrecoverable in-app brick. Offer the escape hatch ONLY when enforcement is self-serve, never for
  // an IT/env-locked fleet: gate on no live session AND `!enforced` (env/managed requireAuth and
  // sticky-configured all set `enforced`; a self-serve config that has never signed in does not). The main
  // process re-checks every gate independently in main/auth.ts (resetSelfServeSso) — including admin-trusted
  // managed-config, which is not distinguishable from this side — so a fleet lock can never be cleared here.
  const canReset = !status.signedIn && !status.enforced
  /** Clear a bricked self-serve Microsoft sign-in setup, then re-bootstrap into the now-usable state. */
  const doReset = async (): Promise<void> => {
    setResetPhase('busy')
    setErr(null)
    try {
      // signOut() with no live session routes to main/auth.ts's escape hatch, which clears the self-serve
      // azure* Settings (the only in-app path that can, since settingsSet is blocked by requireAuth here).
      await window.toto.signOut()
      const next = await window.toto.authStatus()
      if (next.configured || next.enforced) {
        // Refused or ineffective: enforcement is admin-managed or env-forced, not self-serve. Say so
        // plainly rather than leaving a dead button — this is the IT-locked fleet the gate protects.
        setResetPhase('idle')
        setErr('Microsoft sign-in is managed by your administrator and can’t be reset here. Contact your IT admin.')
        return
      }
      // Self-serve setup cleared — reload so the whole app re-bootstraps and App.tsx drops this wall on its
      // fresh authStatus read, instead of waiting on the 5-minute auth poll. Rare, deliberate recovery.
      window.location.reload()
    } catch (e) {
      setResetPhase('idle')
      setErr(friendlyAuthError(e instanceof Error ? e.message : 'Reset failed.', domainLabel))
    }
  }
  return (
    <div className="signin-exclusive-fill cl-root fade-up relative flex min-h-[360px] w-full flex-col items-center justify-center gap-7 overflow-hidden rounded-2xl border border-[var(--cl-border)] p-8 text-center">
      {allowSkip === true && (
        <button
          type="button"
          aria-label="Close onboarding"
          className="onboard-close focus-ring fixed left-4 top-4 z-40 rounded-full p-2 text-[color:var(--cl-foreground)]"
          onClick={() => {
            if (!showSkip) return
            dismiss()
          }}
        >
          <X size={18} aria-hidden="true" />
        </button>
      )}
      {/* Soft brand glow behind the logo — premium, on-brand, purely decorative. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-20 left-1/2 h-48 w-48 -translate-x-1/2 rounded-full bg-[color:var(--cl-primary)] opacity-20 blur-3xl"
      />

      <div className="relative flex flex-col items-center gap-5">
        <MantuLogo size={148} />
        <div className="flex flex-col gap-2">
          <h1 className="m-0 font-ui text-[19px] font-semibold tracking-tight text-[color:var(--cl-foreground)]">
            Sign in to Métis
          </h1>
          <p className="max-w-[420px] text-[13px] leading-relaxed text-[color:var(--cl-muted-foreground)]">
            Your real-time meeting copilot. Sign in with your{' '}
            <span className="font-medium text-[color:var(--cl-foreground)]">{domainLabel}</span> Microsoft account to
            continue.
          </p>
        </div>

        <div className="flex w-full flex-col items-center gap-2.5">
          {showSkip && (
          <label className="flex w-[280px] flex-col items-start gap-1 text-left">
            <span className="text-[12px] font-medium text-[color:var(--cl-foreground)]">Name</span>
            <input
              type="text"
              aria-label="Name"
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              autoComplete="name"
              className="no-drag cl-focus w-full rounded-[12px] border border-[var(--cl-border)] bg-transparent px-3 py-2 text-[14px] text-[color:var(--cl-foreground)]"
            />
          </label>
          )}
          <button
            type="button"
            onClick={go}
            disabled={busy}
            className="no-drag cl-focus flex w-[280px] items-center justify-center gap-2.5 rounded-[12px] bg-[var(--cl-primary)] px-5 py-3 text-[14px] font-semibold text-white shadow-[0_6px_24px_-8px_var(--cl-primary)] transition hover:brightness-110 disabled:opacity-60"
          >
            {busy ? <InlineOrb kind="connecting" /> : <MsLogo size={18} />}
            {busy ? 'Waiting for your browser…' : 'Sign in with Microsoft'}
          </button>
          {showSkip && (
            <>
              <p
                id="sign-in-skip-hint"
                className="m-0 max-w-[280px] text-center text-[13px] font-medium leading-snug text-[color:var(--cl-foreground)]"
              >
                {nameReady ? 'You can skip Microsoft sign-in for now.' : 'Enter your name to continue'}
              </p>
              <button
                type="button"
                aria-label="Skip for now"
                aria-describedby="sign-in-skip-hint"
                disabled={!nameReady || busy}
                onClick={() => void skip()}
                className="no-drag cl-focus min-h-[24px] min-w-[24px] w-[280px] rounded-[12px] border border-[color:var(--cl-foreground)] px-5 py-2.5 text-[13px] font-semibold text-[color:var(--cl-foreground)] transition hover:brightness-110"
              >
                Skip for now
              </button>
            </>
          )}

          {busy && (
            <>
              <p className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                A Microsoft window opened. Finish there, then come back.
              </p>
              <button
                type="button"
                onClick={cancel}
                className="no-drag cl-focus text-[11px] font-medium text-[color:var(--cl-muted-foreground)] underline underline-offset-2 transition hover:text-[color:var(--cl-foreground)]"
              >
                Cancel and start over
              </button>
            </>
          )}

          {err && (
            <div className="flex max-w-[300px] items-start gap-2 rounded-[10px] border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/10 px-3 py-2 text-left">
              <AlertCircle size={14} className="mt-0.5 shrink-0 text-[var(--color-danger)]" />
              <span className="text-[12px] leading-snug text-[var(--color-danger)]">{err}</span>
            </div>
          )}

          {/* MQA-066 — the way out. Shown only once sign-in has actually reported "not configured", so a
              normal, correctly-configured wall is unchanged; opening Settings has no capture/LLM/recording
              side effect, which is why it is safe to reach from behind this gate. */}
          {showSetup && onOpenSettings && !busy && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="no-drag cl-focus w-[280px] rounded-[12px] border border-[var(--cl-border)] px-5 py-2.5 text-[13px] font-semibold text-[color:var(--cl-foreground)] transition hover:brightness-110"
            >
              Open Settings → Calendar
            </button>
          )}

          {/* MQA-107 — recovery from a wrong-tenant self-serve setup. Hidden during an active sign-in and
              for IT/env-locked fleets (see canReset). */}
          {canReset && !busy && (
            <div className="mt-1 flex w-full flex-col items-center gap-2">
              {resetPhase === 'idle' && (
                <button
                  type="button"
                  onClick={() => {
                    setErr(null)
                    setResetPhase('confirm')
                  }}
                  className="no-drag cl-focus text-[11px] font-medium text-[color:var(--cl-muted-foreground)] underline underline-offset-2 transition hover:text-[color:var(--cl-foreground)]"
                >
                  Wrong organization? Reset Microsoft sign-in setup
                </button>
              )}

              {resetPhase === 'confirm' && (
                <div className="flex max-w-[300px] flex-col items-center gap-2.5 rounded-[10px] border border-[var(--cl-border)] px-3 py-2.5 text-center">
                  <p className="text-[11px] leading-snug text-[color:var(--cl-muted-foreground)]">
                    Clears the Microsoft sign-in setup on this device so you can re-enter it in Settings. Your meetings
                    and data stay untouched.
                  </p>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={doReset}
                      className="no-drag cl-focus rounded-[9px] border border-[var(--cl-border)] px-3 py-1.5 text-[12px] font-semibold text-[color:var(--cl-foreground)] transition hover:brightness-110"
                    >
                      Reset setup
                    </button>
                    <button
                      type="button"
                      onClick={() => setResetPhase('idle')}
                      className="no-drag cl-focus px-2 py-1.5 text-[12px] font-medium text-[color:var(--cl-muted-foreground)] transition hover:text-[color:var(--cl-foreground)]"
                    >
                      Keep it
                    </button>
                  </div>
                </div>
              )}

              {resetPhase === 'busy' && (
                <p className="flex items-center gap-1.5 text-[11px] text-[color:var(--cl-muted-foreground)]">
                  <AgentStatus kind="loading" size="inline" caption />
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="relative flex items-center gap-1.5 text-[11px] text-[color:var(--cl-muted-foreground)]">
        <ShieldCheck size={12} className="text-[color:var(--color-accent-text)]" />
        Only your Mantu Microsoft account can sign in. Transcription runs on your device.
      </div>
    </div>
  )
}

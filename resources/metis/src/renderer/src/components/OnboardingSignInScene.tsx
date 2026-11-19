import { useEffect, useState } from 'react'
import { CircleCheck } from 'lucide-react'
import type { AuthStatus, PublicSettings } from '@shared/ipc'
import { DustSignInCard } from '../features/dust-signin/DustSignInCard'
import { ssoSignInVerdict } from '../lib/onboarding-completion'

/**
 * First run, step 2 "Sign in" (feature 003, US2). Microsoft first when the organisation set it up (Dust sign-in is
 * gated on it then), then Dust. Both can wait: "Set up later" continues, and Métis asks again when an answer needs
 * Dust. An IT policy that picks another provider shows no Dust card.
 */
export function signInSceneParts(input: {
  auth: Pick<AuthStatus, 'configured' | 'signedIn' | 'enforced'> | null
  settings: Pick<PublicSettings, 'provider' | 'managedKeys'>
}): { microsoft: 'hidden' | 'needed' | 'done'; dust: boolean } {
  const a = input.auth
  const microsoft = !a || !(a.configured || a.enforced) ? 'hidden' : a.signedIn ? 'done' : 'needed'
  const providerLockedElsewhere = input.settings.provider !== 'dust' && (input.settings.managedKeys ?? []).includes('provider')
  return { microsoft, dust: !providerLockedElsewhere && microsoft !== 'needed' }
}

const linkCls =
  'no-drag focus-ring rounded-full px-2 py-1 text-[12.5px] text-[color:var(--color-ink-3)] transition-colors hover:text-[color:var(--color-ink)]'

export function OnboardingSignInScene(props: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => Promise<unknown>
  refresh: () => Promise<unknown> | void
  onContinue: () => void
}): JSX.Element {
  const { settings, patch, refresh, onContinue } = props
  const [auth, setAuth] = useState<AuthStatus | null>(null)
  const [msBusy, setMsBusy] = useState(false)
  const [msError, setMsError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    void window.toto
      .authStatus()
      .then((s) => live && setAuth(s))
      .catch(() => live && setAuth(null))
    return () => {
      live = false
    }
  }, [])
  const parts = signInSceneParts({ auth, settings })
  const dustSignedIn = settings.provider === 'dust' && settings.providerReady
  const signInMicrosoft = async (): Promise<void> => {
    setMsBusy(true)
    setMsError(null)
    try {
      const verdict = ssoSignInVerdict(await window.toto.signIn())
      if (verdict === 'failed') setMsError("Microsoft sign-in didn't finish. Try again.")
      setAuth(await window.toto.authStatus())
    } catch {
      setMsError("Microsoft sign-in didn't finish. Try again.")
    } finally {
      setMsBusy(false)
    }
  }
  return (
    <div key="signin" className="scene-enter onboard-act4 flex flex-col items-center gap-6">
      <div className="onboard-act4-heading flex flex-col items-center gap-2">
        <p className="onboard-act4-kicker">Sign in</p>
        <h2 className="onboard-act4-title">Connect your accounts</h2>
        <p className="onboard-act4-lead">Métis answers through Dust, your company's AI. Sign in once and you're set.</p>
      </div>
      <div className="flex w-full max-w-[460px] flex-col gap-3 text-left">
        {parts.microsoft === 'needed' && (
          <div className="flex flex-col gap-2 rounded-[14px] border border-[var(--color-hair-soft)] bg-[var(--glass-fill-strong)] px-4 py-3.5">
            <span className="text-[12.5px] text-[color:var(--color-ink-2)]">First, sign in with your Mantu Microsoft account.</span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={msBusy}
                onClick={() => void signInMicrosoft()}
                className="no-drag focus-ring rounded-full bg-[var(--color-accent)] px-4 py-1.5 text-[12.5px] font-medium text-white transition hover:brightness-110 disabled:opacity-60"
              >
                {msBusy ? 'Opening Microsoft…' : 'Sign in with Microsoft'}
              </button>
              {msError && <span className="text-[12px] text-[color:var(--color-ink-3)]">{msError}</span>}
            </div>
          </div>
        )}
        {parts.microsoft === 'done' && auth?.email && (
          <div className="flex items-center gap-2 px-1 text-[12.5px] text-[color:var(--color-ink-2)]">
            <CircleCheck size={14} aria-hidden="true" className="text-[color:var(--color-success)]" />
            Signed in as {auth.email}
          </div>
        )}
        {parts.dust && !dustSignedIn && (
          <DustSignInCard settings={settings} patch={patch} refresh={refresh} reason="Sign in to Dust so Métis can answer your questions." />
        )}
        {parts.dust && dustSignedIn && (
          <div className="flex items-center gap-2 px-1 text-[12.5px] text-[color:var(--color-ink-2)]">
            <CircleCheck size={14} aria-hidden="true" className="text-[color:var(--color-success)]" />
            Signed in to Dust
          </div>
        )}
      </div>
      <div className="flex flex-col items-center gap-2">
        <button type="button" onClick={onContinue} className="onboard-cta no-drag focus-ring">
          Continue
        </button>
        {!dustSignedIn && parts.dust && (
          <button type="button" onClick={onContinue} className={linkCls}>
            Set up later
          </button>
        )}
      </div>
    </div>
  )
}

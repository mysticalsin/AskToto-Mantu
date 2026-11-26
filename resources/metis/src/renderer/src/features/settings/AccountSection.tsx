import { useEffect, useState } from 'react'
import { CircleCheck, KeyRound, UserRound } from 'lucide-react'
import type { AuthStatus, PublicSettings } from '@shared/ipc'
import { Section } from '../../ui/Section'
import { ToggleRow } from '../../ui/Toggle'
import { DustSignInCard } from '../dust-signin/DustSignInCard'
import { ssoSignInVerdict } from '../../lib/onboarding-completion'

/**
 * Settings → Account & AI (feature 003, US4): who you are signed in as, Dust in one card, and the one AI choice most
 * people need. Agents, keys, other providers and routing stay in Advanced.
 */
export function AccountSection(props: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => Promise<unknown> | void
  refresh: () => Promise<unknown> | void
  onOpenAdvanced: () => void
}): JSX.Element {
  const { settings, patch, refresh, onOpenAdvanced } = props
  const [auth, setAuth] = useState<AuthStatus | null>(null)
  const [msError, setMsError] = useState<string | null>(null)
  const [reSignIn, setReSignIn] = useState(false)
  useEffect(() => {
    let live = true
    void window.toto
      .authStatus()
      .then((s) => live && setAuth(s))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [])
  const msVisible = !!auth && (auth.configured || auth.enforced === true)
  const dustActive = settings.provider === 'dust'
  const dustSignedIn = dustActive && settings.providerReady
  const providerLocked = settings.managedKeys.includes('provider')
  const signInMicrosoft = async (): Promise<void> => {
    setMsError(null)
    try {
      if (ssoSignInVerdict(await window.toto.signIn()) === 'failed') setMsError("Microsoft sign-in didn't finish. Try again.")
      setAuth(await window.toto.authStatus())
    } catch {
      setMsError("Microsoft sign-in didn't finish. Try again.")
    }
  }
  return (
    <div className="flex flex-col gap-4">
      {msVisible && (
        <Section title="Microsoft account" icon={UserRound}>
          {auth?.signedIn ? (
            <span className="flex items-center gap-1.5 text-[12.5px] text-[color:var(--cl-foreground)]">
              <CircleCheck size={14} aria-hidden="true" className="text-[color:var(--cl-success)]" />
              {auth.email ? `Signed in as ${auth.email}` : 'Signed in'}
            </span>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => void signInMicrosoft()} className="no-drag focus-ring rounded-full bg-[var(--cl-primary)] px-3.5 py-1.5 text-[12px] font-medium text-[color:var(--cl-primary-foreground)]">
                Sign in with Microsoft
              </button>
              {msError && <span className="text-[12px] text-[color:var(--cl-muted-foreground)]">{msError}</span>}
            </div>
          )}
        </Section>
      )}
      <Section title="Dust" icon={KeyRound}>
        <div className="flex flex-col gap-2">
          {!dustActive && providerLocked ? (
            <span className="text-[12.5px] text-[color:var(--cl-muted-foreground)]">Your organization chose another AI for Métis.</span>
          ) : dustSignedIn && !reSignIn ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[12.5px] text-[color:var(--cl-foreground)]">
                <CircleCheck size={14} aria-hidden="true" className="text-[color:var(--cl-success)]" />
                Signed in to Dust
              </span>
              <button type="button" onClick={() => setReSignIn(true)} className="no-drag focus-ring rounded-full px-2.5 py-1 text-[12px] text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]">
                Sign in again
              </button>
              <button type="button" onClick={onOpenAdvanced} className="no-drag focus-ring rounded-full px-2.5 py-1 text-[12px] text-[color:var(--cl-muted-foreground)] hover:text-[color:var(--cl-foreground)]">
                Agents and sign out
              </button>
            </div>
          ) : (
            <DustSignInCard
              settings={settings}
              patch={patch}
              refresh={refresh}
              reason="Métis answers through Dust. Sign in once to get started."
              doneAction={{ label: 'Done', onClick: () => setReSignIn(false) }}
            />
          )}
        </div>
      </Section>
      <Section title="When Dust is unavailable" icon={CircleCheck}>
        <ToggleRow
          disabled={settings.managedKeys.includes('localLlm')}
          label="Answer on this computer instead"
          desc="Slower and less accurate, but works offline."
          on={settings.localLlm.enabled && settings.localLlm.fallback}
          onChange={(v) => void patch({ localLlm: { ...settings.localLlm, enabled: v || settings.localLlm.enabled, fallback: v } })}
        />
      </Section>
    </div>
  )
}

import type { AuthStatus, SignInResult } from '@shared/ipc'
import { entraSignInKind, microsoftAccountFromStatus } from '../lib/microsoft-account'
import { SignInWall } from './SignInWall'

/**
 * The one Entra step after the lady. The approved tour order is unchanged: this is the existing
 * sign-in gate, not a new scene. The hardened wall is the control. There is no Skip.
 */
export function OnboardingSignInScene(props: {
  authStatus: AuthStatus | null
  onSignIn: () => Promise<SignInResult>
  onOpenSettings?: () => void
}): JSX.Element | null {
  const status = props.authStatus
  const kind = entraSignInKind(status)
  if (kind === 'hidden' || !status) return null
  if (kind === 'done') {
    const account = microsoftAccountFromStatus(status)
    const label = account?.email ? `Signed in as ${account.email}` : 'Signed in'
    return (
      <p role="status" className="text-[13px] text-[color:var(--color-ink-2)]">
        {label}
      </p>
    )
  }
  return <SignInWall status={status} onSignIn={props.onSignIn} onOpenSettings={props.onOpenSettings} />
}

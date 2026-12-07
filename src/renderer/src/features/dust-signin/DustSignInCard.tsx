import { useState } from 'react'
import { CircleCheck } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import { InlineOrb } from '../../components/AgentStatus'
import { ProviderLogoOrb } from '../../ui/ProviderLogo'
import { useConfirm } from '../../ui/confirm-context'
import { dustConnectionFacts, dustConnectionStatus } from '../settings/connections/dust-connection-status'
import { signOutDust } from '../settings/connections/dust-sign-out'
import { useDustSignIn } from './use-dust-sign-in'

const primaryBtn = [
  'no-drag cl-focus rounded-[8px] bg-[var(--cl-primary)] px-3 py-1.5',
  'text-[12px] font-medium text-white disabled:opacity-60'
].join(' ')
const quietBtn = [
  'no-drag cl-focus rounded-[8px] border border-[var(--cl-border)]',
  'px-2.5 py-1 text-[12px] text-[color:var(--cl-foreground)]'
].join(' ')

/**
 * One Dust card for Settings → AI. Sign-in uses the existing device flow (no CLI install).
 * Rendering the card does not select Dust. A pasted Dust key in API keys remains the other way in.
 */
export function DustSignInCard({
  settings,
  patch,
  clearKey,
  refresh
}: {
  settings: PublicSettings
  patch: (p: Partial<PublicSettings>) => Promise<unknown> | void
  clearKey: (provider: 'dust') => Promise<void>
  refresh?: () => Promise<unknown> | void
}): JSX.Element {
  const ask = useConfirm()
  const flow = useDustSignIn({ settings, patch, refresh: refresh ?? (async () => undefined) })
  const [disconnectError, setDisconnectError] = useState<string | null>(null)
  const status = dustConnectionStatus(dustConnectionFacts(settings))
  const phase = flow.state
  const signedIn = status.kind === 'connected' || status.kind === 'needs-agent' || phase.phase === 'done'
  const workspace =
    phase.phase === 'done'
      ? phase.workspaceName
      : status.kind === 'connected'
        ? status.workspaceId
        : status.kind === 'needs-agent'
          ? settings.dustWorkspaceId
          : ''

  const disconnect = (): void => {
    void signOutDust({
      settings,
      patch,
      clearKey,
      confirm: ask,
      onAccepted: () => flow.cancel()
    }).then((result) => {
      if (result.ok || result.cancelled) setDisconnectError(null)
      else setDisconnectError(result.error)
    })
  }

  return (
    <section
      data-dust-card="1"
      aria-label="Dust"
      className="cl-card flex min-w-0 flex-col gap-2 px-4 py-4"
    >
      <div className="flex items-center gap-2 text-[12px] font-medium text-[color:var(--cl-foreground)]">
        <ProviderLogoOrb id="dust" size={20} />
        Dust
      </div>
      {status.kind === 'blocked' ? (
        <p className="m-0 text-[12px] text-[color:var(--cl-muted-foreground)]">{status.message}</p>
      ) : null}
      {status.kind !== 'blocked' && phase.phase === 'idle' && !signedIn ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1 text-[12px] text-[color:var(--cl-muted-foreground)]">
            Sign in once, or paste a Dust key above.
          </span>
          <button type="button" className={primaryBtn} onClick={() => void flow.start()}>
            Sign in with Dust
          </button>
        </div>
      ) : null}
      {phase.phase === 'starting' || phase.phase === 'finishing' ? (
        <div className="flex items-center gap-2 text-[12px] text-[color:var(--cl-foreground)]">
          <InlineOrb kind="connecting" />
          {phase.phase === 'starting' ? 'Opening Dust in your browser…' : 'Connecting to Dust…'}
        </div>
      ) : null}
      {phase.phase === 'waiting' ? (
        <div className="flex flex-col gap-1.5 text-[12px]">
          <span>Finish signing in to Dust in your browser.</span>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[color:var(--cl-muted-foreground)]">Check the code matches</span>
            <span data-dust-user-code className="font-mono tracking-wider">
              {phase.userCode}
            </span>
            <button type="button" className={quietBtn} onClick={() => flow.cancel()}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
      {phase.phase === 'choosing' ? (
        <div className="flex flex-col gap-1.5 text-[12px]">
          <span>Which Dust workspace should Métis use?</span>
          <div className="flex flex-wrap gap-1.5">
            {phase.workspaces.map((workspaceOption) => (
              <button
                key={workspaceOption.sId}
                type="button"
                className={quietBtn}
                onClick={() => void flow.choose(workspaceOption)}
              >
                {workspaceOption.name}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {phase.phase === 'error' ? (
        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          <span role="alert" className="min-w-0 flex-1 text-[color:var(--cl-destructive)]">
            {phase.message}
          </span>
          <button type="button" className={primaryBtn} onClick={() => void flow.start()}>
            Try again
          </button>
        </div>
      ) : null}
      {signedIn && (phase.phase === 'idle' || phase.phase === 'done') ? (
        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          <CircleCheck size={14} aria-hidden="true" className="text-[color:var(--cl-success)]" />
          <span role="status" className="min-w-0 flex-1 text-[color:var(--cl-foreground)]">
            Connected{workspace ? ` · ${workspace}` : ''}
          </span>
          <button type="button" className={quietBtn} onClick={disconnect}>
            Disconnect
          </button>
        </div>
      ) : null}
      {disconnectError ? (
        <p role="alert" className="m-0 text-[12px] text-[color:var(--cl-destructive)]">
          {disconnectError}
        </p>
      ) : null}
    </section>
  )
}

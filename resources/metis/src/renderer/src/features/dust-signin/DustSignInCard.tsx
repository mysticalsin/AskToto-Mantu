import { CircleCheck, KeyRound } from 'lucide-react'
import type { PublicSettings } from '@shared/ipc'
import { InlineOrb } from '../../components/AgentStatus'
import type { DustSignInFlow, DustSignInState } from './dust-sign-in-flow'
import { useDustSignIn } from './use-dust-sign-in'

/**
 * Sign in to Dust, in plain words (feature 003, US1). One button; Métis opens Dust's page in the browser and shows the
 * code to confirm there. Used by first run, the Ask path and the nudge under the bar. Overlay tokens only (DESIGN.md).
 */
export function DustSignInCard(props: {
  settings: PublicSettings | null | undefined
  patch: (p: Partial<PublicSettings>) => Promise<unknown> | void
  refresh: () => Promise<unknown> | void
  /** Why Métis needs Dust here, one sentence. */
  reason?: string
  /** Shown once signed in, e.g. "Ask again". */
  doneAction?: { label: string; onClick: () => void }
  /** Secondary link, e.g. "Later" at first run or "Close" in the answer area. */
  dismiss?: { label: string; onClick: () => void }
  compact?: boolean
}): JSX.Element {
  const signIn = useDustSignIn(props)
  return (
    <DustSignInView
      state={signIn.state}
      flow={signIn}
      reason={props.reason}
      doneAction={props.doneAction}
      dismiss={props.dismiss}
      compact={props.compact}
    />
  )
}

const primaryBtn =
  'no-drag focus-ring rounded-full bg-[var(--color-accent)] px-4 py-1.5 text-[12.5px] font-medium text-white transition hover:brightness-110 disabled:opacity-60'
const linkBtn =
  'no-drag focus-ring rounded-full px-2 py-1 text-[12px] text-[color:var(--color-ink-3)] transition-colors hover:text-[color:var(--color-ink)]'

export function DustSignInView(props: {
  state: DustSignInState
  flow: Pick<DustSignInFlow, 'start' | 'choose' | 'cancel'>
  reason?: string
  doneAction?: { label: string; onClick: () => void }
  dismiss?: { label: string; onClick: () => void }
  compact?: boolean
}): JSX.Element {
  const { state, flow, reason, doneAction, dismiss, compact } = props
  const start = (): void => void flow.start()
  return (
    <div
      data-dust-sign-in={state.phase}
      className={[
        'no-drag fade-up flex flex-col gap-2 rounded-[14px] border border-[var(--color-hair-soft)] bg-[var(--glass-fill-strong)] text-[color:var(--color-ink-2)]',
        compact ? 'px-3 py-2' : 'px-4 py-3.5'
      ].join(' ')}
    >
      {state.phase === 'idle' && (
        <div className="flex flex-wrap items-center gap-2">
          <KeyRound size={14} aria-hidden="true" className="text-[color:var(--color-ink-3)]" />
          <span className="min-w-0 flex-1 text-[12.5px]">{reason ?? 'Sign in to Dust so Métis can answer.'}</span>
          <button type="button" className={primaryBtn} onClick={start}>
            Sign in to Dust
          </button>
          {dismiss && (
            <button type="button" className={linkBtn} onClick={dismiss.onClick}>
              {dismiss.label}
            </button>
          )}
        </div>
      )}
      {state.phase === 'starting' && (
        <div className="flex items-center gap-2 text-[12.5px]">
          <InlineOrb kind="connecting" />
          Opening Dust in your browser…
        </div>
      )}
      {state.phase === 'waiting' && (
        <div className="flex flex-col gap-1.5 text-[12.5px]">
          <div className="flex items-center gap-2">
            <InlineOrb kind="connecting" />
            Finish signing in to Dust in your browser.
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[color:var(--color-ink-3)]">Check the code matches</span>
            <span
              data-dust-user-code
              className="rounded-md border border-[var(--color-hair-soft)] px-2 py-0.5 font-mono text-[13px] tracking-wider text-[color:var(--color-ink)]"
            >
              {state.userCode}
            </span>
            <button type="button" className={linkBtn} onClick={() => flow.cancel()}>
              Cancel
            </button>
          </div>
          {state.verificationUri ? (
            <p className="m-0 break-all text-[11px] leading-snug text-[color:var(--color-ink-3)]">
              If the browser did not open the page, copy this address: {state.verificationUri}
            </p>
          ) : null}
        </div>
      )}
      {state.phase === 'choosing' && (
        <div className="flex flex-col gap-1.5 text-[12.5px]">
          <span>Which Dust workspace should Métis use?</span>
          <div className="flex flex-wrap gap-1.5">
            {state.workspaces.map((w) => (
              <button
                key={w.sId}
                type="button"
                className="no-drag focus-ring rounded-full border border-[var(--color-hair-soft)] px-3 py-1 text-[12px] text-[color:var(--color-ink)] transition-colors hover:bg-[var(--glass-fill-strong)]"
                onClick={() => void flow.choose(w)}
              >
                {w.name}
              </button>
            ))}
          </div>
        </div>
      )}
      {state.phase === 'finishing' && (
        <div className="flex items-center gap-2 text-[12.5px]">
          <InlineOrb kind="connecting" />
          Connecting Métis to Dust…
        </div>
      )}
      {state.phase === 'done' && (
        <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
          <CircleCheck size={14} aria-hidden="true" className="text-[color:var(--color-success)]" />
          <span className="min-w-0 flex-1">Signed in to Dust · {state.workspaceName}</span>
          {doneAction && (
            <button type="button" className={primaryBtn} onClick={doneAction.onClick}>
              {doneAction.label}
            </button>
          )}
        </div>
      )}
      {state.phase === 'error' && (
        <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
          <span className="min-w-0 flex-1">{state.message}</span>
          <button type="button" className={primaryBtn} onClick={start}>
            Try again
          </button>
          {dismiss && (
            <button type="button" className={linkBtn} onClick={dismiss.onClick}>
              {dismiss.label}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

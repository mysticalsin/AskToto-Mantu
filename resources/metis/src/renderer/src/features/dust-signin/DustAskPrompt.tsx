import type { PublicSettings } from '@shared/ipc'
import { DustSignInCard } from './DustSignInCard'

/**
 * The sign-in card in the answer area (feature 003, FR-007). Shown when an answer needs Dust and Dust is not
 * connected: opened by the Ask path (`open`), or as the quiet nudge under the bar while Dust is not signed in.
 * After sign-in, "Ask again" resends what is still in the Ask box.
 */
export function shouldShowDustAskPrompt(input: {
  settings: Pick<PublicSettings, 'provider' | 'providerReady' | 'localFallbackReady'> | null | undefined
  /** The Ask path asked for sign-in (stays until closed, so "Ask again" survives the ready flip). */
  open: boolean
  /** The surface can show the passive nudge (not Settings, not the right-edge dock, not listening, not expired). */
  nudgeAllowed: boolean
}): boolean {
  const s = input.settings
  if (!s || s.provider !== 'dust') return false
  if (input.open) return true
  return input.nudgeAllowed && !s.providerReady && !s.localFallbackReady
}

export function DustAskPrompt(props: {
  settings: PublicSettings | null | undefined
  patch: (p: Partial<PublicSettings>) => Promise<unknown> | void
  refresh: () => Promise<unknown> | void
  open: boolean
  /** Same rule as shouldShowDustAskPrompt. The card renders nothing when the rule says no. */
  nudgeAllowed: boolean
  pendingQuestion: string
  onAskAgain: () => void
  onClose: () => void
}): JSX.Element | null {
  const { open, pendingQuestion, onAskAgain, onClose, nudgeAllowed } = props
  if (!shouldShowDustAskPrompt({ settings: props.settings, open, nudgeAllowed })) return null
  return (
    <DustSignInCard
      settings={props.settings}
      patch={props.patch}
      refresh={props.refresh}
      compact={!open}
      reason={open ? 'Métis answers through Dust. Sign in once to continue.' : 'Sign in to Dust so Métis can answer.'}
      doneAction={
        open && pendingQuestion.trim()
          ? {
              label: 'Ask again',
              onClick: () => {
                onClose()
                onAskAgain()
              }
            }
          : open
            ? { label: 'Done', onClick: onClose }
            : undefined
      }
      dismiss={open ? { label: 'Close', onClick: onClose } : undefined}
    />
  )
}

import type { MetisCommandState } from '@shared/ipc'
import type { CommandMicStatus } from '../lib/use-command-mic'

interface MetisCommandCardProps {
  state: MetisCommandState
  micStatus: CommandMicStatus
  onConfirm: () => void
  onCancel: () => void
  onStop: () => void
  onStart?: () => void
  executingTarget?: string | null
  message?: string | null
}

/** A separate, explicit action lane: never confuse a voice command with meeting capture. */
export function MetisCommandCard({
  state,
  micStatus,
  onConfirm,
  onCancel,
  onStop,
  onStart,
  executingTarget,
  message
}: MetisCommandCardProps): JSX.Element {
  const hasProposal = state.proposalId !== null
  const preview = hasProposal ? state.preview : undefined
  const canConfirm = hasProposal && !!preview && Date.now() < state.expiresAt

  return (
    <section className="metis-command-card" aria-label="Voice command" role="status">
      {executingTarget ? (
        <>
          <p className="metis-command-card__eyebrow">Computer action · verifying</p>
          <h2>Opening {executingTarget}…</h2>
          <p>I’ll confirm when the app is actually visible.</p>
        </>
      ) : hasProposal ? (
        <>
          <p className="metis-command-card__eyebrow">Approve a computer action</p>
          <h2>{preview?.action ?? 'Action unavailable'}</h2>
          {preview ? <p>Target: <strong>{preview.target}</strong></p> : (
            <p>This action has no verified preview and cannot be approved.</p>
          )}
          <div className="metis-command-card__actions">
            {canConfirm && preview ? (
              <button
                type="button"
                className="metis-command-card__confirm no-drag focus-ring"
                aria-label={`Confirm opening ${preview.target}`}
                onClick={() => { if (Date.now() < state.expiresAt) onConfirm() }}
              >
                Confirm opening {preview.target}
              </button>
            ) : null}
            <button type="button" className="metis-command-card__cancel no-drag focus-ring" aria-label="Cancel pending action" onClick={onCancel}>
              Cancel pending action
            </button>
          </div>
        </>
      ) : micStatus === 'listening' || micStatus === 'starting' ? (
        <>
          <p className="metis-command-card__eyebrow">Voice command · microphone only</p>
          <h2>{micStatus === 'starting' ? 'Opening microphone…' : 'Listening for one command'}</h2>
          <p>Try “Open Notes.” Meeting recording is unchanged.</p>
          <button type="button" className="metis-command-card__cancel no-drag focus-ring" aria-label="Stop voice command" onClick={onStop}>
            Stop voice command
          </button>
        </>
      ) : micStatus === 'finalizing' ? (
        <>
          <p className="metis-command-card__eyebrow">Voice command · microphone only</p>
          <h2>Checking your command…</h2>
          <p>No computer action runs until you approve a preview.</p>
          <button type="button" className="metis-command-card__cancel no-drag focus-ring" aria-label="Stop voice command" onClick={onStop}>
            Stop voice command
          </button>
        </>
      ) : (
        <>
          <p className="metis-command-card__eyebrow">Voice command</p>
          <h2>Ready for a command</h2>
          <p>Use the Métis command shortcut to speak one supported action.</p>
          {onStart ? (
            <button type="button" className="metis-command-card__confirm no-drag focus-ring" aria-label="Speak a voice command" onClick={onStart}>
              Speak a voice command
            </button>
          ) : null}
        </>
      )}
      {message ? <p className="metis-command-card__message">{message}</p> : null}
    </section>
  )
}

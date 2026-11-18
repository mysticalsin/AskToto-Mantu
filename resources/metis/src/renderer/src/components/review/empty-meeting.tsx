import { confirmAction } from '../../lib/navigation-guard'
import type { ConfirmActionInput, NavigationGuardService } from '../../lib/navigation-guard'

/** Why Save is unavailable for a meeting that captured no speech. */
export const NOTHING_TO_SAVE = 'Nothing to save: no speech was heard.'

export const EMPTY_DISREGARD_CONFIRMATION: ConfirmActionInput = {
  title: 'Disregard',
  message: 'No speech was heard in this meeting. Disregarding it removes it for good.',
  confirmLabel: 'Disregard',
  destructive: true
}

export function EmptyMeetingNote(): JSX.Element {
  return (
    <span role="status" className="text-[11px] text-[color:var(--color-ink-3)]">
      {NOTHING_TO_SAVE}
    </span>
  )
}

/** True when Disregard may go ahead: a meeting with speech keeps the existing flow, an empty one asks first. */
export async function confirmEmptyDisregard(guard: NavigationGuardService, lineCount: number): Promise<boolean> {
  return lineCount > 0 || confirmAction(guard, EMPTY_DISREGARD_CONFIRMATION)
}

/** The Disregard button's click handler: runs `onDiscard` once confirmEmptyDisregard allows it. */
export function disregardHandler(guard: NavigationGuardService, lineCount: number, onDiscard?: () => void): () => void {
  return () => {
    void confirmEmptyDisregard(guard, lineCount).then((ok) => {
      if (ok) onDiscard?.()
    })
  }
}

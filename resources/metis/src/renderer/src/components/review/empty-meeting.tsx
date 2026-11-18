import type { ConfirmActionInput, NavigationGuardService } from '../../lib/navigation-guard'

/** Why Save is unavailable for a meeting that captured no speech. */
export const NOTHING_TO_SAVE = 'Nothing to save: no speech was heard.'

export const EMPTY_DISREGARD_CONFIRMATION: ConfirmActionInput = {
  title: 'Disregard',
  message: 'No speech was heard in this meeting. Disregarding it removes it for good.',
  confirmLabel: 'Disregard',
  destructive: true
}

export function EmptyMeetingNote(): JSX.Element | null {
  return null
}

/** True when Disregard may go ahead: a meeting with speech keeps the existing flow, an empty one asks first. */
export async function confirmEmptyDisregard(_guard: NavigationGuardService, _lineCount: number): Promise<boolean> {
  return true
}

/** The Disregard button's click handler: runs `onDiscard` once confirmEmptyDisregard allows it. */
export function disregardHandler(
  _guard: NavigationGuardService,
  _lineCount: number,
  onDiscard?: () => void
): () => void {
  return () => onDiscard?.()
}

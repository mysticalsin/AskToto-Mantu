/**
 * The one bottom strip for the four onboarding demo parts.
 * Every part gets the same three scenario controls. Nothing in a later part
 * may add Pause, Set me up, or any other bottom action.
 */
import { demoPreviousEnabled } from './onboarding-demo-controls'

export const DEMO_PART_COUNT = 4

export const DEMO_FOOTER_ACTIONS = [
  { id: 'previous', label: 'Previous' },
  { id: 'replay', label: 'Replay the step' },
  { id: 'next', label: 'Next' }
] as const

export type DemoFooterActionId = (typeof DEMO_FOOTER_ACTIONS)[number]['id']

export interface DemoFooterAction {
  id: DemoFooterActionId
  label: string
  disabled: boolean
}

/** Clamp to a real part. Non-finite values stay on part 1; they never invent buttons. */
export function demoPartIndex(part: number): number {
  if (!Number.isFinite(part) || part <= 0) return 0
  const last = DEMO_PART_COUNT - 1
  const index = Math.floor(part)
  return index >= last ? last : index
}

/**
 * Same ids and labels on every part. Previous is off only when no earlier part and no
 * scene sits behind the demo.
 */
export function demoFooterActions(part: number, canLeaveShowcase = false): readonly DemoFooterAction[] {
  const index = demoPartIndex(part)
  return DEMO_FOOTER_ACTIONS.map((action) => ({
    id: action.id,
    label: action.label,
    disabled: action.id === 'previous' && !demoPreviousEnabled(index, canLeaveShowcase)
  }))
}

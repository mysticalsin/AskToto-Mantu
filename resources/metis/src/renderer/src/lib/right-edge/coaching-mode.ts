/**
 * The right edge is the coach. It is hidden, peeking, or pinned.
 * Ask and chat are not modes: those events leave the mode unchanged.
 */
export const RIGHT_EDGE_COACH_MODES = ['hidden', 'peek', 'pinned'] as const
export type RightEdgeCoachMode = (typeof RIGHT_EDGE_COACH_MODES)[number]

export type RightEdgeCoachEvent =
  | { type: 'onboarding' }
  | { type: 'peek' }
  | { type: 'pin' }
  | { type: 'hide' }
  | { type: 'ask' }
  | { type: 'chat' }

export function reduceRightEdgeMode(mode: RightEdgeCoachMode, event: RightEdgeCoachEvent): RightEdgeCoachMode {
  if (event.type === 'ask' || event.type === 'chat') return mode
  if (event.type === 'onboarding' || event.type === 'hide') return 'hidden'
  if (event.type === 'peek') return mode === 'hidden' ? 'peek' : mode === 'pinned' ? 'pinned' : 'peek'
  if (event.type === 'pin') return mode === 'hidden' ? 'hidden' : 'pinned'
  return mode
}

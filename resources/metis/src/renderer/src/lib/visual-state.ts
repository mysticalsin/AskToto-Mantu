/**
 * Presentational class for each visual state the overlay and Home can show.
 * Paint lives in styles/polish.css and the feature sheets. This map does not
 * choose when a state is on. Callers that already know the state pass the key.
 */
export const visualStateClass = {
  busy: 'rainbow-ring',
  hiddenFromSharing: 'aw-hidden-rainbow',
  listening: 'listening',
  empty: 'state-empty',
  loading: 'state-loading',
  error: 'state-error'
} as const

export type VisualState = keyof typeof visualStateClass

export function visualStateNames(): readonly VisualState[] {
  return Object.keys(visualStateClass) as VisualState[]
}

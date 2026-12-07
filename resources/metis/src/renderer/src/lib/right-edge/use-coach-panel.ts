import { useEffect, type KeyboardEvent as ReactKeyboardEvent } from 'react'

function focusParkedToggle(dock: ParentNode): void {
  const toggleBtn = dock.querySelector('[data-coach-toggle]')
  if (toggleBtn instanceof HTMLElement) toggleBtn.focus()
}

/**
 * Escape and Fold park the coach. The dock's own close path is not used.
 * Focus returns to the coach toggle once the resting pill is on screen.
 */
export function useCoachPanel(
  coachEdge: { park: () => void },
  active: boolean,
  focusToggle = false
): {
  onCoachKey: (event: ReactKeyboardEvent<HTMLElement>) => void
  foldCoach: (dock: ParentNode) => void
} {
  const foldCoach = (dock: ParentNode): void => {
    if (!active) return
    coachEdge.park()
    focusParkedToggle(dock)
  }
  const onCoachKey = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (event.key !== 'Escape') return
    const composing = event.nativeEvent.isComposing || event.keyCode === 229
    if (composing || !active) return
    event.preventDefault()
    // A window-level Escape must not also close the overlay dock.
    event.stopPropagation()
    foldCoach(event.currentTarget)
  }
  useEffect(() => {
    if (!active || !focusToggle) return
    const dock = document.querySelector('[data-coach-dock]')
    if (dock) focusParkedToggle(dock)
  }, [active, focusToggle])
  return { onCoachKey, foldCoach }
}

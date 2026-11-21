import { useEffect } from 'react'
import { X } from 'lucide-react'

/** Top-left close. Escape uses the same action. It does not sign the person in. */
export function OnboardingClose({
  onClose,
  bindEscape = true
}: {
  onClose: () => void
  /** Welcome Escape must not finish onboarding. Cmd-W and Ctrl-W always follow the button. */
  bindEscape?: boolean
}): JSX.Element {
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
    const onKey = (event: KeyboardEvent): void => {
      if (bindEscape && event.key === 'Escape' && !event.altKey) onClose()
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'w') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, bindEscape])
  return (
    <button
      type="button"
      aria-label="Close onboarding"
      className="onboard-close fixed left-4 top-4 z-40 no-drag focus-ring rounded-full p-2 text-[color:var(--color-ink)]"
      onClick={onClose}
    >
      <X size={18} aria-hidden="true" />
    </button>
  )
}

import { useEffect } from 'react'
import { X } from 'lucide-react'

/** Top-left close. Escape uses the same action. It does not sign the person in. */
export function OnboardingClose({ onClose }: { onClose: () => void }): JSX.Element {
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <button
      type="button"
      aria-label="Close onboarding"
      className="onboard-close absolute left-4 top-4 z-20 no-drag focus-ring rounded-full p-2 text-[color:var(--color-ink)]"
      onClick={onClose}
    >
      <X size={18} aria-hidden="true" />
    </button>
  )
}

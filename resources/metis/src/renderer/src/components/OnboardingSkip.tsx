import { useEffect, useRef, useState } from 'react'
import type { OnboardingSkipOutcome } from '../lib/onboarding-skip'
import { ONBOARDING_COMPLETION_ERROR } from '../lib/onboarding-completion'

/**
 * Skip setup (D-27, G56, Opus design): a quiet text button at the top right, only after the permissions step and
 * only once consent is given (the host gates the mount with `canSkipOnboarding`). It opens an in-stage sheet;
 * "Keep going" holds the default focus and Escape, so skipping is always a deliberate second click.
 */
export function OnboardingSkip({ onConfirm }: { onConfirm: () => Promise<OnboardingSkipOutcome> }): JSX.Element {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const keepRef = useRef<HTMLButtonElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const sheetRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open || typeof window === 'undefined') return
    const trigger = triggerRef.current
    const sheet = sheetRef.current
    keepRef.current?.focus({ preventScroll: true })
    const root = sheet?.closest('.onboard-root')
    const backdrop = sheet?.parentElement
    const covered: HTMLElement[] = []
    if (root && backdrop) {
      for (const child of Array.from(root.children)) {
        if (!(child instanceof HTMLElement) || child === backdrop) continue
        child.setAttribute('inert', '')
        covered.push(child)
      }
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        return
      }
      if (event.key === 'Tab' && sheet) {
        const items = Array.from(
          sheet.querySelectorAll<HTMLElement>(
            'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        )
        if (items.length === 0) {
          event.preventDefault()
          return
        }
        const first = items[0]
        const last = items[items.length - 1]
        const active = document.activeElement
        const inside = active instanceof Node && sheet.contains(active)
        if ((event.shiftKey && (!inside || active === first)) || (!event.shiftKey && (!inside || active === last))) {
          event.preventDefault()
          ;(event.shiftKey ? last : first).focus()
        }
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      for (const el of covered) el.removeAttribute('inert')
      trigger?.focus({ preventScroll: true })
    }
  }, [open])

  const skip = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    const outcome = await onConfirm()
    setBusy(false)
    if (outcome === 'failed') setError(ONBOARDING_COMPLETION_ERROR)
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(true)}
        className="onboard-skip-button no-drag focus-ring"
        aria-haspopup="dialog"
      >
        Skip setup
      </button>
      {open && (
        <div className="onboard-skip-backdrop">
          <div
            ref={sheetRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="onboard-skip-title"
            aria-describedby="onboard-skip-body"
            className="onboard-skip-sheet"
          >
            <h2 id="onboard-skip-title" className="onboard-skip-title">
              Skip the rest of setup?
            </h2>
            <p id="onboard-skip-body" className="onboard-skip-body">
              You can replay it anytime from Settings. Anything you started here is cleared. Assistants you already
              created stay.
            </p>
            {error && (
              <p role="alert" className="onboard-interview-error">
                {error}
              </p>
            )}
            <div className="flex items-center justify-end gap-3">
              <button
                ref={keepRef}
                type="button"
                onClick={() => setOpen(false)}
                className="onboard-cta no-drag focus-ring"
              >
                Keep going
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void skip()}
                className="onboard-interview-text no-drag focus-ring"
              >
                {busy ? 'Skipping…' : 'Skip'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

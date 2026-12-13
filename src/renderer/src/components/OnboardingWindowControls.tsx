import { Minus, X } from 'lucide-react'

function isMacOs(): boolean {
  const platform = typeof navigator !== 'undefined' ? (navigator.platform || '').toLowerCase() : ''
  return platform ? platform.includes('mac') || platform.includes('darwin') : true
}

/**
 * First run's way out (owner, 2026-11-19): Minimize (Windows only, since macOS pinned onboarding is
 * non-minimizable) and Quit, top right on every step. Reuses the mute button's look (no new colours).
 */
export function OnboardingWindowControls({
  quitTitle = 'Quit Métis (setup starts again next time)'
}: {
  quitTitle?: string
} = {}): JSX.Element {
  const showMinimize = !isMacOs()
  return (
    <div className="onboard-window-controls" data-onboarding-window-controls>
      {showMinimize && (
        <button
          type="button"
          className="onboard-mute onboard-window-btn no-drag focus-ring"
          aria-label="Minimize"
          title="Minimize"
          onClick={() => void window.toto.minimizeWindow?.().catch(() => undefined)}
        >
          <Minus size={18} />
        </button>
      )}
      <button
        type="button"
        className="onboard-mute onboard-window-btn no-drag focus-ring"
        aria-label="Quit Métis"
        title={quitTitle}
        onClick={() => void window.toto.quit().catch(() => undefined)}
      >
        <X size={18} />
      </button>
    </div>
  )
}

import { Minus, X } from 'lucide-react'

/**
 * First run's way out (owner, 2026-11-19): Minimize and Quit, top right on every step. Quit leaves setup unfinished,
 * so it starts again next time Métis opens. Reuses the mute button's look (no new colours).
 */
export function OnboardingWindowControls(): JSX.Element {
  return (
    <div className="onboard-window-controls" data-onboarding-window-controls>
      <button
        type="button"
        className="onboard-mute onboard-window-btn no-drag focus-ring"
        aria-label="Minimize"
        title="Minimize"
        onClick={() => void window.toto.minimizeWindow?.().catch(() => undefined)}
      >
        <Minus size={18} />
      </button>
      <button
        type="button"
        className="onboard-mute onboard-window-btn no-drag focus-ring"
        aria-label="Quit Métis"
        title="Quit Métis (setup starts again next time)"
        onClick={() => void window.toto.quit().catch(() => undefined)}
      >
        <X size={18} />
      </button>
    </div>
  )
}

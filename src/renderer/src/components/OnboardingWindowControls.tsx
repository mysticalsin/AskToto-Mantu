import { useEffect, useState } from 'react'
import { Maximize2, Minimize2, Minus, X } from 'lucide-react'

/**
 * First run's window controls: Minimize, Windowed/Full-screen toggle, and Quit, top right on every
 * onboarding step across macOS and Windows. Reuses the mute button's look (no new colours).
 */
export function OnboardingWindowControls({
  quitTitle = 'Quit Métis (setup starts again next time)'
}: {
  quitTitle?: string
} = {}): JSX.Element {
  const [windowed, setWindowed] = useState(false)

  useEffect(() => {
    let active = true
    const sync = (): void => {
      void window.toto?.getOnboardingWindowed?.()
        .then((res) => {
          if (active && res && typeof res.windowed === 'boolean') setWindowed(res.windowed)
        })
        .catch(() => undefined)
    }
    sync()
    window.addEventListener('resize', sync)
    window.addEventListener('focus', sync)
    return () => {
      active = false
      window.removeEventListener('resize', sync)
      window.removeEventListener('focus', sync)
      document.documentElement.classList?.remove?.('onboard-windowed')
    }
  }, [])

  useEffect(() => {
    if (windowed) document.documentElement.classList?.add?.('onboard-windowed')
    else document.documentElement.classList?.remove?.('onboard-windowed')
  }, [windowed])

  const onToggleWindowed = (): void => {
    void window.toto?.toggleOnboardingWindowed?.()
      .then((res) => {
        if (res && typeof res.windowed === 'boolean') setWindowed(res.windowed)
      })
      .catch(() => undefined)
  }

  return (
    <>
      {windowed && <div className="onboard-drag-strip" data-onboarding-drag-strip aria-hidden="true" />}
      <div className="onboard-window-controls" data-onboarding-window-controls data-windowed={windowed ? 'true' : 'false'}>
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
          aria-label={windowed ? 'Full screen' : 'Windowed mode'}
          aria-pressed={windowed}
          title={windowed ? 'Return to full screen' : 'Switch to windowed mode'}
          data-onboarding-windowed-toggle
          onClick={onToggleWindowed}
        >
          {windowed ? <Maximize2 size={16} /> : <Minimize2 size={16} />}
        </button>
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
    </>
  )
}

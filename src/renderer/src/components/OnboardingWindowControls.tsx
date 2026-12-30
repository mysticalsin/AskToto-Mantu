import { useEffect, useState } from 'react'
import { Maximize2, Minimize2, Minus, X } from 'lucide-react'
import { haltAllOnboardingAudio, lockOnboardingAudio, unlockOnboardingAudio } from '../lib/onboarding-music'
import { clearOnboardingResumeSetup } from './OnboardingScreenSetup'

/**
 * A replay of set-up can be left. A first run has no way out but to finish: `onboardingDoneAt` is 0 until set-up
 * was finished once, and it survives the replay and a restart. Signed out where sign-in is required, main saves
 * nothing, so the button is not offered there.
 */
function BackToApp(): JSX.Element | null {
  const [replay, setReplay] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let active = true
    void window.toto
      ?.getSettings?.()
      .then((s) => {
        if (active) setReplay(!s.onboardingDone && s.onboardingDoneAt > 0)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [])

  const leave = async (): Promise<void> => {
    setFailed(false)
    lockOnboardingAudio()
    haltAllOnboardingAudio()
    try {
      clearOnboardingResumeSetup(window.localStorage)
    } catch {
      /* storage unavailable */
    }
    const saved = await window.toto.setSettings({ onboardingDone: true }).catch(() => null)
    if (saved?.onboardingDone) {
      // After the awaited save: the exit rebuilds the window.
      window.toto.onboardingExit('answer')
      return
    }
    unlockOnboardingAudio()
    setFailed(true)
  }

  if (!replay) return null
  return (
    <div className="no-drag absolute left-4 top-4 z-[21] flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={() => void leave()}
        className="no-drag focus-ring min-h-[44px] rounded-full border border-white/10 bg-white/[0.08] px-4 text-[12px] font-semibold text-[color:var(--color-ink-2)] hover:bg-white/[0.14]"
      >
        Back to Métis
      </button>
      {failed && (
        <p role="alert" className="m-0 text-[11px] text-[color:var(--color-danger)]">
          Métis couldn’t leave setup. Try again.
        </p>
      )}
    </div>
  )
}

/**
 * First run's window controls: Minimize, Windowed/Full-screen toggle, and Quit, top right on every
 * onboarding step across macOS and Windows. Reuses the mute button's look (no new colours).
 * A replay of set-up also gets "Back to Métis", top left.
 */
export function OnboardingWindowControls({
  quitTitle = 'Quit Métis (setup starts again next time)',
  signedOut = false
}: {
  quitTitle?: string
  /** Sign-in is required and nobody is signed in. */
  signedOut?: boolean
} = {}): JSX.Element {
  const [windowed, setWindowed] = useState(false)

  useEffect(() => {
    let active = true
    const sync = (): void => {
      void window.toto
        ?.getOnboardingWindowed?.()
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
    void window.toto
      ?.toggleOnboardingWindowed?.()
      .then((res) => {
        if (res && typeof res.windowed === 'boolean') setWindowed(res.windowed)
      })
      .catch(() => undefined)
  }

  return (
    <>
      {windowed && <div className="onboard-drag-strip" data-onboarding-drag-strip aria-hidden="true" />}
      {!signedOut && <BackToApp />}
      <div
        className="onboard-window-controls"
        data-onboarding-window-controls
        data-windowed={windowed ? 'true' : 'false'}
      >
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

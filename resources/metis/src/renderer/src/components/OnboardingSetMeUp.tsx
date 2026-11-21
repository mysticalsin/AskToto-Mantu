import { useEffect, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { appearanceSettingsPatch } from '../lib/onboarding-appearance'
import { mediaAllowed } from '../lib/recording-consent-gate'
import { recommendedOnboardingSetup } from '../lib/onboarding-set-me-up'
import { defaultSpeechDisclosure } from '../features/settings/speech-disclosure'

/** Short progress, then the finished screen. Consent stays unchecked and no OS prompt is opened. */
export function OnboardingSetMeUp({
  patch,
  onFinished
}: {
  patch?: (p: Partial<PublicSettings>) => Promise<PublicSettings>
  onFinished: () => void
}): JSX.Element {
  const [progress, setProgress] = useState(24)
  void defaultSpeechDisclosure()
  void mediaAllowed(false)
  useEffect(() => {
    const setup = recommendedOnboardingSetup()
    let live = true
    const tick = window.setInterval(() => {
      setProgress((value) => (value >= 92 ? value : value + 12))
    }, 140)
    void (async () => {
      await patch?.({
        ...appearanceSettingsPatch(setup.overlayLayout),
        overlayPlacement: setup.overlayPlacement,
        mode: setup.mode
      })
      if (!live) return
      window.setTimeout(() => {
        if (!live) return
        setProgress(100)
        onFinished()
      }, 700)
    })()
    return () => {
      live = false
      window.clearInterval(tick)
    }
  }, [onFinished, patch])
  return (
    <div
      className="onboard-bed flex w-full max-w-[440px] flex-col items-center gap-3 rounded-[20px] px-8 py-7 text-center"
      role="status"
    >
      <h1 className="m-0 text-[22px] font-semibold text-[color:var(--color-ink)]">Getting Métis ready</h1>
      <p className="m-0 text-[15px] text-[color:var(--color-ink)]">Downloading the speech model.</p>
      <p className="m-0 max-w-[380px] text-[14px] leading-relaxed text-[color:var(--color-ink-2)]">
        Métis will sit hidden at the top of your screen, and the coach on the right edge.
      </p>
      <p className="m-0 text-[14px] text-[color:var(--color-ink-2)]">
        You'll confirm recording consent before you finish.
      </p>
      <div
        role="progressbar"
        aria-label="Getting Métis ready"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progress}
        className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[color:var(--color-hair)]"
      >
        <div className="h-full rounded-full bg-[color:var(--color-accent)]" style={{ width: `${progress}%` }} />
      </div>
    </div>
  )
}

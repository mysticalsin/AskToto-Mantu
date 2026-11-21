import { useEffect } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { appearanceSettingsPatch } from '../lib/onboarding-appearance'
import { recommendedOnboardingSetup } from '../lib/onboarding-set-me-up'

/** Short progress, then the finished screen. Consent stays unchecked and no OS prompt is opened. */
export function OnboardingSetMeUp({
  patch,
  onFinished
}: {
  patch?: (p: Partial<PublicSettings>) => Promise<PublicSettings>
  onFinished: () => void
}): JSX.Element {
  useEffect(() => {
    const setup = recommendedOnboardingSetup()
    let live = true
    void (async () => {
      await patch?.({
        ...appearanceSettingsPatch(setup.overlayLayout),
        overlayPlacement: setup.overlayPlacement,
        mode: setup.mode
      })
      if (!live) return
      window.setTimeout(() => {
        if (live) onFinished()
      }, 700)
    })()
    return () => {
      live = false
    }
  }, [onFinished, patch])
  return (
    <div className="flex flex-col items-center gap-3" role="status">
      <p className="m-0 text-[22px] font-semibold text-[color:var(--color-ink)]">Setting you up</p>
      <p className="m-0 max-w-[360px] text-[14px] text-[color:var(--color-ink-2)]">
        The speech model downloads as usual. Hidden at the top of the screen is selected. The coach stays on the right
        edge. You still confirm consent before you finish.
      </p>
    </div>
  )
}

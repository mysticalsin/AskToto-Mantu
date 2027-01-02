import { useEffect, useState } from 'react'
import { AFTER_STOP_SPOOL_MINUTES } from '@shared/device-budget'
import { readBridgedDeviceTier } from '@shared/perf-onboarding-compositor'
import { isWindows } from '../lib/keys'

/** One line where speakers are shown, on the lowest tier only and only while speaker identification is on. */
export function VoiceNamesLaterLine(): JSX.Element | null {
  const lowest = readBridgedDeviceTier() === 'ultra-low-end'
  const [on, setOn] = useState(false)
  useEffect(() => {
    if (!lowest) return
    let live = true
    void window.toto
      .getSettings()
      .then((s) => live && setOn(s.speakerId.enabled))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [lowest])
  if (!lowest || !on) return null
  return (
    <p data-voice-names-later="" className="text-[11px] text-[color:var(--color-ink-3)]">
      On this {isWindows ? 'PC' : 'Mac'}, voices are told apart after you press Stop, for the first{' '}
      {AFTER_STOP_SPOOL_MINUTES} minutes of what the others say.
    </p>
  )
}

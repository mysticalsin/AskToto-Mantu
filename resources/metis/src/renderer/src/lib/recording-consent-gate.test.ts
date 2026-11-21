import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { runListenToggle, type ListenToggleActions, type StartWatchdog } from './listen-toggle'
import { mediaAllowed } from './recording-consent-gate'

const experience = readFileSync(join(__dirname, '../components/OnboardingExperience.tsx'), 'utf8')
const settings = readFileSync(join(__dirname, '../features/settings/SettingsRoot.tsx'), 'utf8')

function actions(): ListenToggleActions & { start: ReturnType<typeof vi.fn> } {
  const watchdog: StartWatchdog = { arm: () => undefined, disarm: () => undefined, dispose: () => undefined }
  const start = vi.fn()
  return { start, startListen: start, endReview: () => undefined, notify: () => undefined, watchdog }
}

describe('profile close does not grant recording', () => {
  it('keeps recording, listening, and auto-record off until Settings consent', () => {
    expect(experience).toMatch(/onClose: \(\) => void finish\(\{ recordingConsent: false, destination: 'answer' \}\)/)
    expect(mediaAllowed(false)).toEqual({ recording: false, listening: false, autoRecord: false })
    expect(mediaAllowed(true)).toEqual({ recording: true, listening: true, autoRecord: false })
    const denied = actions()
    runListenToggle({ listening: false, stopInProgress: false, recordingConsent: false }, denied)
    expect(denied.start).not.toHaveBeenCalled()
    const granted = actions()
    runListenToggle({ listening: false, stopInProgress: false, recordingConsent: true }, granted)
    expect(granted.start).toHaveBeenCalledOnce()
    expect(settings).toMatch(/I will inform participants before recording/)
    expect(settings).toMatch(/recordingConsent/)
  })
})

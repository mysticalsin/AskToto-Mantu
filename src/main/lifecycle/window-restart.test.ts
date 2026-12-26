import { describe, expect, it } from 'vitest'
import {
  captureActiveForDownloads,
  captureActiveForWindowRestart,
  type WindowRestartCaptureState
} from './window-restart'

const quiet: WindowRestartCaptureState = {
  meetingPhase: 'idle',
  loopbackArmed: false,
  cloudSttActive: false
}

describe('captureActiveForWindowRestart', () => {
  it('is idle when nothing is capturing', () => {
    expect(captureActiveForWindowRestart(quiet)).toBe(false)
    expect(captureActiveForWindowRestart({ ...quiet, meetingPhase: 'drained' })).toBe(false)
  })

  it.each([
    ['an admitting meeting', { meetingPhase: 'admitting' as const }],
    ['a capturing meeting', { meetingPhase: 'capturing' as const }],
    ['a paused meeting', { meetingPhase: 'paused' as const }],
    ['a stopping meeting', { meetingPhase: 'stopping' as const }],
    ['armed loopback audio', { loopbackArmed: true }],
    ['cloud STT', { cloudSttActive: true }]
  ] as const)('blocks restart for %s', (_label, patch) => {
    expect(captureActiveForWindowRestart({ ...quiet, ...patch })).toBe(true)
  })
})

describe('captureActiveForDownloads', () => {
  it('a setup self-test loopback does not pause downloads', () => {
    expect(captureActiveForDownloads({ ...quiet, loopbackArmed: true, audioSelfTest: true })).toBe(false)
  })

  it('a self-test does not hide a live meeting', () => {
    expect(
      captureActiveForDownloads({
        ...quiet,
        meetingPhase: 'paused',
        loopbackArmed: true,
        audioSelfTest: true
      })
    ).toBe(true)
  })

  it.each([
    ['a real armed loopback', { loopbackArmed: true }],
    ['a capturing meeting', { meetingPhase: 'capturing' as const }],
    ['cloud STT', { cloudSttActive: true }]
  ] as const)('pauses downloads for %s', (_label, patch) => {
    expect(captureActiveForDownloads({ ...quiet, audioSelfTest: false, ...patch })).toBe(true)
  })
})

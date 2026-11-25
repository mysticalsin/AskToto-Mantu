import { describe, expect, it } from 'vitest'
import { captureActiveForDownloads, captureActiveForWindowRestart, type WindowRestartCaptureState } from './window-restart'

const idle: WindowRestartCaptureState = {
  listeningActive: false,
  audioArmed: false,
  legacyListeningActive: false,
  cloudSttActive: false
}

describe('window restart capture guard', () => {
  it('enables Restart Métis window only while no capture owner is active', () => {
    expect(captureActiveForWindowRestart(idle)).toBe(false)
  })

  it.each([
    ['renderer listening', { listeningActive: true }],
    ['armed loopback audio', { audioArmed: true }],
    ['legacy listening', { legacyListeningActive: true }],
    ['cloud STT owner', { cloudSttActive: true }]
  ] as const)('disables Restart Métis window while %s is active', (_label, active) => {
    expect(captureActiveForWindowRestart({ ...idle, ...active })).toBe(true)
  })
})

describe('download capture guard', () => {
  const quiet = { ...idle, audioSelfTest: false }

  it('a setup self-test (loopback armed for a tone) does not pause a download', () => {
    expect(captureActiveForDownloads({ ...quiet, audioArmed: true, audioSelfTest: true })).toBe(false)
  })

  it.each([
    ['a real armed loopback', { audioArmed: true }],
    ['renderer listening', { listeningActive: true }],
    ['legacy listening', { legacyListeningActive: true }],
    ['cloud STT owner', { cloudSttActive: true }]
  ] as const)('still pauses for %s', (_label, active) => {
    expect(captureActiveForDownloads({ ...quiet, ...active })).toBe(true)
  })

  it('a self-test never hides a real meeting that is also running', () => {
    expect(captureActiveForDownloads({ ...quiet, audioArmed: true, audioSelfTest: true, listeningActive: true })).toBe(true)
  })
})

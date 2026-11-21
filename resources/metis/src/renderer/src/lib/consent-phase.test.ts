import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  CONSENT_PHASES,
  CONSENT_SIGNALS,
  PRE_CAPTURE_CONSENT_BODY,
  PRE_CAPTURE_CONSENT_TITLE,
  consentAbortsPending,
  consentStartsCapture,
  nextConsentPhase,
  settingsAtConsentRelease,
  type ConsentPhase,
  type ConsentSignal
} from './consent'

const expectedPhase = (phase: ConsentPhase, signal: ConsentSignal): ConsentPhase => {
  if (phase === 'idle' && signal === 'request') return 'awaitingConsent'
  if (phase !== 'awaitingConsent') return phase
  if (signal === 'acknowledge') return 'acknowledged'
  if (signal === 'decline') return 'declined'
  if (signal === 'cancel') return 'cancelled'
  return 'awaitingConsent'
}

describe('recording consent state machine', () => {
  it('does not let the timer start capture', () => {
    const next = nextConsentPhase('awaitingConsent', 'timer')
    expect(next).toBe('awaitingConsent')
    expect(consentStartsCapture(next)).toBe(false)
    expect(consentStartsCapture(nextConsentPhase('awaitingConsent', 'timer'))).toBe(false)
  })

  it('does not treat dismiss as acknowledge', () => {
    const next = nextConsentPhase('awaitingConsent', 'dismiss')
    expect(next).not.toBe('acknowledged')
    expect(consentStartsCapture(next)).toBe(false)
  })

  it('decline and cancel abort the pending start', () => {
    expect(nextConsentPhase('awaitingConsent', 'decline')).toBe('declined')
    expect(nextConsentPhase('awaitingConsent', 'cancel')).toBe('cancelled')
    expect(consentAbortsPending('declined')).toBe(true)
    expect(consentAbortsPending('cancelled')).toBe(true)
    expect(consentStartsCapture('declined')).toBe(false)
    expect(consentStartsCapture('cancelled')).toBe(false)
  })

  it('covers every phase and signal exactly once', () => {
    const seen = new Set<string>()
    for (const phase of CONSENT_PHASES) {
      for (const signal of CONSENT_SIGNALS) {
        const next = nextConsentPhase(phase, signal)
        expect(CONSENT_PHASES).toContain(next)
        expect(next).toBe(expectedPhase(phase, signal))
        seen.add(`${phase}+${signal}`)
      }
    }
    expect(seen.size).toBe(CONSENT_PHASES.length * CONSENT_SIGNALS.length)
    expect(consentStartsCapture('acknowledged')).toBe(true)
    expect(consentStartsCapture('idle')).toBe(false)
    expect(consentStartsCapture('awaitingConsent')).toBe(false)
  })

  it('re-reads settings at release instead of the request-time snapshot', () => {
    const captured = { audioSource: 'mic' as const, asrEngine: 'parakeet' as const }
    let latest: typeof captured | null = { audioSource: 'both', asrEngine: 'whisper' }
    expect(settingsAtConsentRelease(() => latest, captured)).toEqual(latest)
    latest = null
    expect(settingsAtConsentRelease(() => latest, captured)).toEqual(captured)
    const start = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8')
    const release = start.slice(start.indexOf('consentReleaseRef.current ='))
    expect(release.slice(0, 500)).toMatch(/startListenRef\.current/)
    expect(release.slice(0, 500)).toMatch(/settingsLiveRef\.current/)
    expect(release.slice(0, 500)).not.toMatch(/startListen\(rescueExisting/)
  })

  it('uses short pre-capture copy and does not say listening before capture', () => {
    expect(PRE_CAPTURE_CONSENT_TITLE).not.toMatch(/listening/i)
    expect(PRE_CAPTURE_CONSENT_BODY.toLowerCase()).toMatch(/consent/)
    expect(PRE_CAPTURE_CONSENT_BODY.toLowerCase()).toMatch(/record/)
    expect(`${PRE_CAPTURE_CONSENT_TITLE} ${PRE_CAPTURE_CONSENT_BODY}`).not.toMatch(/[—–]/)
    const reminder = readFileSync(new URL('../components/RecordingConsentReminder.tsx', import.meta.url), 'utf8')
    expect(reminder).toContain('PRE_CAPTURE_CONSENT_TITLE')
    expect(reminder).not.toMatch(/ackRef\.current\(\)/)
  })
})

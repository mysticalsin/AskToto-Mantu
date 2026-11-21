import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { AUTO_DISMISS_MS, consentStartsCapture, nextConsentPhase } from './consent'
import { MEETING_START_GRANT_TTL_MS } from '@shared/meeting-start-grant'
import { InfrastructureError, withInfraRetry } from '../../../main/features/components/speech-pack/packaged-verifier-harness'

const reminderPath = new URL('../components/RecordingConsentReminder.tsx', import.meta.url)
const appPath = new URL('../App.tsx', import.meta.url)

function reminderSource(): string {
  return readFileSync(reminderPath, 'utf8')
}

describe('explicit consent before the start grant is consumed', () => {
  it('has no skip or xfail in this file', () => {
    const src = readFileSync(new URL('./consent-grant.loop2.test.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/\b(?:it|test|describe)\.skip\b|\bxit\(|\bxdescribe\(|\bit\.todo\(|\.fails\(/)
  })

  it('counts a timeout as an infrastructure error after one retry', async () => {
    let calls = 0
    await expect(
      withInfraRetry(async () => {
        calls += 1
        await new Promise((resolve) => setTimeout(resolve, 40))
      }, 5)
    ).rejects.toBeInstanceOf(InfrastructureError)
    expect(calls).toBe(2)
  })

  it('pins the auto-dismiss timer inside the grant TTL and still refuses to start capture', () => {
    expect(AUTO_DISMISS_MS).toBe(6_000)
    expect(AUTO_DISMISS_MS).toBeLessThan(MEETING_START_GRANT_TTL_MS)
    const afterTimer = nextConsentPhase('awaitingConsent', 'timer')
    expect(afterTimer).toBe('awaitingConsent')
    expect(consentStartsCapture(afterTimer)).toBe(false)
    expect(consentStartsCapture(nextConsentPhase('awaitingConsent', 'dismiss'))).toBe(false)
    expect(consentStartsCapture(nextConsentPhase('awaitingConsent', 'acknowledge'))).toBe(true)
  })

  it('does not open capture in require-indicator mode without an Acknowledge click', () => {
    const reminder = reminderSource()
    const effect = reminder.slice(reminder.indexOf('useEffect'), reminder.indexOf('if (!open)'))
    expect(effect.indexOf('if (preCapture)')).toBeGreaterThan(-1)
    expect(effect.indexOf('if (preCapture)')).toBeLessThan(effect.indexOf('setTimeout'))
    expect(effect).not.toMatch(/ackRef\.current\(\)/)
    expect(effect).not.toMatch(/onAcknowledge\(\)/)
    const app = readFileSync(appPath, 'utf8')
    const ack = app.slice(app.indexOf('onAcknowledgeConsent'))
    expect(ack.slice(0, 400)).toMatch(/consentReleaseRef/)
    expect(app).not.toMatch(/onAckConsentReminder/)
  })

  it('puts the start marker on Acknowledge and never on Dismiss', () => {
    const reminder = reminderSource()
    expect(reminder).toMatch(/data-metis-meeting-start=""[\s\S]{0,180}Acknowledge/)
    const dismissAt = reminder.indexOf('aria-label="Dismiss"')
    expect(dismissAt).toBeGreaterThan(-1)
    expect(reminder.slice(dismissAt - 300, dismissAt)).not.toMatch(/data-metis-meeting-start/)
  })

  it('property: the timer and dismiss never start capture from any phase', () => {
    const phases = ['idle', 'awaitingConsent', 'acknowledged', 'declined', 'cancelled'] as const
    for (const phase of phases) {
      expect(consentStartsCapture(nextConsentPhase(phase, 'timer'))).toBe(phase === 'acknowledged')
      expect(consentStartsCapture(nextConsentPhase(phase, 'dismiss'))).toBe(phase === 'acknowledged')
    }
  })
})

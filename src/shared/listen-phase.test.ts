import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { AUTO_DISMISS_MS } from '../renderer/src/lib/consent'
import { MEETING_START_GRANT_TTL_MS, startGrantLikelyExpired } from './meeting-start-grant'
import {
  bannerClaimsListening,
  consentBannerDetail,
  consentBannerTitle,
  deriveListenPhase,
  type ListenPhase
} from './listen-phase'

const phases: ListenPhase[] = ['idle', 'awaiting-consent', 'admitting', 'listening', 'failed']

describe('listen phase', () => {
  it('has no skip or xfail in this file', () => {
    const src = readFileSync(new URL('./listen-phase.test.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/\b(?:it|test|describe)\.skip\b|\bxit\(|\bxdescribe\(|\bit\.todo\(/)
  })

  it('the banner claims listening only for the admitted phase', () => {
    for (const phase of phases) {
      expect(bannerClaimsListening(phase)).toBe(phase === 'listening')
      if (phase !== 'listening') {
        expect(consentBannerTitle(phase)).not.toBe('Métis is listening')
        expect(consentBannerDetail(phase).toLowerCase()).not.toContain('you’re recording')
      }
    }
    expect(consentBannerTitle('listening')).toBe('Métis is listening')
  })

  it('derives the phase from consent, admission, and failure, with admitted winning', () => {
    expect(
      deriveListenPhase({ consentPending: true, admitting: false, admitted: false, failed: false })
    ).toBe('awaiting-consent')
    expect(
      deriveListenPhase({ consentPending: false, admitting: true, admitted: false, failed: false })
    ).toBe('admitting')
    expect(
      deriveListenPhase({ consentPending: true, admitting: true, admitted: true, failed: true })
    ).toBe('listening')
    expect(
      deriveListenPhase({ consentPending: true, admitting: false, admitted: false, failed: true })
    ).toBe('failed')
    expect(
      deriveListenPhase({ consentPending: false, admitting: false, admitted: false, failed: false })
    ).toBe('idle')
  })

  it('does not claim listening when main has not admitted or no track is open', () => {
    expect(
      deriveListenPhase({ consentPending: false, admitting: true, admitted: false, capturing: false, failed: false })
    ).toBe('admitting')
    expect(
      bannerClaimsListening(
        deriveListenPhase({ consentPending: false, admitting: true, admitted: false, capturing: false, failed: false })
      )
    ).toBe(false)
    expect(
      deriveListenPhase({ consentPending: false, admitting: false, admitted: true, capturing: false, failed: false })
    ).toBe('admitting')
    expect(
      bannerClaimsListening(
        deriveListenPhase({ consentPending: false, admitting: false, admitted: true, capturing: false, failed: false })
      )
    ).toBe(false)
    expect(
      deriveListenPhase({ consentPending: false, admitting: false, admitted: true, capturing: true, failed: false })
    ).toBe('listening')
    expect(
      bannerClaimsListening(
        deriveListenPhase({ consentPending: false, admitting: false, admitted: true, capturing: true, failed: false })
      )
    ).toBe(true)
  })

  it('the consent reminder source uses that phase and keeps the ack click on the start marker', () => {
    const src = readFileSync(new URL('../renderer/src/components/RecordingConsentReminder.tsx', import.meta.url), 'utf8')
    expect(src).toContain('bannerClaimsListening')
    expect(src).toContain('data-metis-meeting-start')
  })
})

describe('meeting-start grant vs consent ack', () => {
  it('a grant minted on Start listening is still consumable when the banner auto-acks', () => {
    expect(MEETING_START_GRANT_TTL_MS).toBeGreaterThan(AUTO_DISMISS_MS)
    expect(startGrantLikelyExpired(0, AUTO_DISMISS_MS)).toBe(false)
    expect(startGrantLikelyExpired(0, MEETING_START_GRANT_TTL_MS - 1_000)).toBe(true)
    expect(startGrantLikelyExpired(0, MEETING_START_GRANT_TTL_MS - 1_001)).toBe(false)
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QuietDeferredBatch } from '@shared/quiet-mode-settings'

vi.mock('electron', () => ({
  Notification: class Notification {
    static isSupported(): boolean {
      return false
    }
  }
}))

const { configureQuietOutput, quietActionForAsk, readQuietPolicy } = await import('./quiet-output')
const { clearDeferredQuietCard, queueDeferredTrigger, readDeferralState } = await import(
  './features/session-context/deferred-quiet-card'
)

const focus = { voice: 'unknown' as const, text: 'unknown' as const }

describe('quiet output steps the deferral machine', () => {
  afterEach(() => {
    clearDeferredQuietCard()
    configureQuietOutput({})
  })

  it('quietActionForAsk records a live call as quiet before the ask is gated', () => {
    configureQuietOutput({
      getQuietMode: () => 'calls-and-screen-sharing',
      isInCall: () => true,
      readScreenShare: () => ({ available: true, state: 'not-sharing' }),
      readFocus: () => focus,
      monitorIntervalMs: 60_000
    })
    expect(quietActionForAsk('proactiveSuggestion')).toBe('defer')
    expect(readDeferralState().quiet).toBe(true)
    expect(readDeferralState().screenSharing).toBe(false)
  })

  it('quietActionForAsk records a live share', () => {
    configureQuietOutput({
      getQuietMode: () => 'calls-and-screen-sharing',
      isInCall: () => false,
      readScreenShare: () => ({ available: true, state: 'sharing' }),
      readFocus: () => focus,
      monitorIntervalMs: 60_000
    })
    expect(quietActionForAsk('autoAnswerCard')).toBe('defer')
    expect(readDeferralState().screenSharing).toBe(true)
    expect(readDeferralState().quiet).toBe(true)
  })

  it('the release callback steps quiet-end before the renderer is told', () => {
    let inCall = true
    const released: QuietDeferredBatch[] = []
    configureQuietOutput({
      getQuietMode: () => 'calls-and-screen-sharing',
      isInCall: () => inCall,
      readScreenShare: () => ({ available: true, state: 'not-sharing' }),
      readFocus: () => focus,
      onQuietReleased: (batch) => {
        expect(readDeferralState().name).toBe('released')
        released.push(batch)
      },
      monitorIntervalMs: 60_000
    })
    expect(quietActionForAsk('proactiveSuggestion')).toBe('defer')
    queueDeferredTrigger({ prompt: 'Draft', transcript: 'THEM: what is the budget', kind: 'question' })
    expect(readDeferralState().name).toBe('deferred')
    inCall = false
    readQuietPolicy()
    expect(released).toHaveLength(1)
    expect(released[0].channels).toContain('proactiveSuggestion')
    expect(readDeferralState().trigger?.kind).toBe('question')
  })
})

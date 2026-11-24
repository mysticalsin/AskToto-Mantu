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
const { clearDeferredQuietCard, endDeferredSession, noteQuietSignals, queueDeferredTrigger, readDeferralState } =
  await import('./features/session-context/deferred-quiet-card')
const { applyAskContext, createAskContextGate } = await import('./features/session-context/ask-context')
const { createAskTurns } = await import('./features/session-context/ask-turn')
const { AskStartSchema } = await import('@shared/ipc')
const { askContext } = await import('@shared/session-context-request')
type ContextHandle = import('./features/session-context/meeting-context-registry').ContextHandle
type AskGoal = import('./features/session-context/ask-handoff').AskGoal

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

  it('session end shows the held card once while the share reader still says unknown', async () => {
    configureQuietOutput({
      getQuietMode: () => 'calls-and-screen-sharing',
      isInCall: () => false,
      readScreenShare: () => ({ available: false, state: 'unknown' }),
      readFocus: () => focus,
      monitorIntervalMs: 60_000
    })
    const turns = createAskTurns({
      send: () => undefined,
      streams: new Map(),
      quietAction: quietActionForAsk
    })
    const handle = {
      snapshot: { scope: { tenantId: 'tenant-a', userId: 'owner-a', sessionId: 'meeting-1' } }
    } as unknown as ContextHandle
    await turns.begin({
      id: 'held',
      mode: 'suggest',
      handle,
      outputIntent: 'ambient',
      ask: { mode: 'suggest', outputIntent: 'ambient', prompt: 'Draft', transcript: 'HELD AFTER CALL' } as AskGoal
    })
    noteQuietSignals({ quiet: true, screenSharing: true })
    endDeferredSession('meeting-1')
    const suggest = AskStartSchema.parse({
      id: 'replay',
      mode: 'suggest',
      outputIntent: 'ambient',
      prompt: '',
      context: askContext('conversation', { field: true }),
      history: []
    })
    expect(
      applyAskContext(
        suggest,
        {
          registry: { acquire: () => null },
          frame: { processId: 1, routingId: 1 },
          redact: false,
          ownerId: 'owner-a'
        },
        createAskContextGate()
      )
    ).toBeNull()
    expect(suggest.transcript).toContain('HELD AFTER CALL')
    const replay = await turns.begin({
      id: 'replay',
      mode: 'suggest',
      handle: null,
      outputIntent: 'ambient',
      ask: suggest
    })
    expect(replay).not.toBeNull()
    expect(quietActionForAsk('proactiveSuggestion')).toBe('defer')
  })
})

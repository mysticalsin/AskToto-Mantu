import { afterEach, describe, expect, it } from 'vitest'
import { AskStartSchema, IPC, type AskStart } from '@shared/ipc'
import { TRANSCRIPT_SLOT, askContext } from '@shared/session-context-request'
import type { AskGoal } from './ask-handoff'
import type { ContextHandle } from './meeting-context-registry'
import { applyAskContext, createAskContextGate } from './ask-context'
import { createAskTurns } from './ask-turn'
import {
  clearDeferredQuietCard,
  consumeReleasedTrigger,
  endDeferredSession,
  noteQuietSignals,
  queueDeferredTrigger,
  readDeferralState
} from './deferred-quiet-card'

afterEach(() => {
  clearDeferredQuietCard()
})

/**
 * A deferred automatic card ends before the model call. The question it already captured has to ride with
 * that deferral, then feed the one replay when quiet ends. A later allow must not publish a second copy.
 */

const QUESTION = 'THEM: what is the budget for the pilot'
const LATER = 'THEM: who owns the rollout'

function askWith(transcript: string): AskGoal & { transcript: string } {
  return { mode: 'suggest', outputIntent: 'ambient', prompt: '', transcript }
}

function replay(mode: 'suggest' | 'answer', prompt: string, context: AskStart['context']): AskStart {
  return AskStartSchema.parse({
    id: 'replay',
    mode,
    outputIntent: 'ambient',
    prompt,
    context,
    history: []
  })
}

function endQuiet(): void {
  noteQuietSignals({ quiet: false, screenSharing: false })
}

async function deferQuestion(transcript: string): Promise<void> {
  const sent: Array<{ channel: string }> = []
  const turns = createAskTurns({
    send: (channel) => void sent.push({ channel }),
    streams: new Map(),
    quietAction: () => 'defer'
  })
  const turn = await turns.begin({
    id: `held-${transcript.length}`,
    mode: 'suggest',
    handle: null,
    outputIntent: 'ambient',
    ask: askWith(transcript)
  })
  expect(turn).toBeNull()
  expect(sent.map((entry) => entry.channel)).toEqual([IPC.streamDone])
}

describe('deferred automatic card context', () => {
  it('does not run the model while a call or a share defers the card', async () => {
    for (const action of ['defer', 'drop'] as const) {
      const sent: Array<{ channel: string; payload: Record<string, unknown> }> = []
      const turns = createAskTurns({
        send: (channel, payload) => void sent.push({ channel, payload: payload as Record<string, unknown> }),
        streams: new Map(),
        quietAction: () => action
      })
      const turn = await turns.begin({
        id: action,
        mode: 'suggest',
        handle: null,
        outputIntent: 'ambient',
        ask: askWith(QUESTION)
      })
      expect(turn).toBeNull()
      expect(sent.some((entry) => entry.channel === IPC.streamDelta)).toBe(false)
    }
  })

  it('replays the deferred question once quiet allows, after the live session is gone', async () => {
    await deferQuestion(QUESTION)
    endQuiet()
    const suggest = replay('suggest', '', askContext('conversation', { field: true }))
    expect(
      applyAskContext(
        suggest,
        { registry: { acquire: () => null }, frame: { processId: 1, routingId: 1 }, redact: false },
        createAskContextGate()
      )
    ).toBeNull()
    expect(suggest.transcript).toBe(QUESTION)
  })

  it('replays a deferred answer card from the same captured question', async () => {
    await deferQuestion(QUESTION)
    endQuiet()
    const answer = replay(
      'answer',
      `Draft:\n${TRANSCRIPT_SLOT}`,
      askContext('conversation', { requireTranscript: true })
    )
    expect(
      applyAskContext(
        answer,
        { registry: { acquire: () => null }, frame: { processId: 1, routingId: 1 }, redact: false },
        createAskContextGate()
      )
    ).toBeNull()
    expect(answer.prompt).toContain('budget for the pilot')
  })

  it('keeps only the latest deferred question, so the replay stays one card', async () => {
    await deferQuestion(QUESTION)
    await deferQuestion(LATER)
    endQuiet()
    const suggest = replay('suggest', '', askContext('conversation', { field: true }))
    applyAskContext(
      suggest,
      { registry: { acquire: () => null }, frame: { processId: 1, routingId: 1 }, redact: false },
      createAskContextGate()
    )
    expect(suggest.transcript).toBe(LATER)
    const again = replay('suggest', '', askContext('conversation', { field: true }))
    applyAskContext(
      again,
      { registry: { acquire: () => null }, frame: { processId: 1, routingId: 1 }, redact: false },
      createAskContextGate()
    )
    expect(again.transcript ?? '').not.toContain('rollout')
  })

  it('an omitted kind defaults to question and is released', () => {
    clearDeferredQuietCard()
    queueDeferredTrigger({ prompt: 'Draft', transcript: 'THEM: what is the budget' })
    noteQuietSignals({ quiet: false, screenSharing: false })
    expect(readDeferralState().name).toBe('released')
    expect(readDeferralState().trigger?.kind).toBe('question')
  })

  it('queues the trigger kind carried on the ask', async () => {
    clearDeferredQuietCard()
    const turns = createAskTurns({
      send: () => undefined,
      streams: new Map(),
      quietAction: () => 'defer'
    })
    const ask = {
      mode: 'suggest',
      outputIntent: 'ambient' as const,
      prompt: 'held prompt',
      transcript: 'THEM: not a question',
      triggerKind: 'objection' as const
    }
    await turns.begin({ id: 'obj', mode: 'suggest', handle: null, outputIntent: 'ambient', ask })
    expect(readDeferralState().trigger?.kind).toBe('objection')
    noteQuietSignals({ quiet: false, screenSharing: false })
    expect(readDeferralState().name).toBe('deferred')
  })

  it('does not throw when a deferred ambient ask has no goal', async () => {
    clearDeferredQuietCard()
    const turns = createAskTurns({
      send: () => undefined,
      streams: new Map(),
      quietAction: () => 'defer'
    })
    await expect(
      turns.begin({ id: 'bare', mode: 'suggest', handle: null, outputIntent: 'ambient' })
    ).resolves.toBeNull()
  })

  it('moves a released question to shown when the replay reads it', () => {
    clearDeferredQuietCard()
    queueDeferredTrigger({ prompt: 'Draft the reply', transcript: 'THEM: what is the budget', kind: 'question' })
    noteQuietSignals({ quiet: false, screenSharing: false })
    const suggest = replay('suggest', '', askContext('conversation', { field: true }))
    expect(
      applyAskContext(
        suggest,
        { registry: { acquire: () => null }, frame: { processId: 1, routingId: 1 }, redact: false },
        createAskContextGate()
      )
    ).toBeNull()
    expect(suggest.prompt).toBe('Draft the reply')
    expect(readDeferralState().name).toBe('shown')
  })

  it('copies a queued prompt onto an empty prompt or a transcript slot, and leaves other prompts alone', () => {
    const apply = (prompt: string, queuedPrompt: string) => {
      clearDeferredQuietCard()
      queueDeferredTrigger({ prompt: queuedPrompt, transcript: 'THEM: what is the budget', kind: 'question' })
      noteQuietSignals({ quiet: false, screenSharing: false })
      const answer = replay('answer', prompt, askContext('conversation', { requireTranscript: true, tailChars: 4000 }))
      applyAskContext(
        answer,
        { registry: { acquire: () => null }, frame: { processId: 1, routingId: 1 }, redact: false },
        createAskContextGate()
      )
      return answer.prompt
    }
    expect(apply('', 'Draft the reply')).toBe('Draft the reply')
    expect(apply(`Before ${TRANSCRIPT_SLOT} after`, 'Use the queued draft')).toBe('Use the queued draft')
    expect(apply('Keep this prompt', 'Other draft')).toBe('Keep this prompt')
    expect(apply('', '   ')).not.toBe('   ')
  })

  it('a call ending releases the held question even while a share is known', () => {
    clearDeferredQuietCard()
    queueDeferredTrigger({
      prompt: 'Draft',
      transcript: 'OLD transcript',
      kind: 'question',
      sessionId: 'meeting-1'
    })
    noteQuietSignals({ quiet: true, screenSharing: true })
    endDeferredSession('meeting-1')
    expect(readDeferralState().name).toBe('released')
    expect(readDeferralState().screenSharing).toBe(false)
    expect(consumeReleasedTrigger({ sessionId: 'meeting-1', ownerId: null })?.transcript).toBe('OLD transcript')
    expect(readDeferralState().trigger).toBeNull()
  })

  it('the next quiet-end does not replay a question after its session ended', () => {
    clearDeferredQuietCard()
    queueDeferredTrigger({
      prompt: 'Draft',
      transcript: 'OLD transcript',
      kind: 'question',
      sessionId: 'meeting-1'
    })
    noteQuietSignals({ quiet: false, screenSharing: false })
    endDeferredSession('meeting-1')
    noteQuietSignals({ quiet: true, screenSharing: false })
    noteQuietSignals({ quiet: false, screenSharing: false })
    const again = replay('suggest', '', askContext('conversation', { field: true }))
    applyAskContext(
      again,
      { registry: { acquire: () => null }, frame: { processId: 1, routingId: 1 }, redact: false },
      createAskContextGate()
    )
    expect(again.transcript ?? '').not.toContain('OLD transcript')
  })

  it('ending a different session leaves the held question in place', () => {
    clearDeferredQuietCard()
    queueDeferredTrigger({
      prompt: 'Draft',
      transcript: 'OLD transcript',
      kind: 'question',
      sessionId: 'meeting-1'
    })
    endDeferredSession('meeting-2')
    expect(readDeferralState().trigger?.transcript).toBe('OLD transcript')
  })

  it('a normal release drops the transcript so call end cannot show the card again', () => {
    clearDeferredQuietCard()
    queueDeferredTrigger({ prompt: 'Draft', transcript: 'SHOWN ONCE', kind: 'question', sessionId: 'meeting-1' })
    noteQuietSignals({ quiet: false, screenSharing: false })
    expect(consumeReleasedTrigger({ sessionId: 'meeting-1', ownerId: null })?.transcript).toBe('SHOWN ONCE')
    expect(readDeferralState().name).toBe('shown')
    expect(readDeferralState().trigger).toBeNull()
    endDeferredSession('meeting-1')
    expect(consumeReleasedTrigger({ sessionId: 'meeting-1', ownerId: null })).toBeNull()
  })

  it("the matching account's ask receives the deferred question and another account does not", async () => {
    clearDeferredQuietCard()
    const turns = createAskTurns({
      send: () => undefined,
      streams: new Map(),
      quietAction: () => 'defer'
    })
    const owned = {
      snapshot: {
        scope: { tenantId: 'tenant-a', userId: 'owner-a', sessionId: 'meeting-9' },
        transcript: { segments: [], interim: [] }
      }
    } as unknown as ContextHandle
    await turns.begin({
      id: 'owned-read',
      mode: 'suggest',
      handle: owned,
      outputIntent: 'ambient',
      ask: askWith('ACCOUNT A QUESTION')
    })
    noteQuietSignals({ quiet: false, screenSharing: false })
    const readAs = (userId: string): string => {
      const suggest = replay('suggest', '', askContext('conversation', { field: true }))
      applyAskContext(
        suggest,
        {
          registry: {
            acquire: () =>
              ({
                snapshot: {
                  scope: { tenantId: 'tenant-a', userId, sessionId: 'meeting-9' },
                  transcript: { segments: [], interim: [] }
                }
              }) as unknown as ContextHandle
          },
          frame: { processId: 1, routingId: 1 },
          redact: false
        },
        createAskContextGate()
      )
      return suggest.transcript ?? ''
    }
    expect(readAs('owner-b')).not.toContain('ACCOUNT A QUESTION')
    expect(readAs('owner-a')).toContain('ACCOUNT A QUESTION')
  })

  it("account A's question queued by an ask cannot reach account B", async () => {
    clearDeferredQuietCard()
    const turns = createAskTurns({
      send: () => undefined,
      streams: new Map(),
      quietAction: () => 'defer'
    })
    const handle = {
      snapshot: { scope: { tenantId: 'tenant-a', userId: 'owner-a', sessionId: 'meeting-9' } }
    } as unknown as ContextHandle
    await turns.begin({
      id: 'owned',
      mode: 'suggest',
      handle,
      outputIntent: 'ambient',
      ask: askWith('ACCOUNT A QUESTION')
    })
    noteQuietSignals({ quiet: false, screenSharing: false })
    expect(consumeReleasedTrigger({ sessionId: 'meeting-9', ownerId: 'owner-b' })).toBeNull()
    expect(consumeReleasedTrigger({ sessionId: 'meeting-9', ownerId: 'owner-a' })?.transcript).toBe(
      'ACCOUNT A QUESTION'
    )
  })

  it("account A's question cannot reach account B's ask", () => {
    clearDeferredQuietCard()
    queueDeferredTrigger({
      prompt: 'Draft',
      transcript: 'ACCOUNT A QUESTION',
      kind: 'question',
      sessionId: 'meeting-1',
      ownerId: 'owner-a'
    })
    noteQuietSignals({ quiet: false, screenSharing: false })
    expect(consumeReleasedTrigger({ sessionId: 'meeting-1', ownerId: 'owner-b' })).toBeNull()
    expect(consumeReleasedTrigger({ sessionId: 'meeting-2', ownerId: 'owner-a' })).toBeNull()
    expect(consumeReleasedTrigger({ sessionId: 'meeting-1', ownerId: 'owner-a' })?.transcript).toBe(
      'ACCOUNT A QUESTION'
    )
    expect(readDeferralState().trigger).toBeNull()
  })

  it('after session end only the same owner can read, and a missing owner cannot', () => {
    clearDeferredQuietCard()
    queueDeferredTrigger({
      prompt: 'Draft',
      transcript: 'HELD AFTER CALL',
      kind: 'question',
      sessionId: 'meeting-1',
      ownerId: 'owner-a'
    })
    noteQuietSignals({ quiet: true, screenSharing: true })
    endDeferredSession('meeting-1')
    expect(readDeferralState().name).toBe('released')
    expect(consumeReleasedTrigger({ sessionId: null, ownerId: null })).toBeNull()
    expect(consumeReleasedTrigger({ sessionId: null, ownerId: 'owner-b' })).toBeNull()
    expect(consumeReleasedTrigger({ sessionId: 'meeting-2', ownerId: 'owner-a' })).toBeNull()
    expect(consumeReleasedTrigger({ sessionId: null, ownerId: 'owner-a' })?.transcript).toBe('HELD AFTER CALL')
    expect(readDeferralState().trigger).toBeNull()
  })

  it('a dropped card is not replayed later', async () => {
    const turns = createAskTurns({
      send: () => undefined,
      streams: new Map(),
      quietAction: () => 'drop'
    })
    expect(
      await turns.begin({
        id: 'dropped',
        mode: 'suggest',
        handle: null,
        outputIntent: 'ambient',
        ask: askWith(QUESTION)
      })
    ).toBeNull()
    endQuiet()
    const suggest = replay('suggest', '', askContext('conversation', { field: true }))
    applyAskContext(
      suggest,
      { registry: { acquire: () => null }, frame: { processId: 1, routingId: 1 }, redact: false },
      createAskContextGate()
    )
    expect(suggest.transcript ?? '').not.toContain('budget')
  })
})

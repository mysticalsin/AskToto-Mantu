import { describe, expect, it } from 'vitest'
import {
  CONVERSATION_LIMITS,
  CONVERSATION_REASONS,
  ConversationSnapshotSchema,
  type ConversationReason,
  conversationReasonCopy
} from './conversation-session'

const SCREEN_LOCKED = 'Conversation stopped because the screen locked.'
const COMPUTER_ASLEEP = 'Conversation stopped because the computer went to sleep.'

describe('conversation sleep and lock copy (FA-07)', () => {
  it('uses one neutral sentence on Windows and macOS, and neither sentence names a Mac', () => {
    expect(conversationReasonCopy('screen_locked')).toBe(SCREEN_LOCKED)
    expect(conversationReasonCopy('system_suspend')).toBe(COMPUTER_ASLEEP)
    for (const sentence of [conversationReasonCopy('screen_locked'), conversationReasonCopy('system_suspend')]) {
      expect(sentence).not.toMatch(/\bmac\b/i)
      expect(sentence).not.toMatch(/\b(windows|pc|macos|macintosh)\b/i)
      expect(sentence).toBe(sentence.trim())
      expect(sentence).not.toMatch(/[\r\n\t]/)
      expect(sentence).not.toMatch(/—|–/)
      expect(sentence.length).toBeGreaterThan(0)
      expect(sentence.length).toBeLessThanOrEqual(200)
      expect(sentence).not.toMatch(/system_suspend|screen_locked|error/i)
    }
    expect(conversationReasonCopy('screen_locked').toLowerCase()).toContain('the screen locked')
    expect(conversationReasonCopy('system_suspend').toLowerCase()).toContain('the computer went to sleep')
    expect(conversationReasonCopy('screen_locked')).not.toBe(conversationReasonCopy('system_suspend'))
    expect(conversationReasonCopy('idle_timeout')).toBe('Conversation ended after 5 minutes of silence.')
    expect(conversationReasonCopy('max_duration')).toBe(
      'Conversation ended after 30 minutes. Start a new one to keep talking.'
    )
  })

  it('keeps every conversation reason sentence free of the word Mac', () => {
    for (const reason of CONVERSATION_REASONS) {
      expect(conversationReasonCopy(reason), reason).not.toMatch(/\bmac\b/i)
    }
  })

  it('is the only conversation copy that mentions sleep or the screen locking', () => {
    const hits = CONVERSATION_REASONS.filter((reason) =>
      /went to sleep|screen locked/i.test(conversationReasonCopy(reason))
    )
    expect(hits).toEqual(['screen_locked', 'system_suspend'])
    expect(conversationReasonCopy('screen_locked')).toBe(SCREEN_LOCKED)
    expect(conversationReasonCopy('system_suspend')).toBe(COMPUTER_ASLEEP)
  })

  it('puts the neutral sentence on the snapshot, and drops a mistyped or empty reason', () => {
    const message = conversationReasonCopy('screen_locked')
    expect(message).toBe(SCREEN_LOCKED)
    expect(message).not.toMatch(/\bmac\b/i)
    const snapshot = {
      revision: 0,
      state: 'ended',
      active: false,
      stopAvailable: false,
      sessionId: null,
      startedAt: null,
      idleExpiresAt: null,
      maxExpiresAt: null,
      replyGeneration: 0,
      limits: { idleMs: CONVERSATION_LIMITS.idleMs, maxMs: CONVERSATION_LIMITS.maxMs, status: 'PROPOSED' },
      reason: 'screen_locked',
      message,
      enabled: false
    }
    const parsed = ConversationSnapshotSchema.safeParse(snapshot)
    expect(parsed.success).toBe(true)
    if (parsed.success) expect(JSON.stringify(parsed.data)).not.toMatch(/\bmac\b/i)
    expect(ConversationSnapshotSchema.safeParse({ ...snapshot, transcript: 'spoken words' }).success).toBe(false)
    expect(ConversationSnapshotSchema.safeParse({ ...snapshot, message: 'x'.repeat(201) }).success).toBe(false)
    expect(conversationReasonCopy('' as ConversationReason)).toBeUndefined()
    expect(conversationReasonCopy('system_suspend ' as ConversationReason)).toBeUndefined()
    expect(conversationReasonCopy(undefined as unknown as ConversationReason)).toBeUndefined()
  })
})

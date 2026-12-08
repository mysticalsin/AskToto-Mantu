import { describe, expect, it } from 'vitest'
import { DICTATION_STATUS_MESSAGE_MAX, DictationStatusSchema } from '@shared/dictation-status'
import { DICTATION_REASON_COPY, formatSecureInputMessage, toDictationStatus } from './dictation-status'
import type { DictationReason, DictationSnapshot } from './dictation-session'

// Typed as the full union so a new DictationReason without copy fails to compile here as well as at the table.
const ALL: Record<DictationReason, true> = Object.fromEntries(
  Object.keys(DICTATION_REASON_COPY).map((k) => [k, true])
) as Record<DictationReason, true>

describe('dictation status copy (G30)', () => {
  it('has fixed sentence-case copy for every reason, none saying Error', () => {
    for (const reason of Object.keys(ALL) as DictationReason[]) {
      const copy = DICTATION_REASON_COPY[reason]
      expect(copy, reason).toBeTruthy()
      expect(copy.length, reason).toBeLessThanOrEqual(DICTATION_STATUS_MESSAGE_MAX)
      expect(copy, reason).toMatch(/^[A-ZÉ]/)
      expect(copy, reason).toMatch(/[.]$/)
      expect(copy.toLowerCase(), reason).not.toContain('error')
    }
  })

  it('uses the agreed wording for the sensitive refusals', () => {
    expect(DICTATION_REASON_COPY.secure_field).toBe("This field is a password, so Métis didn't type into it.")
    expect(DICTATION_REASON_COPY.target_changed).toBe("The window changed, so Métis didn't type.")
    expect(DICTATION_REASON_COPY.meeting_recording).toBe('Dictation is off while Métis records a meeting.')
  })

  it('maps a snapshot to a status that drops the turn id and the raw reason', () => {
    const snapshot: DictationSnapshot = {
      revision: 7,
      state: 'failed',
      turnId: 'turn-secret',
      reason: 'secure_field',
      enabled: true,
      shortcut: 'running'
    }
    const status = toDictationStatus(snapshot)
    expect(status).toEqual({
      revision: 7,
      state: 'failed',
      message: DICTATION_REASON_COPY.secure_field,
      enabled: true,
      shortcut: 'running'
    })
    expect(JSON.stringify(status)).not.toContain('turn-secret')
    expect(DictationStatusSchema.safeParse(status).success).toBe(true)
  })

  it('has no message without a reason', () => {
    expect(
      toDictationStatus({ revision: 1, state: 'idle', turnId: null, reason: null, enabled: true, shortcut: 'running' })
        .message
    ).toBeNull()
  })
})

describe('DictationStatusSchema', () => {
  const ok = { revision: 1, state: 'listening', message: null, enabled: true, shortcut: 'running' }
  it('accepts a valid status', () => {
    expect(DictationStatusSchema.safeParse(ok).success).toBe(true)
  })
  it('refuses any extra field, so no text can ride along', () => {
    expect(DictationStatusSchema.safeParse({ ...ok, transcript: 'hello' }).success).toBe(false)
    expect(DictationStatusSchema.safeParse({ ...ok, text: 'x' }).success).toBe(false)
  })
  it('refuses an unknown state, a long message and a missing field', () => {
    expect(DictationStatusSchema.safeParse({ ...ok, state: 'recording' }).success).toBe(false)
    expect(DictationStatusSchema.safeParse({ ...ok, message: 'x'.repeat(121) }).success).toBe(false)
    expect(DictationStatusSchema.safeParse({ revision: 1, state: 'idle', enabled: true }).success).toBe(false)
  })
  it('carries whether the key can act, and refuses a state it does not know', () => {
    for (const shortcut of ['off', 'running', 'paused', 'unavailable', 'stopped']) {
      expect(DictationStatusSchema.safeParse({ ...ok, shortcut }).success, shortcut).toBe(true)
    }
    expect(DictationStatusSchema.safeParse({ ...ok, shortcut: 'broken' }).success).toBe(false)
    expect(DictationStatusSchema.safeParse({ revision: 1, state: 'idle', message: null, enabled: true }).success).toBe(
      false
    )
  })
})

const SCREEN_LOCKED = 'The screen locked, so dictation stopped.'
const COMPUTER_ASLEEP = 'The computer went to sleep, so dictation stopped.'

describe('dictation sleep and lock copy (FA-07)', () => {
  it('uses one neutral sentence on Windows and macOS, and neither sentence names a Mac', () => {
    expect(DICTATION_REASON_COPY.screen_locked).toBe(SCREEN_LOCKED)
    expect(DICTATION_REASON_COPY.system_suspend).toBe(COMPUTER_ASLEEP)
    for (const sentence of [DICTATION_REASON_COPY.screen_locked, DICTATION_REASON_COPY.system_suspend]) {
      expect(sentence).not.toMatch(/\bmac\b/i)
      expect(sentence).not.toMatch(/\b(windows|pc|macos|macintosh)\b/i)
      expect(sentence).toBe(sentence.trim())
      expect(sentence).not.toMatch(/[\r\n\t]/)
      expect(sentence).not.toMatch(/—|–/)
      expect(sentence.length).toBeGreaterThan(0)
      expect(sentence.length).toBeLessThanOrEqual(DICTATION_STATUS_MESSAGE_MAX)
      expect(sentence).not.toMatch(/system_suspend|screen_locked|error/i)
    }
    expect(DICTATION_REASON_COPY.screen_locked.toLowerCase()).toContain('the screen locked')
    expect(DICTATION_REASON_COPY.system_suspend.toLowerCase()).toContain('the computer went to sleep')
    expect(DICTATION_REASON_COPY.screen_locked).not.toBe(DICTATION_REASON_COPY.system_suspend)
    expect(DICTATION_REASON_COPY.timeout).toBe('Dictation ran too long and stopped.')
  })

  it('keeps every dictation status sentence free of the word Mac', () => {
    for (const reason of Object.keys(ALL) as DictationReason[]) {
      expect(DICTATION_REASON_COPY[reason], reason).not.toMatch(/\bmac\b/i)
    }
  })

  it('publishes the neutral sentences, and a mistyped reason publishes nothing', () => {
    const published = toDictationStatus({
      revision: 0,
      state: 'failed',
      turnId: null,
      reason: 'system_suspend',
      enabled: false,
      shortcut: 'stopped'
    })
    expect(published.message).toBe(COMPUTER_ASLEEP)
    expect(published.message).not.toMatch(/\bmac\b/i)
    expect(JSON.stringify(published)).not.toMatch(/\bmac\b/i)
    expect(DictationStatusSchema.safeParse(published).success).toBe(true)

    const locked = toDictationStatus({
      revision: 0,
      state: 'idle',
      turnId: null,
      reason: 'screen_locked',
      enabled: true,
      shortcut: 'paused'
    })
    expect(locked.message).toBe(SCREEN_LOCKED)
    expect(locked.message).not.toMatch(/\bmac\b/i)
    expect(DictationStatusSchema.safeParse(locked).success).toBe(true)

    const mistyped = toDictationStatus({
      revision: 1,
      state: 'failed',
      turnId: null,
      reason: ' system_suspend' as DictationReason,
      enabled: true,
      shortcut: 'running'
    })
    expect(mistyped.message).toBeNull()
    expect(JSON.stringify(mistyped)).not.toMatch(/\bmac\b/i)
  })
})

describe('secure input app attribution copy (V8)', () => {
  it('names the blocking app cleanly when Secure Event Input reports one', () => {
    const status = toDictationStatus({
      revision: 3,
      state: 'failed',
      turnId: null,
      reason: 'secure_field',
      enabled: true,
      shortcut: 'running',
      secureInputApp: '1Password'
    })
    expect(status.message).toBe("Secure input is active in 1Password, so Métis didn't type.")
    expect(DictationStatusSchema.safeParse(status).success).toBe(true)
    expect(JSON.stringify(status)).not.toContain('secureInputApp')
  })

  it('suggests lock and unlock when loginwindow holds Secure Event Input', () => {
    const status = toDictationStatus({
      revision: 4,
      state: 'failed',
      turnId: null,
      reason: 'secure_field',
      enabled: true,
      shortcut: 'running',
      secureInputApp: 'loginwindow'
    })
    expect(status.message).toBe('Secure input is locked by loginwindow. Lock and unlock your screen to clear it.')
    expect(DictationStatusSchema.safeParse(status).success).toBe(true)
    expect(formatSecureInputMessage('   ')).toBeNull()
  })
})

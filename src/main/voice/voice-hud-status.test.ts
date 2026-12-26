import { describe, expect, it } from 'vitest'
import { DictationStatusSchema } from '@shared/dictation-status'
import type { VoiceStateSnapshot } from '@shared/voice/voice-turn'
import { voiceHudStatus } from './voice-hud-status'

const snap = (over: Partial<VoiceStateSnapshot>): VoiceStateSnapshot => ({
  revision: 4,
  state: 'idle',
  turnId: null,
  reason: null,
  message: null,
  enabled: true,
  shortcut: 'running',
  ...over
})

describe('voice snapshot as indicator status', () => {
  it('says "starting" until the microphone is really live, then "listening"', () => {
    expect(voiceHudStatus(snap({ state: 'listening', turnId: 't', capturing: false })).state).toBe('starting')
    expect(voiceHudStatus(snap({ state: 'listening', turnId: 't', capturing: true })).state).toBe('listening')
    expect(voiceHudStatus(snap({ state: 'listening', turnId: 't' })).state).toBe('listening')
  })

  it('maps thinking and a failure with its fixed copy', () => {
    expect(voiceHudStatus(snap({ state: 'thinking', turnId: 't' })).state).toBe('thinking')
    const failed = voiceHudStatus(snap({ state: 'failed', reason: 'no_speech', message: "Didn't catch that." }))
    expect(failed).toMatchObject({ state: 'failed', message: "Didn't catch that." })
  })

  it('everything else hides the indicator (idle), including the states the pill owns after a turn', () => {
    for (const state of ['off', 'idle', 'proposing', 'confirming', 'executing', 'done', 'uncertain'] as const) {
      expect(voiceHudStatus(snap({ state })).state).toBe(state === 'off' ? 'off' : 'idle')
    }
  })

  it('always satisfies the dictation status schema and carries no turn id', () => {
    for (const state of ['off', 'idle', 'listening', 'thinking', 'failed'] as const) {
      const status = voiceHudStatus(snap({ state, turnId: 'secret-turn', message: state === 'failed' ? 'x' : null }))
      expect(DictationStatusSchema.safeParse(status).success).toBe(true)
      expect(JSON.stringify(status)).not.toContain('secret-turn')
    }
  })
})

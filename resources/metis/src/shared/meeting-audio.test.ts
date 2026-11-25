import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from './ipc'
import { DATA_STORES } from './data-store-inventory'
import {
  MEETING_AUDIO_BUDGET_BYTES,
  MEETING_AUDIO_MAX_AGE_MS,
  MeetingAudioStatusSchema,
  carefulPassNote
} from './meeting-audio'
import { findSetting } from './settings-registry'

describe('temporary meeting audio contract', () => {
  it('is on by default, owned by its own settings module, and visible in the registry', () => {
    expect((DEFAULT_SETTINGS as Record<string, unknown>).keepMeetingAudioForCarefulPass).toBe(true)
    expect(findSetting('keepMeetingAudioForCarefulPass')).toMatchObject({ kind: 'boolean', default: true, owner: 'meeting-audio', mainOnly: false })
  })

  it('bounds the audio by time (24 hours) and size (1.5 GB)', () => {
    expect(MEETING_AUDIO_MAX_AGE_MS).toBe(24 * 60 * 60 * 1000)
    expect(MEETING_AUDIO_BUDGET_BYTES).toBe(1_500_000_000)
  })

  it('is an erased, encrypted, never exported data store', () => {
    const store = DATA_STORES.find((s) => s.id === 'meeting-audio')
    expect(store).toMatchObject({ erase: 'delete', encryptedAtRest: 'always', exportable: false, location: 'user-data', paths: ['meeting-audio'] })
  })

  it('words the quiet progress line without an ellipsis glyph or an em dash', () => {
    expect(carefulPassNote({ state: 'running', percent: 40 })).toBe('Improving transcript... 40%')
    expect(carefulPassNote({ state: 'queued' })).toBe('Improving transcript...')
    expect(carefulPassNote({ state: 'none' })).toBeNull()
    expect(carefulPassNote({ state: 'done' })).toBeNull()
    expect(carefulPassNote({ state: 'done', limited: true })).toMatch(/part of the meeting/)
    for (const state of ['queued', 'waiting', 'running'] as const) expect(carefulPassNote({ state, percent: 1 }) ?? '').not.toMatch(/[—…]/)
  })

  it('accepts only closed status shapes', () => {
    expect(MeetingAudioStatusSchema.safeParse({ state: 'running', percent: 10 }).success).toBe(true)
    expect(MeetingAudioStatusSchema.safeParse({ state: 'running', percent: 101 }).success).toBe(false)
    expect(MeetingAudioStatusSchema.safeParse({ state: 'running', text: 'hello' }).success).toBe(false)
    expect(MeetingAudioStatusSchema.safeParse({ state: 'waiting', waitingFor: 'thermal' }).success).toBe(true)
  })
})

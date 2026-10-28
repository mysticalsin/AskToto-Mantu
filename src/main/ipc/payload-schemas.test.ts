/**
 * SEC-212 W9: the main-window IPC handlers that used a cast plus typeof checks now parse their payload with a
 * strict zod schema, so an unknown key or a wrong type is refused instead of being quietly ignored.
 */
import { describe, expect, it } from 'vitest'
import {
  AnswerFeedbackPayloadSchema,
  ArmAudioPayloadSchema,
  AskIdPayloadSchema,
  CloudSttStartPayloadSchema,
  OpenMailDraftPayloadSchema,
  RecapPdfPayloadSchema,
  SpeakerEmbedPayloadSchema,
  WindowMoveByPayloadSchema,
  WindowResizePayloadSchema,
  parseIpcPayload
} from './payload-schemas'

const rejects = (schema: Parameters<typeof parseIpcPayload>[0], value: unknown) =>
  expect(parseIpcPayload(schema, value)).toBeUndefined()

describe('parseIpcPayload', () => {
  it('returns the parsed value or undefined, never throws', () => {
    expect(parseIpcPayload(ArmAudioPayloadSchema, true)).toBe(true)
    expect(parseIpcPayload(ArmAudioPayloadSchema, 'yes')).toBeUndefined()
  })
})

describe('cloudSttStart payload', () => {
  const ok = {
    provider: 'soniox',
    asrLanguage: 'en',
    pinnedLang: null,
    profileName: 'A',
    meetingId: '1',
    captureId: 'c'
  }
  it('accepts exactly what the preload sends, including omitted optionals', () => {
    expect(parseIpcPayload(CloudSttStartPayloadSchema, ok)).toEqual(ok)
    expect(parseIpcPayload(CloudSttStartPayloadSchema, { provider: 'soniox' })).toEqual({ provider: 'soniox' })
  })
  it('refuses an extra key, a wrong type and an oversized string', () => {
    rejects(CloudSttStartPayloadSchema, { ...ok, token: 'x' })
    rejects(CloudSttStartPayloadSchema, { ...ok, asrLanguage: 5 })
    rejects(CloudSttStartPayloadSchema, { ...ok, captureId: 'x'.repeat(129) })
    rejects(CloudSttStartPayloadSchema, 'soniox')
  })
})

describe('speakerEmbed payload', () => {
  it('accepts samples, speaker and startedAt', () => {
    const value = { samples: new Float32Array(4), speaker: 'them', startedAt: 5 }
    expect(parseIpcPayload(SpeakerEmbedPayloadSchema, value)).toEqual(value)
    expect(parseIpcPayload(SpeakerEmbedPayloadSchema, { samples: new Float32Array(1), speaker: 'you' })).toBeDefined()
  })
  it('refuses an extra key, non-Float32Array audio and audio over 30 s', () => {
    rejects(SpeakerEmbedPayloadSchema, { samples: new Float32Array(1), speaker: 'you', extra: 1 })
    rejects(SpeakerEmbedPayloadSchema, { samples: [1, 2], speaker: 'you' })
    rejects(SpeakerEmbedPayloadSchema, { samples: new Float32Array(16_000 * 30 + 1), speaker: 'you' })
    expect(
      parseIpcPayload(SpeakerEmbedPayloadSchema, { samples: new Float32Array(16_000 * 30), speaker: 'you' })
    ).toBeDefined()
  })
})

describe('askCancel and armAudio payloads', () => {
  it('askCancel takes a bounded non-empty string only', () => {
    expect(parseIpcPayload(AskIdPayloadSchema, 'abc')).toBe('abc')
    rejects(AskIdPayloadSchema, '')
    rejects(AskIdPayloadSchema, { id: 'abc' })
    rejects(AskIdPayloadSchema, 'x'.repeat(201))
  })
  it('armAudio takes a boolean only', () => {
    expect(parseIpcPayload(ArmAudioPayloadSchema, false)).toBe(false)
    rejects(ArmAudioPayloadSchema, 1)
    rejects(ArmAudioPayloadSchema, undefined)
  })
})

describe('answerFeedback payload', () => {
  it('accepts the shared AnswerFeedback shape', () => {
    expect(parseIpcPayload(AnswerFeedbackPayloadSchema, { rating: 'up', kind: 'answer', askId: 'a' })).toEqual({
      rating: 'up',
      kind: 'answer',
      askId: 'a'
    })
    expect(parseIpcPayload(AnswerFeedbackPayloadSchema, { rating: 'down', askId: undefined })).toBeDefined()
  })
  it('refuses another rating, an extra key (such as answer text) and a non-object', () => {
    rejects(AnswerFeedbackPayloadSchema, { rating: 'meh' })
    rejects(AnswerFeedbackPayloadSchema, { rating: 'up', text: 'the answer' })
    rejects(AnswerFeedbackPayloadSchema, null)
  })
})

describe('recapPdf and openMailDraft payloads', () => {
  it('recapPdf accepts markdown and an optional title; refuses extras', () => {
    expect(parseIpcPayload(RecapPdfPayloadSchema, { markdown: '# x', title: 't' })).toEqual({
      markdown: '# x',
      title: 't'
    })
    expect(parseIpcPayload(RecapPdfPayloadSchema, { markdown: '# x' })).toBeDefined()
    rejects(RecapPdfPayloadSchema, { markdown: '# x', path: '/etc/passwd' })
    rejects(RecapPdfPayloadSchema, { markdown: 5 })
    rejects(RecapPdfPayloadSchema, {})
  })
  it('openMailDraft accepts subject and body; refuses extras such as recipients', () => {
    expect(parseIpcPayload(OpenMailDraftPayloadSchema, { subject: 's', body: 'b' })).toEqual({
      subject: 's',
      body: 'b'
    })
    rejects(OpenMailDraftPayloadSchema, { subject: 's', body: 'b', to: 'a@b.c' })
    rejects(OpenMailDraftPayloadSchema, { subject: 1, body: 'b' })
  })
})

describe('window geometry payloads', () => {
  it('windowResize accepts height and optional width, and still lets the handler clamp non-finite numbers', () => {
    expect(parseIpcPayload(WindowResizePayloadSchema, { height: 40, width: 200 })).toEqual({ height: 40, width: 200 })
    expect(parseIpcPayload(WindowResizePayloadSchema, { height: 40, width: undefined })).toBeDefined()
    expect(parseIpcPayload(WindowResizePayloadSchema, { height: Number.NaN })).toBeDefined()
  })
  it('windowResize refuses extra keys and non-numbers', () => {
    rejects(WindowResizePayloadSchema, { height: 40, x: 1 })
    rejects(WindowResizePayloadSchema, { height: '40' })
    rejects(WindowResizePayloadSchema, undefined)
  })
  it('windowMoveBy requires numeric dx and dy and refuses extras', () => {
    expect(parseIpcPayload(WindowMoveByPayloadSchema, { dx: 1, dy: -2 })).toEqual({ dx: 1, dy: -2 })
    rejects(WindowMoveByPayloadSchema, { dx: 1 })
    rejects(WindowMoveByPayloadSchema, { dx: 1, dy: 2, z: 3 })
    rejects(WindowMoveByPayloadSchema, { dx: '1', dy: 2 })
  })
})

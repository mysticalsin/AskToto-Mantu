import { describe, expect, it } from 'vitest'
import { askPlaceholder, askReadinessFromSettings, captureControlHint, captureWaitingStatus, thinkingControlHint } from './ask-placeholder'

describe('ask placeholder', () => {
  it('keeps the screen invitation when an AI can answer', () => {
    expect(askPlaceholder({ listening: false, hasAnswer: false, readiness: 'ready' })).toBe(
      'Ask anything about your screen'
    )
    expect(askPlaceholder({ listening: true, hasAnswer: false })).toBe('Ask anything about the meeting')
    expect(askPlaceholder({ listening: false, hasAnswer: true })).toBe('Ask a follow-up…')
  })

  it('asks for Dust when that is the provider and it is not signed in', () => {
    expect(askReadinessFromSettings({ provider: 'dust', providerReady: false })).toBe('dust')
    expect(askPlaceholder({ listening: false, hasAnswer: false, readiness: 'dust' })).toBe(
      'Sign in to Dust to ask about your screen'
    )
    expect(askPlaceholder({ listening: true, hasAnswer: false, readiness: 'dust' })).toBe(
      'Sign in to Dust to ask about this meeting'
    )
  })

  it('points at Settings when another AI is not connected', () => {
    expect(askReadinessFromSettings({ provider: 'anthropic', providerReady: false })).toBe('connect')
    expect(askPlaceholder({ listening: false, hasAnswer: false, readiness: 'connect' })).toBe(
      'Connect your AI in Settings to ask'
    )
  })

  it('keeps the capture shortcut and says when a shot cannot be used yet', () => {
    expect(captureControlHint({ accelLabel: 'Ctrl+Shift+S' })).toBe('Capture screen (Ctrl+Shift+S)')
    expect(captureControlHint({ accelLabel: 'Ctrl+Shift+S', readiness: 'dust' })).toBe(
      'Sign in to Dust before capturing the screen (Ctrl+Shift+S)'
    )
    expect(captureControlHint({ accelLabel: '', readiness: 'connect' })).toBe(
      'Connect an AI in Settings before capturing the screen'
    )
    expect(captureControlHint({ accelLabel: 'Ctrl+Shift+S', privateView: true, readiness: 'dust' })).toBe(
      'Private View is on, so the screen stays hidden (Ctrl+Shift+S)'
    )
    expect(captureWaitingStatus('dust')).toBe('Sign in to Dust first')
    expect(captureWaitingStatus('ready')).toBeUndefined()
  })

  it('says deep thinking waits when no AI can answer yet', () => {
    expect(thinkingControlHint(false, 'dust')).toBe('Deep thinking waits until you sign in to Dust')
    expect(thinkingControlHint(true, 'connect')).toBe('Deep thinking waits until an AI is connected')
    expect(thinkingControlHint(false, 'ready')).toBe('Deep thinking off: quicker answers')
    expect(thinkingControlHint(true, 'unknown')).toBe('Deep thinking on: slower, more careful answers')
  })

  it('treats a local fallback as ready and a missing settings object as unknown', () => {
    expect(askReadinessFromSettings({ provider: 'dust', providerReady: false, localFallbackReady: true })).toBe('ready')
    expect(askReadinessFromSettings(null)).toBe('unknown')
    expect(askPlaceholder({ listening: false, hasAnswer: false, readiness: 'unknown' })).toBe(
      'Ask anything about your screen'
    )
  })
})
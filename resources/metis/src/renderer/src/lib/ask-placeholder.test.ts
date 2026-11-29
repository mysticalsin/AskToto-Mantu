import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { SCREEN_READER_ABSENT } from '@shared/ocr-availability'
import {
  ASK_BAR_INVITATION,
  blankAskNotice,
  askPlaceholder,
  askReadinessFromSettings,
  captureControlHint,
  captureReaderHint,
  hideFromCaptureHint,
  privateViewDesc,
  screenAskHint,
  captureWaitingStatus,
  screenReaderFromAvailability,
  thinkingControlHint
} from './ask-placeholder'

describe('ask placeholder', () => {
  it('keeps the screen invitation when an AI can answer', () => {
    expect(askPlaceholder({ listening: false, hasAnswer: false, readiness: 'ready' })).toBe(ASK_BAR_INVITATION)
    expect(askPlaceholder({ listening: true, hasAnswer: false })).toBe('Ask anything about the meeting')
    expect(askPlaceholder({ listening: false, hasAnswer: true })).toBe('Ask a follow-up…')
  })

  it('asks for Dust when that is the provider and it is not signed in, without saying Dust sees the screen', () => {
    expect(askReadinessFromSettings({ provider: 'dust', providerReady: false })).toBe('dust')
    expect(askPlaceholder({ listening: false, hasAnswer: false, readiness: 'dust' })).toBe(ASK_BAR_INVITATION)
    expect(askPlaceholder({ listening: false, hasAnswer: false, readiness: 'dust', screenReader: 'on' })).toBe(
      ASK_BAR_INVITATION
    )
    expect(askPlaceholder({ listening: true, hasAnswer: false, readiness: 'dust' })).toBe(
      'Sign in to Dust to ask about this meeting'
    )
    expect(askPlaceholder({ listening: false, hasAnswer: true, readiness: 'dust' })).toBe(
      'Sign in to Dust to ask a follow-up'
    )
    expect(askPlaceholder({ listening: false, hasAnswer: false, readiness: 'dust', screenReader: 'on' })).not.toMatch(
      /Sign in to Dust to ask about your screen/
    )
  })

  it('invites a question on the visible bar when another AI is not connected', () => {
    expect(askReadinessFromSettings({ provider: 'anthropic', providerReady: false })).toBe('connect')
    expect(askPlaceholder({ listening: false, hasAnswer: false, readiness: 'connect' })).toBe(ASK_BAR_INVITATION)
  })

  it('keeps the capture shortcut and does not wait on an AI to see the screen', () => {
    expect(captureControlHint({ accelLabel: 'Ctrl+Shift+S' })).toBe('Capture screen (Ctrl+Shift+S)')
    expect(captureControlHint({ accelLabel: 'Ctrl+Shift+S', readiness: 'dust' })).toBe(
      'Capture screen (Ctrl+Shift+S)'
    )
    expect(captureControlHint({ accelLabel: '', readiness: 'connect' })).toBe('Capture screen')
    expect(captureControlHint({ accelLabel: 'Ctrl+Shift+S', privateView: true, readiness: 'dust' })).toBe(
      'Private View is on, so the screen stays hidden (Ctrl+Shift+S)'
    )
    expect(captureWaitingStatus('dust')).toBeUndefined()
    expect(captureWaitingStatus('connect')).toBeUndefined()
    expect(captureWaitingStatus('ready')).toBeUndefined()
    expect(captureWaitingStatus('ready', true)).toBe('Private View is on')
  })

  it('does not say screen questions answer from context when the reader is off', () => {
    expect(privateViewDesc('off')).toBe(
      'The screen reader is not on this computer, so this does not change what a question can see.'
    )
    expect(privateViewDesc('off')).not.toContain('answer from context')
    expect(privateViewDesc('on')).toContain('Screen questions answer from context only.')
  })

  it('does not promise that screen questions work when this computer has no reader', () => {
    expect(hideFromCaptureHint('off')).toBe(
      'Hides the Métis window from screen capture and sharing so people you share with never see it.'
    )
    expect(hideFromCaptureHint('off')).not.toContain('screen reader')
    expect(hideFromCaptureHint('on')).toContain('Screen questions still work.')
    expect(hideFromCaptureHint('unknown')).toContain('Screen questions still work.')
    expect(screenAskHint('off')).toBe(SCREEN_READER_ABSENT)
    expect(blankAskNotice({ ocrAvailable: false, screenAsk: true, visionAvailable: true })).toBe(SCREEN_READER_ABSENT)
    expect(blankAskNotice({ ocrAvailable: true, screenAsk: false, visionAvailable: true })).toBe(
      'Type a question. Looking at the screen is turned off.'
    )
    expect(blankAskNotice({ ocrAvailable: true, screenAsk: true, visionAvailable: false })).toBe('Type a question.')
    expect(screenAskHint('on')).toContain('Typed questions never capture your screen.')
    const settings = readFileSync(new URL('../features/settings/SettingsRoot.tsx', import.meta.url), 'utf8')
    expect(settings).toContain("Let Métis see your screen on request. {screenAskHint('off')}")
    const meeting = readFileSync(new URL('../features/settings/MeetingAudioSection.tsx', import.meta.url), 'utf8')
    expect(meeting).toContain('{devices == null || noAudio ? null : (')
  })

  it('says the screen reader is not on this computer when OCR is unavailable, and does not offer Dust instead', () => {
    expect(SCREEN_READER_ABSENT).toBe('The screen reader is not on this computer.')
    expect(askPlaceholder({ listening: false, hasAnswer: false, readiness: 'dust', screenReader: 'off' })).toBe(
      ASK_BAR_INVITATION
    )
    expect(askPlaceholder({ listening: false, hasAnswer: false, readiness: 'ready', screenReader: 'off' })).toBe(
      ASK_BAR_INVITATION
    )
    expect(askPlaceholder({ listening: false, hasAnswer: false, readiness: 'dust', screenReader: 'off' })).not.toMatch(
      /Dust|screen reader/i
    )
    expect(captureControlHint({ accelLabel: 'Ctrl+Shift+S', readiness: 'dust', screenReader: 'off' })).toBe(
      'Capture screen (Ctrl+Shift+S)'
    )
    expect(captureReaderHint('off')).toBe(SCREEN_READER_ABSENT)
    expect(captureReaderHint('on')).toBeUndefined()
    expect(captureWaitingStatus('connect', false, 'off')).toBe(SCREEN_READER_ABSENT)
    expect(screenReaderFromAvailability(false, 'mac')).toBe('off')
    expect(screenReaderFromAvailability(undefined, 'linux')).toBe('off')
    expect(screenReaderFromAvailability(true, 'linux')).toBe('on')
    expect(screenReaderFromAvailability(undefined, 'windows')).toBe('unknown')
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
    expect(askPlaceholder({ listening: false, hasAnswer: false, readiness: 'unknown' })).toBe(ASK_BAR_INVITATION)
  })
})

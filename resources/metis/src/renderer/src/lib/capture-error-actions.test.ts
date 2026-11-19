import { describe, expect, it } from 'vitest'
import { captureErrorActions } from './capture-error-actions'
import {
  THEM_LOST_MSG,
  captureStartFailureMessage,
  cloudTrackLostMessage,
  cloudTrackReconnectingMessage,
  themSilentMessage
} from './listen-notes'

const systemAudioFailures = (): string[] => {
  const starts = [true, false].flatMap((windows) =>
    [true, false].map((sysPermDenied) => captureStartFailureMessage({ source: 'system', sysPermDenied, windows }))
  )
  return [
    ...starts,
    THEM_LOST_MSG,
    themSilentMessage(true),
    themSilentMessage(false),
    cloudTrackLostMessage('them'),
    cloudTrackReconnectingMessage('them')
  ]
}

describe('capture error actions', () => {
  it('a system audio failure while the mic runs offers no microphone settings', () => {
    for (const message of systemAudioFailures()) {
      expect(captureErrorActions(message), message).not.toContain('microphone')
    }
  })

  it('a microphone start failure offers microphone settings', () => {
    for (const windows of [true, false]) {
      for (const micErrorName of [null, 'NotAllowedError']) {
        const message = captureStartFailureMessage({ source: 'mic', micErrorName, sysPermDenied: false, windows })
        expect(captureErrorActions(message), message).toContain('microphone')
      }
    }
  })

  it('a start that lost both sources still offers microphone settings', () => {
    const message = captureStartFailureMessage({ source: 'both', sysPermDenied: true, windows: false })
    expect(captureErrorActions(message)).toEqual(['screen', 'microphone'])
  })

  it('a screen recording denial offers screen settings, and a stale grant offers a relaunch', () => {
    expect(
      captureErrorActions('System audio needs Screen Recording permission. Grant it, then restart Listen.')
    ).toEqual(['screen'])
    expect(captureErrorActions('You granted screen recording just now. Quit and reopen Métis.')).toEqual(['relaunch'])
  })

  it('an unrelated error offers nothing', () => {
    expect(captureErrorActions('No internet connection.')).toEqual([])
  })
})

import { describe, expect, it } from 'vitest'
import { END_MEETING_LABEL } from '@shared/meeting-labels'
import { listenDeviceBlock, listenToolVisibleHint, START_LISTENING_LABEL } from './listen-tool-hint'

describe('listen tool hint', () => {
  it('keeps the button name until a microphone count is known', () => {
    expect(listenToolVisibleHint(false, null)).toBe(START_LISTENING_LABEL)
    expect(listenToolVisibleHint(false, 1)).toBe(START_LISTENING_LABEL)
  })

  it('says to connect a microphone when this computer has none', () => {
    expect(listenToolVisibleHint(false, 0)).toBe('No microphone was found. Connect one first.')
    expect(listenToolVisibleHint(false, 0)).not.toBe(START_LISTENING_LABEL)
  })

  it('uses the same reason the click shows when both sides are missing', () => {
    expect(listenToolVisibleHint(false, 0, 'both', { input: 0, output: 0 })).toBe(
      'No microphone or speaker was found.'
    )
    expect(listenToolVisibleHint(false, 0, 'system', { input: 0, output: 1 })).toBe(START_LISTENING_LABEL)
  })

  it('does not open a meeting when the chosen source has no device', () => {
    const none = { input: 0, output: 0 }
    expect(listenDeviceBlock('both', none)).toBe('No microphone or speaker was found.')
    expect(listenDeviceBlock('mic', none)).toBe('No microphone was found. Connect one first.')
    expect(listenDeviceBlock('system', { input: 1, output: 0 })).toBe('No speaker was found.')
    expect(listenDeviceBlock('both', { input: 1, output: 0 })).toBeNull()
    expect(listenDeviceBlock('both', null)).toBeNull()
  })

  it('names the end control while a meeting is listening', () => {
    expect(listenToolVisibleHint(true, 0)).toBe(END_MEETING_LABEL)
    expect(listenToolVisibleHint(true, null)).toBe(END_MEETING_LABEL)
  })
})

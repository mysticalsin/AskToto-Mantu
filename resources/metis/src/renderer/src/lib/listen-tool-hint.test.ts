import { describe, expect, it } from 'vitest'
import { END_MEETING_LABEL } from '@shared/meeting-labels'
import { listenToolVisibleHint, START_LISTENING_LABEL } from './listen-tool-hint'

describe('listen tool hint', () => {
  it('keeps the button name until a microphone count is known', () => {
    expect(listenToolVisibleHint(false, null)).toBe(START_LISTENING_LABEL)
    expect(listenToolVisibleHint(false, 1)).toBe(START_LISTENING_LABEL)
  })

  it('says to connect a microphone when this computer has none', () => {
    expect(listenToolVisibleHint(false, 0)).toBe('No microphone was found. Connect one first.')
    expect(listenToolVisibleHint(false, 0)).not.toBe(START_LISTENING_LABEL)
  })

  it('names the end control while a meeting is listening', () => {
    expect(listenToolVisibleHint(true, 0)).toBe(END_MEETING_LABEL)
    expect(listenToolVisibleHint(true, null)).toBe(END_MEETING_LABEL)
  })
})

import { describe, expect, it } from 'vitest'
import { sidecarReadyLine } from './RightEdgeSidecar'

describe('right-edge empty line', () => {
  it('keeps the full invitation when a meeting and a screen read can both happen', () => {
    expect(sidecarReadyLine({ busy: false, noAudio: false, readerOff: false })).toBe(
      'Ask Métis, capture your screen, or start a meeting.'
    )
  })

  it('does not invite a capture or a meeting when neither can happen', () => {
    expect(sidecarReadyLine({ busy: false, noAudio: true, readerOff: true })).toBe('Ask Métis a question.')
    expect(sidecarReadyLine({ busy: false, noAudio: true, readerOff: false })).toBe(
      'Ask Métis, or capture your screen.'
    )
    expect(sidecarReadyLine({ busy: false, noAudio: false, readerOff: true })).toBe(
      'Ask Métis, or start a meeting.'
    )
  })

  it('says the answer will appear while work is in progress', () => {
    expect(sidecarReadyLine({ busy: true, noAudio: true, readerOff: true })).toBe('The answer will appear here.')
  })
})

import { describe, expect, it, vi } from 'vitest'
import {
  LISTEN_START_MIN_HEIGHT,
  TRANSCRIPT_OPEN_MIN_HEIGHT,
  prepareListenStartWindow,
  prepareTranscriptOpenWindow
} from './listen-start-window'

describe('prepareListenStartWindow', () => {
  it('preloads Copilot and pre-grows an idle Bar window before starting listening', () => {
    const resize = vi.fn()
    const preloadCopilot = vi.fn()

    prepareListenStartWindow({
      listening: false,
      minimized: false,
      rightEdgePresentation: false,
      view: 'answer',
      innerHeight: 138,
      resize,
      preloadCopilot
    })

    expect(preloadCopilot).toHaveBeenCalledTimes(1)
    expect(resize).toHaveBeenCalledTimes(1)
    expect(resize).toHaveBeenCalledWith(LISTEN_START_MIN_HEIGHT)
  })

  it('preloads Copilot without shrinking or resizing when already tall enough or leaving Settings', () => {
    const resize = vi.fn()
    const preloadCopilot = vi.fn()

    prepareListenStartWindow({
      listening: false,
      minimized: false,
      rightEdgePresentation: false,
      view: 'settings',
      innerHeight: 200,
      resize,
      preloadCopilot
    })
    prepareListenStartWindow({
      listening: false,
      minimized: false,
      rightEdgePresentation: false,
      view: 'history',
      innerHeight: 569,
      resize,
      preloadCopilot
    })
    prepareListenStartWindow({
      listening: false,
      minimized: false,
      rightEdgePresentation: false,
      view: 'answer',
      innerHeight: 0,
      resize,
      preloadCopilot
    })

    expect(preloadCopilot).toHaveBeenCalledTimes(3)
    expect(resize).not.toHaveBeenCalled()
  })

  it('does nothing when stopping listening, minimized, or on right-edge presentation', () => {
    const resize = vi.fn()
    const preloadCopilot = vi.fn()

    prepareListenStartWindow({
      listening: true,
      minimized: false,
      rightEdgePresentation: false,
      view: 'copilot',
      innerHeight: 138,
      resize,
      preloadCopilot
    })
    prepareListenStartWindow({
      listening: false,
      minimized: true,
      rightEdgePresentation: false,
      view: 'answer',
      innerHeight: 51,
      resize,
      preloadCopilot
    })
    prepareListenStartWindow({
      listening: false,
      minimized: false,
      rightEdgePresentation: true,
      view: 'answer',
      innerHeight: 138,
      resize,
      preloadCopilot
    })

    expect(preloadCopilot).not.toHaveBeenCalled()
    expect(resize).not.toHaveBeenCalled()
  })
})

describe('prepareTranscriptOpenWindow', () => {
  it('preloads Copilot and pre-grows the window before opening the live transcript', () => {
    const resize = vi.fn()
    const preloadCopilot = vi.fn()

    prepareTranscriptOpenWindow({
      transcriptShown: false,
      minimized: false,
      rightEdgePresentation: false,
      innerHeight: 288,
      resize,
      preloadCopilot
    })

    expect(preloadCopilot).toHaveBeenCalledTimes(1)
    expect(resize).toHaveBeenCalledTimes(1)
    expect(resize).toHaveBeenCalledWith(TRANSCRIPT_OPEN_MIN_HEIGHT)
  })

  it('skips resizing when already tall enough or innerHeight is unknown', () => {
    const resize = vi.fn()
    const preloadCopilot = vi.fn()

    prepareTranscriptOpenWindow({
      transcriptShown: false,
      minimized: false,
      rightEdgePresentation: false,
      innerHeight: TRANSCRIPT_OPEN_MIN_HEIGHT,
      resize,
      preloadCopilot
    })
    prepareTranscriptOpenWindow({
      transcriptShown: false,
      minimized: false,
      rightEdgePresentation: false,
      innerHeight: 0,
      resize,
      preloadCopilot
    })

    expect(preloadCopilot).toHaveBeenCalledTimes(2)
    expect(resize).not.toHaveBeenCalled()
  })

  it('does nothing when hiding transcript, minimized, or on right-edge presentation', () => {
    const resize = vi.fn()
    const preloadCopilot = vi.fn()

    prepareTranscriptOpenWindow({
      transcriptShown: true,
      minimized: false,
      rightEdgePresentation: false,
      innerHeight: 288,
      resize,
      preloadCopilot
    })
    prepareTranscriptOpenWindow({
      transcriptShown: false,
      minimized: true,
      rightEdgePresentation: false,
      innerHeight: 51,
      resize,
      preloadCopilot
    })
    prepareTranscriptOpenWindow({
      transcriptShown: false,
      minimized: false,
      rightEdgePresentation: true,
      innerHeight: 288,
      resize,
      preloadCopilot
    })

    expect(preloadCopilot).not.toHaveBeenCalled()
    expect(resize).not.toHaveBeenCalled()
  })
})

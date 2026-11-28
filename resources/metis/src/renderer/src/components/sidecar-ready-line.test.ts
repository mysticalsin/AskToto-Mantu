import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RightEdgeSidecar, sidecarReadyLine } from './RightEdgeSidecar'

describe('right-edge empty line', () => {
  it('keeps the full invitation when a meeting and a screen read can both happen', () => {
    expect(sidecarReadyLine({ busy: false, noAudio: false, readerOff: false })).toBe(
      'Ask Métis, capture your screen, or start a meeting.'
    )
  })

  it('does not invite a meeting before the device list is read', () => {
    const line = sidecarReadyLine({ busy: false, noAudio: null, readerOff: true })
    expect(line).toBe('Checking whether a microphone or speaker is connected.')
    expect(line).not.toContain('start a meeting')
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

  it('hides meeting suggestions and the capture chip when neither can happen', () => {
    const html = renderToStaticMarkup(
      createElement(RightEdgeSidecar, {
        open: true,
        onOpen: () => undefined,
        onClose: () => undefined,
        value: '',
        onChange: () => undefined,
        onSubmit: () => undefined,
        onCapture: () => undefined,
        noAudio: true,
        readerOff: true
      })
    )
    expect(html).toContain('Ask Métis a question.')
    expect(html).not.toContain('Summarize the last few minutes')
    expect(html).not.toContain('Capture my screen')
    expect(html).not.toContain('start a meeting')
  })

  it('does not offer screen capture when the reader is off', () => {
    const html = renderToStaticMarkup(
      createElement(RightEdgeSidecar, {
        open: true,
        onOpen: () => undefined,
        onClose: () => undefined,
        onCapture: () => undefined,
        readerOff: true
      })
    )
    expect(html).toMatch(/aria-label="Capture screen"[^>]*disabled/)
    expect(html).toContain('The screen reader is not on this computer.')
  })

  it('says the answer will appear while work is in progress', () => {
    expect(sidecarReadyLine({ busy: true, noAudio: true, readerOff: true })).toBe('The answer will appear here.')
  })
})

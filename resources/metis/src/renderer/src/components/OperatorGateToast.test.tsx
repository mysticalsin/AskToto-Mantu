import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { OperatorGateToast } from './OperatorGateToast'

const html = (message: string | null): string =>
  renderToStaticMarkup(createElement(OperatorGateToast, { message, onDismiss: vi.fn() }))

describe('OperatorGateToast', () => {
  it('names a refusal "Not available"', () => {
    expect(html('Your seat does not include Listen.')).toContain('Not available')
  })

  it('does not call a Listen start that is waiting for on-device speech "Not available"', () => {
    const markup = html('Downloading on-device speech, 400 MB of 670 MB. Listen starts as soon as it is ready.')
    expect(markup).toContain('On-device speech')
    expect(markup).not.toContain('Not available')
    expect(markup).toContain('Downloading on-device speech, 400 MB of 670 MB.')
  })

  it('names a missing microphone or speaker as no audio, not a seat refusal', () => {
    const markup = html('No microphone or speaker was found.')
    expect(markup).toContain('No audio')
    expect(markup).toContain('No microphone or speaker was found.')
    expect(markup).not.toContain('Not available')
  })

  it('renders nothing without a message', () => {
    expect(html(null)).toBe('')
  })
})

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RecordingConsentReminder } from './RecordingConsentReminder'

const handlers = {
  onAcknowledge: () => undefined,
  onDecline: () => undefined,
  onCancel: () => undefined
}

describe('RecordingConsentReminder render', () => {
  it('require-indicator mode shows Acknowledge and does not say listening before that click', () => {
    const html = renderToStaticMarkup(
      createElement(RecordingConsentReminder, {
        listening: false,
        requested: true,
        requireIndicator: true,
        lastReminderAt: 0,
        ...handlers
      })
    )
    expect(html).toContain('Acknowledge')
    expect(html).not.toContain('Métis is listening')
    expect(html).toContain('data-metis-meeting-start')
  })

  it('a failed start renders the failed phase instead of the listening title', () => {
    const html = renderToStaticMarkup(
      createElement(RecordingConsentReminder, {
        listening: false,
        requested: false,
        startFailed: true,
        requireIndicator: true,
        lastReminderAt: Date.now(),
        ...handlers
      })
    )
    expect(html).toContain('Métis did not start listening')
    expect(html).toContain('Open settings')
    expect(html).toContain('Listening did not start')
    expect(html).not.toContain('data-metis-meeting-start')
    expect(html).not.toContain('You are about to record other participants')
    expect(html).not.toContain('Métis is listening')
  })
})

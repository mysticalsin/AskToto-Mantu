import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { RecordingConsentReminder } from './RecordingConsentReminder'

const props = {
  listening: false,
  lastReminderAt: 0,
  requireIndicator: false,
  onAcknowledge: vi.fn(),
  onDecline: vi.fn(),
  onCancel: vi.fn(),
  onOpenSettings: vi.fn(),
  onReminderSeen: vi.fn(),
  objectionStopped: true,
  onDismissObjectionStopped: vi.fn()
}

describe('the sheet after a spoken objection stopped the recording', () => {
  it('asks what to do with the recording, delete first', () => {
    const html = renderToStaticMarkup(
      createElement(RecordingConsentReminder, { ...props, objectionChoice: { onDelete: vi.fn(), onKeep: vi.fn() } })
    )
    expect(html.indexOf('Delete recording')).toBeGreaterThan(-1)
    expect(html.indexOf('Keep, it was not about the recording')).toBeGreaterThan(html.indexOf('Delete recording'))
    expect(html).not.toContain('aria-label="Dismiss"')
  })

  it('says so while the capture is still closing down', () => {
    const html = renderToStaticMarkup(createElement(RecordingConsentReminder, { ...props, listening: true }))
    expect(html).toContain('did not consent')
  })

  it('only offers to dismiss when nothing waits for a choice', () => {
    const html = renderToStaticMarkup(createElement(RecordingConsentReminder, props))
    expect(html).not.toContain('Delete recording')
    expect(html).toContain('aria-label="Dismiss"')
  })
})

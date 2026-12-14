import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { OverlayToasts } from './OverlayToasts'

const baseProps = {
  minimized: false,
  updateReady: { open: false, available: false },
  onDismissUpdate: vi.fn(),
  newMeetingToast: false,
  onDismissNewMeeting: vi.fn(),
  recoveredDraftCount: 0,
  onOpenRecoveredHistory: vi.fn(),
  onDismissRecoveredDrafts: vi.fn(),
  visibilityToast: null,
  onDismissVisibility: vi.fn(),
  openMeetingError: null,
  onDismissOpenMeetingError: vi.fn(),
  operatorGateNotice: null,
  onDismissOperatorGate: vi.fn(),
  listening: false,
  lastConsentReminderAt: 0,
  requireConsentIndicator: false,
  consentReminderOpen: false,
  onConsentReminderOpenChange: vi.fn(),
  onDeclineConsent: vi.fn(),
  onCancelConsent: vi.fn(),
  onDismissConsent: vi.fn(),
  onAckConsentReminder: vi.fn(),
  onOpenShortcuts: vi.fn(),
  consentObjectionStopped: false,
  onDismissConsentObjectionStopped: vi.fn(),
  onConsentObjectionStop: vi.fn()
}

describe('OverlayToasts minimized bar with consent denied', () => {
  it('renders identical compact markup when minimized regardless of consentObjectionStopped', () => {
    const grantedMinimized = renderToStaticMarkup(
      createElement(OverlayToasts, { ...baseProps, minimized: true, consentObjectionStopped: false })
    )
    const deniedMinimized = renderToStaticMarkup(
      createElement(OverlayToasts, { ...baseProps, minimized: true, consentObjectionStopped: true })
    )
    expect(deniedMinimized).toBe(grantedMinimized)
    expect(deniedMinimized).not.toContain('role="alert"')
  })

  it('still shows the consent-stopped alert when expanded (not minimized)', () => {
    const expandedDenied = renderToStaticMarkup(
      createElement(OverlayToasts, { ...baseProps, minimized: false, consentObjectionStopped: true })
    )
    expect(expandedDenied).toContain('role="alert"')
    expect(expandedDenied).toContain('aria-label="Dismiss"')
  })
})

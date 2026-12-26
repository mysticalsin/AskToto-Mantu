import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { bannerClaimsListening, deriveListenPhase } from '@shared/listen-phase'
import { consentListenProps } from './OverlayToasts'
import { RecordingConsentReminder } from './RecordingConsentReminder'

const handlers = {
  onAcknowledge: () => undefined,
  onDecline: () => undefined,
  onCancel: () => undefined
}

function markup(props: {
  listening: boolean
  requested?: boolean
  admitting?: boolean
  admitted?: boolean
  capturing?: boolean
  startFailed?: boolean
}): string {
  return renderToStaticMarkup(
    createElement(RecordingConsentReminder, {
      lastReminderAt: 0,
      requireIndicator: true,
      ...handlers,
      ...props
    })
  )
}

describe('MF-10 honest recording banner', () => {
  it('maps an unadmitted session onto banner props that do not claim a recording', () => {
    expect(consentListenProps({ phase: 'admitting', admitted: false, capturing: false }, false)).toEqual({
      listening: false,
      admitting: true,
      admitted: false,
      capturing: false
    })
    expect(consentListenProps({ phase: 'capturing', admitted: true, capturing: true }, true)).toEqual({
      listening: true,
      admitting: false,
      admitted: true,
      capturing: true
    })
  })

  it('derives admitting until main has admitted and a track is open', () => {
    const waiting = deriveListenPhase({
      consentPending: false,
      admitting: true,
      admitted: false,
      capturing: false,
      failed: false
    })
    const admittedOnly = deriveListenPhase({
      consentPending: false,
      admitting: false,
      admitted: true,
      capturing: false,
      failed: false
    })
    const live = deriveListenPhase({
      consentPending: false,
      admitting: false,
      admitted: true,
      capturing: true,
      failed: false
    })
    expect(waiting).toBe('admitting')
    expect(bannerClaimsListening(waiting)).toBe(false)
    expect(admittedOnly).toBe('admitting')
    expect(bannerClaimsListening(admittedOnly)).toBe(false)
    expect(live).toBe('listening')
    expect(bannerClaimsListening(live)).toBe(true)
  })

  it('does not paint Recording before admission and a track', () => {
    const html = markup({ listening: true, admitting: true, admitted: false, capturing: false })
    expect(html).not.toContain('Métis is listening')
    expect(html).not.toContain('Recording')
  })

  it('paints the listening banner only once a track is open', () => {
    const html = markup({ listening: true, admitting: false, admitted: true, capturing: true })
    expect(html).toContain('Métis is listening')
  })

  it('keeps the pre-capture consent dialog', () => {
    const html = markup({ listening: false, requested: true })
    expect(html).toContain('Acknowledge')
    expect(html).toContain('Decline')
    expect(html).toContain('Cancel')
    expect(html).not.toContain('Métis is listening')
  })

  it('keeps the consent dialog while a request is open before a track', () => {
    const waiting = markup({
      listening: true,
      requested: true,
      admitting: true,
      admitted: true,
      capturing: false
    })
    expect(waiting).toContain('Acknowledge')
    expect(waiting).toContain('Recording consent')
    expect(waiting).not.toContain('Métis is listening')
    expect(waiting).not.toContain('>Recording<')
    const recording = markup({
      listening: true,
      requested: true,
      admitted: true,
      capturing: true
    })
    expect(recording).not.toContain('Acknowledge')
    expect(recording).toContain('Métis is listening')
  })

  it('hides the consent dialog once the parent clears requested', () => {
    const html = markup({ listening: true, requested: false, admitted: true, capturing: true })
    expect(html).not.toContain('Acknowledge')
    expect(html).toContain('Métis is listening')
  })
})

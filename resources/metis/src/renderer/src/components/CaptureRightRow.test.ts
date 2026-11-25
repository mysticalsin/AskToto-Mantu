import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { CaptureRightRow as Row } from '@shared/capture-rights'
import { CaptureRightRowView, CaptureRightsList } from './CaptureRightRow'
import { screenRowStatus } from './OnboardingScreenSetup'
import { ScreenSetupActions } from './OnboardingScreenSetup'
import type { PlatformPermissions } from '@shared/screen-permission'

const buttons = (html: string): string[] => [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1])
const noop = (): void => {}
const row = (over: Partial<Row>): Row => ({
  kind: 'screen',
  label: 'Screen',
  status: 'needs-ok',
  statusText: 'Needs your OK',
  fix: 'open-settings',
  buttonLabel: 'Open System Settings',
  hint: 'Turn on Métis, then come back.',
  ...over
})

describe('CaptureRightRowView', () => {
  it('shows the plain status, the one hint and exactly one button', () => {
    const html = renderToStaticMarkup(createElement(CaptureRightRowView, { row: row({}), busy: false, onFix: noop }))
    expect(html).toContain('Needs your OK')
    expect(html).toContain('Turn on Métis, then come back.')
    expect(buttons(html)).toEqual(['Open System Settings'])
  })

  it('Ready and Blocked rows have no button', () => {
    const ready = renderToStaticMarkup(
      createElement(CaptureRightRowView, {
        row: row({ status: 'ready', statusText: 'Ready', fix: 'none', buttonLabel: null, hint: null }),
        busy: false,
        onFix: noop
      })
    )
    expect(buttons(ready)).toEqual([])
    const blocked = renderToStaticMarkup(
      createElement(CaptureRightRowView, {
        row: row({ status: 'blocked', statusText: 'Blocked by your organisation', fix: 'none', buttonLabel: null }),
        busy: false,
        onFix: noop
      })
    )
    expect(blocked).toContain('Blocked by your organisation')
    expect(buttons(blocked)).toEqual([])
  })

  it('a list renders one row per right', () => {
    const html = renderToStaticMarkup(
      createElement(CaptureRightsList, {
        rows: [row({ kind: 'microphone', label: 'Microphone' }), row({ kind: 'meetingAudio', label: 'Meeting audio' })],
        busyKind: null,
        onFix: noop
      })
    )
    expect(html.match(/data-capture-right=/g)).toHaveLength(2)
    expect(buttons(html)).toHaveLength(2)
  })
})

describe('onboarding screen row is never a dead end', () => {
  const perms: PlatformPermissions = {
    microphone: 'granted',
    screenRecording: 'granted',
    screenDiagnosis: { state: 'granted', reasons: [], action: 'none', duplicates: [], grantedFor: null, repairFailed: false }
  }

  it('"not available for this test" now comes with the one fix button, not only Try again', () => {
    const html = renderToStaticMarkup(
      createElement(ScreenSetupActions, {
        perms,
        check: 'blocked-permission',
        onRequest: noop,
        onRecheck: noop,
        windows: false
      })
    )
    expect(buttons(html)).toContain('Open System Settings')
    expect(html).toContain('Turn on Métis, then come back.')
  })

  it('Windows is Ready only after the silent meeting audio test passed', () => {
    expect(screenRowStatus({ screenRecording: 'granted' }, 'idle', true).state).toBe('checking')
    expect(screenRowStatus({ screenRecording: 'granted' }, 'passed', true).state).toBe('ready')
    expect(screenRowStatus({ screenRecording: 'granted' }, 'failed', true).state).toBe('action')
    expect(screenRowStatus({ screenRecording: 'denied' }, 'idle', true).state).toBe('blocked')
  })
})

describe('R6: a granted Microphone or Accessibility row in Settings still has an action', () => {
  const ready = (kind: 'microphone' | 'accessibility'): Row =>
    row({ kind, label: kind, status: 'ready', statusText: 'Ready', fix: 'none', buttonLabel: null, hint: null })
  const granted = { micTest: null, onTestMic: noop, onOpenSettings: noop } as const

  it('microphone gets a small Test and an Open settings link', () => {
    const html = renderToStaticMarkup(createElement(CaptureRightRowView, { row: ready('microphone'), busy: false, onFix: noop, granted }))
    expect(buttons(html)).toEqual(['Test', 'Open settings'])
  })
  it('accessibility gets only Open settings', () => {
    const html = renderToStaticMarkup(createElement(CaptureRightRowView, { row: ready('accessibility'), busy: false, onFix: noop, granted }))
    expect(buttons(html)).toEqual(['Open settings'])
  })
  it('shows the test result and never appears in onboarding or on a not-ready row', () => {
    const done = renderToStaticMarkup(createElement(CaptureRightRowView, { row: ready('microphone'), busy: false, onFix: noop, granted: { ...granted, micTest: 'heard' } }))
    expect(done).toContain('picking you up')
    const onboarding = renderToStaticMarkup(createElement(CaptureRightRowView, { row: ready('microphone'), busy: false, onFix: noop, granted, variant: 'onboarding' }))
    expect(buttons(onboarding)).toEqual([])
    const needs = renderToStaticMarkup(createElement(CaptureRightRowView, { row: row({ kind: 'microphone' }), busy: false, onFix: noop, granted }))
    expect(buttons(needs)).toEqual(['Open System Settings'])
  })
})

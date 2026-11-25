import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { CaptureRightRow as Row } from '@shared/capture-rights'
import { CaptureRightRowView, CaptureRightsList } from './CaptureRightRow'
import { setupReportForRow } from './OnboardingCaptureRight'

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
  it('after two failed tries the row says what to check, shows the app path and offers Copy path', () => {
    const html = renderToStaticMarkup(
      createElement(CaptureRightRowView, {
        row: row({}),
        busy: false,
        onFix: noop,
        help: { appName: 'Metis QA', appPath: '/Applications/Metis QA.app' }
      })
    )
    expect(html).toContain('Is &quot;Metis QA&quot; switched on in the list?')
    expect(html).toContain('/Applications/Metis QA.app')
    expect(buttons(html)).toEqual(['Open System Settings', 'Copy path'])
    expect(html).not.toContain('Try again')
  })

  it('no help lines on a Ready row or before the second try', () => {
    const none = renderToStaticMarkup(createElement(CaptureRightRowView, { row: row({}), busy: false, onFix: noop, help: null }))
    expect(none).not.toContain('switched on in the list')
    const ready = renderToStaticMarkup(
      createElement(CaptureRightRowView, {
        row: row({ status: 'ready', statusText: 'Ready', fix: 'none', buttonLabel: null, hint: null }),
        busy: false,
        onFix: noop,
        help: { appName: 'Metis QA', appPath: null }
      })
    )
    expect(ready).not.toContain('switched on in the list')
  })

  it('hideLabel leaves the name to the surrounding onboarding card', () => {
    const html = renderToStaticMarkup(createElement(CaptureRightRowView, { row: row({}), busy: false, onFix: noop, hideLabel: true }))
    expect(html).not.toContain('>Screen<')
  })
})

describe('onboarding row report', () => {
  const r = (over: Partial<Row>): Row => row(over)
  it('maps the combined capture row onto the setup list states', () => {
    expect(setupReportForRow(null).state).toBe('checking')
    expect(setupReportForRow(r({ status: 'ready', fix: 'none' })).state).toBe('ready')
    expect(setupReportForRow(r({ status: 'blocked', fix: 'none' })).state).toBe('blocked')
    expect(setupReportForRow(r({ fix: 'reopen' })).state).toBe('restart')
    expect(setupReportForRow(r({ fix: 'none' })).state).toBe('checking')
    expect(setupReportForRow(r({ fix: 'ask' })).state).toBe('action')
    expect(setupReportForRow(r({ fix: 'open-settings' })).state).toBe('action')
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

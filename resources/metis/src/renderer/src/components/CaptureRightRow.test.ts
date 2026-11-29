import { createElement, isValidElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { CaptureRightRow as Row } from '@shared/capture-rights'
import { CaptureRightRowView, CaptureRightsList, showCaptureRightMacHelp, type GrantedRowActions } from './CaptureRightRow'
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

describe('showCaptureRightMacHelp', () => {
  it('shows the Mac list hint only after two misses on a Mac screen or meeting-audio row', () => {
    expect(
      showCaptureRightMacHelp({ platform: 'mac', status: 'needs-ok', kind: 'screen', tries: 2 })
    ).toBe(true)
    expect(
      showCaptureRightMacHelp({ platform: 'mac', status: 'needs-ok', kind: 'meetingAudio', tries: 1 })
    ).toBe(false)
    expect(
      showCaptureRightMacHelp({ platform: 'linux', status: 'needs-ok', kind: 'screen', tries: 2 })
    ).toBe(false)
    expect(
      showCaptureRightMacHelp({ platform: 'windows', status: 'needs-ok', kind: 'meetingAudio', tries: 3 })
    ).toBe(false)
  })
})

describe('CaptureRightRowView', () => {
  it('shows the plain status, the one hint and exactly one button', () => {
    const html = renderToStaticMarkup(createElement(CaptureRightRowView, { row: row({}), busy: false, onFix: noop }))
    expect(html).toContain('Needs your OK')
    expect(html).toContain('Turn on Métis, then come back.')
    expect(buttons(html)).toEqual(['Open System Settings'])
  })

  it('a blocked row has no button; Settings keeps a re-test once screen or meeting audio is Ready', () => {
    const readyScreen = renderToStaticMarkup(
      createElement(CaptureRightRowView, {
        row: row({ status: 'ready', statusText: 'Ready', fix: 'none', buttonLabel: null, hint: null }),
        busy: false,
        onFix: noop
      })
    )
    expect(buttons(readyScreen)).toEqual(['Test screen'])
    const readyAudio = renderToStaticMarkup(
      createElement(CaptureRightRowView, {
        row: row({
          kind: 'meetingAudio',
          label: 'Meeting audio',
          status: 'ready',
          statusText: 'Ready',
          fix: 'none',
          buttonLabel: null,
          hint: null
        }),
        busy: false,
        onFix: noop
      })
    )
    expect(buttons(readyAudio)).toEqual(['Test meeting audio'])
    const liveAudio = renderToStaticMarkup(
      createElement(CaptureRightRowView, {
        row: row({
          kind: 'meetingAudio',
          label: 'Meeting audio',
          status: 'ready',
          statusText: 'Ready',
          fix: 'none',
          buttonLabel: null,
          hint: null
        }),
        busy: false,
        onFix: noop,
        meetingLive: true
      })
    )
    expect(liveAudio).toContain('Stop the meeting to test')
    expect(liveAudio).toContain('data-capture-hint')
    expect(liveAudio).toContain('data-capture-action')
    expect(liveAudio).toContain('disabled=""')
    const liveNeeds = renderToStaticMarkup(
      createElement(CaptureRightRowView, {
        row: row({
          kind: 'meetingAudio',
          label: 'Meeting audio',
          fix: 'test',
          buttonLabel: 'Test meeting audio',
          hint: null
        }),
        busy: false,
        onFix: noop,
        meetingLive: true
      })
    )
    expect(liveNeeds).toContain('Stop the meeting to test')
    expect(liveNeeds).toContain('disabled=""')
    expect(liveNeeds).toContain('Test meeting audio')
    const liveScreen = renderToStaticMarkup(
      createElement(CaptureRightRowView, {
        row: row({ status: 'ready', statusText: 'Ready', fix: 'none', buttonLabel: null, hint: null }),
        busy: false,
        onFix: noop,
        meetingLive: true
      })
    )
    expect(buttons(liveScreen)).toEqual(['Test screen'])
    expect(liveScreen).not.toContain('Stop the meeting to test')
    expect(liveScreen).not.toContain('disabled=""')
    const onboarding = renderToStaticMarkup(
      createElement(CaptureRightRowView, {
        row: row({ status: 'ready', statusText: 'Ready', fix: 'none', buttonLabel: null, hint: null }),
        busy: false,
        onFix: noop,
        variant: 'onboarding'
      })
    )
    expect(buttons(onboarding)).toEqual([])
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

  it('a running self-test keeps a disabled Testing… button where the action was', () => {
    const running = row({
      kind: 'meetingAudio',
      label: 'Meeting audio',
      fix: 'none',
      buttonLabel: null,
      hint: 'Testing, this takes a few seconds.'
    }) as Row & { testState?: string }
    running.testState = 'testing'
    const html = renderToStaticMarkup(createElement(CaptureRightRowView, { row: running, busy: false, onFix: noop }))
    expect(html).toContain('data-test-state="testing"')
    expect(buttons(html)).toEqual(['Testing…'])
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Testing…<\/button>/)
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
  it('hides Open settings when this computer has no pane', () => {
    const html = renderToStaticMarkup(
      createElement(CaptureRightRowView, { row: ready('microphone'), busy: false, onFix: noop, granted, openSettings: false })
    )
    expect(buttons(html)).toEqual(['Test'])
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

/** Index path of the first element that carries `attr`, so a slot cannot jump between states. */
function slotPath(node: ReactNode, attr: string, path: number[] = []): string | null {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      const found = slotPath(node[i], attr, [...path, i])
      if (found) return found
    }
    return null
  }
  if (!isValidElement(node)) return null
  const props = node.props as { children?: ReactNode; className?: string } & Record<string, unknown>
  if (attr in props) return path.join('.')
  return slotPath(props.children, attr, path)
}

function slotClass(node: ReactNode, attr: string): string {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = slotClass(child, attr)
      if (found) return found
    }
    return ''
  }
  if (!isValidElement(node)) return ''
  const props = node.props as { children?: ReactNode; className?: string } & Record<string, unknown>
  if (attr in props) return String(props.className ?? '')
  return slotClass(props.children, attr)
}

describe('FM6-11: the hint slot and the action slot never collapse', () => {
  const granted: GrantedRowActions = { micTest: null, onTestMic: noop, onOpenSettings: noop }
  const view = (over: Partial<Row> & { testState?: string }, extra?: { granted?: GrantedRowActions }): ReactNode => {
    const { testState: phase, ...rest } = over
    const next = row(rest) as Row & { testState?: string }
    if (phase) next.testState = phase
    return CaptureRightRowView({
      row: next,
      busy: false,
      onFix: noop,
      variant: 'settings',
      granted: extra?.granted
    })
  }
  const cases: Array<{ name: string; tree: ReactNode }> = [
    {
      name: 'ask',
      tree: view({
        kind: 'microphone',
        label: 'Microphone',
        fix: 'ask',
        buttonLabel: 'Allow',
        hint: 'Lets Métis hear your side of the call.'
      })
    },
    {
      name: 'open-settings',
      tree: view({
        fix: 'open-settings',
        buttonLabel: 'Open System Settings',
        hint: 'Turn on Métis, then come back.'
      })
    },
    {
      name: 'test',
      tree: view({
        kind: 'meetingAudio',
        label: 'Meeting audio',
        fix: 'test',
        buttonLabel: 'Test meeting audio',
        hint: null
      })
    },
    {
      name: 'running',
      tree: view({
        kind: 'meetingAudio',
        label: 'Meeting audio',
        fix: 'none',
        buttonLabel: null,
        hint: 'Testing, this takes a few seconds.',
        testState: 'testing'
      })
    },
    {
      name: 'blocked',
      tree: view({
        status: 'blocked',
        statusText: 'Blocked by your organisation',
        fix: 'none',
        buttonLabel: null,
        hint: 'Managed by your organisation.',
        testState: 'blocked'
      })
    },
    {
      name: 'ready-screen',
      tree: view({
        status: 'ready',
        statusText: 'Ready',
        fix: 'none',
        buttonLabel: null,
        hint: null,
        testState: 'passed'
      })
    },
    {
      name: 'ready-mic',
      tree: view(
        {
          kind: 'microphone',
          label: 'Microphone',
          status: 'ready',
          statusText: 'Ready',
          fix: 'none',
          buttonLabel: null,
          hint: null
        },
        { granted: { ...granted, micTest: 'running' } }
      )
    }
  ]

  it('keeps the hint slot and the action slot at the same structural position in every state', () => {
    const placed = cases.map((item) => ({
      name: item.name,
      hint: slotPath(item.tree, 'data-capture-hint'),
      action: slotPath(item.tree, 'data-capture-action'),
      hintClass: slotClass(item.tree, 'data-capture-hint'),
      actionClass: slotClass(item.tree, 'data-capture-action')
    }))
    expect(placed[0]?.hint).toBeTruthy()
    expect(placed[0]?.action).toBeTruthy()
    for (const item of placed) {
      expect(item.hint, item.name).toBe(placed[0]?.hint)
      expect(item.action, item.name).toBe(placed[0]?.action)
      expect(item.hintClass, item.name).toMatch(/min-h-/)
      expect(item.actionClass, item.name).toMatch(/min-h-/)
    }
  })
})

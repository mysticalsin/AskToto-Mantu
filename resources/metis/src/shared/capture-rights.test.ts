import { describe, expect, it } from 'vitest'
import type { ScreenDiagnosisState } from './screen-permission'
import {
  captureRightPaneUrl,
  deriveCaptureRights,
  macAtLeast,
  type CaptureRightRow,
  type RightsInput
} from './capture-rights'

const diag = (state: ScreenDiagnosisState, action: 'none' | 'repair' | 'relaunch' | 'open-settings' = 'none') => ({
  state,
  reasons: [],
  action,
  duplicates: [],
  grantedFor: null,
  repairFailed: false
})

const mac = (over: Partial<RightsInput['perms']> = {}, tests: RightsInput['tests'] = {}): RightsInput => ({
  platform: 'darwin',
  perms: {
    microphone: 'granted',
    screenRecording: 'granted',
    accessibility: 'granted',
    screenDiagnosis: diag('granted'),
    ...over
  },
  tests
})
const win = (over: Partial<RightsInput['perms']> = {}, tests: RightsInput['tests'] = {}): RightsInput => ({
  platform: 'win32',
  perms: { microphone: 'granted', screenRecording: 'unknown', ...over },
  tests
})
const by = (rows: CaptureRightRow[], kind: CaptureRightRow['kind']): CaptureRightRow => {
  const row = rows.find((r) => r.kind === kind)
  if (!row) throw new Error(`no ${kind} row`)
  return row
}

describe('macAtLeast', () => {
  it('compares macOS versions numerically', () => {
    expect(macAtLeast('14.4.1', 14, 4)).toBe(true)
    expect(macAtLeast('14.3', 14, 4)).toBe(false)
    expect(macAtLeast('15.0', 14, 4)).toBe(true)
    expect(macAtLeast('13.6.2', 14, 4)).toBe(false)
    expect(macAtLeast('', 14, 4)).toBe(false)
  })
})

describe('captureRightPaneUrl', () => {
  const sec = 'x-apple.systempreferences:com.apple.preference.security?'
  it('macOS opens the exact Privacy pane per right', () => {
    expect(captureRightPaneUrl('darwin', '13.6', 'microphone')).toBe(`${sec}Privacy_Microphone`)
    expect(captureRightPaneUrl('darwin', '13.6', 'screen')).toBe(`${sec}Privacy_ScreenCapture`)
    expect(captureRightPaneUrl('darwin', '13.6', 'accessibility')).toBe(`${sec}Privacy_Accessibility`)
  })
  it('meeting audio shares the Screen Recording pane, and uses the audio-capture pane on 14.4+ once screen is on', () => {
    expect(captureRightPaneUrl('darwin', '13.6', 'meetingAudio')).toBe(`${sec}Privacy_ScreenCapture`)
    expect(captureRightPaneUrl('darwin', '14.4', 'meetingAudio')).toBe(`${sec}Privacy_ScreenCapture`)
    expect(captureRightPaneUrl('darwin', '14.4', 'meetingAudio', { screenGranted: true })).toBe(
      `${sec}Privacy_AudioCapture`
    )
    expect(captureRightPaneUrl('darwin', '14.3', 'meetingAudio', { screenGranted: true })).toBe(
      `${sec}Privacy_ScreenCapture`
    )
  })
  it('Windows opens the microphone and graphics-capture pages, and nothing for meeting audio', () => {
    expect(captureRightPaneUrl('win32', '10.0.22631', 'microphone')).toBe('ms-settings:privacy-microphone')
    expect(captureRightPaneUrl('win32', '10.0.22631', 'screen')).toBe('ms-settings:privacy-graphicscaptureprogrammatic')
    expect(captureRightPaneUrl('win32', '10.0.22631', 'meetingAudio')).toBeNull()
    expect(captureRightPaneUrl('win32', '10.0.22631', 'accessibility')).toBeNull()
    expect(captureRightPaneUrl('linux', '6.1', 'microphone')).toBeNull()
  })
})

describe('deriveCaptureRights on macOS', () => {
  it('has one row per right, in a fixed order', () => {
    expect(deriveCaptureRights(mac()).map((r) => r.kind)).toEqual([
      'microphone',
      'meetingAudio',
      'screen',
      'accessibility'
    ])
  })

  it('never asked: one Continue button per right that can be asked, and plain status words', () => {
    const rows = deriveCaptureRights(
      mac({
        microphone: 'unknown',
        screenRecording: 'unknown',
        accessibility: 'denied',
        screenDiagnosis: diag('not-asked')
      })
    )
    expect(by(rows, 'microphone')).toMatchObject({ status: 'needs-ok', statusText: 'Needs your OK', fix: 'ask' })
    expect(by(rows, 'screen')).toMatchObject({ status: 'needs-ok', fix: 'ask', buttonLabel: 'Continue' })
    expect(by(rows, 'meetingAudio')).toMatchObject({ status: 'needs-ok', fix: 'ask' })
    expect(by(rows, 'accessibility')).toMatchObject({ status: 'needs-ok', fix: 'open-settings' })
  })

  it('denied: the one button opens System Settings, with the one-line hint', () => {
    const rows = deriveCaptureRights(
      mac({ microphone: 'denied', screenRecording: 'denied', screenDiagnosis: diag('denied') })
    )
    for (const kind of ['microphone', 'screen', 'meetingAudio'] as const) {
      expect(by(rows, kind)).toMatchObject({
        status: 'needs-ok',
        fix: 'open-settings',
        buttonLabel: 'Open System Settings',
        hint: 'Turn on Métis, then come back.'
      })
    }
  })

  it('a restricted microphone or screen is Blocked by your organisation, with no button', () => {
    const rows = deriveCaptureRights(
      mac({
        microphoneRestricted: true,
        microphone: 'denied',
        screenRecording: 'denied',
        screenDiagnosis: diag('restricted')
      })
    )
    for (const kind of ['microphone', 'screen', 'meetingAudio'] as const) {
      expect(by(rows, kind)).toMatchObject({
        status: 'blocked',
        statusText: 'Blocked by your organisation',
        fix: 'none',
        buttonLabel: null
      })
    }
  })

  it('a Screen Recording grant that waits for a relaunch offers Reopen Métis', () => {
    const rows = deriveCaptureRights(mac({ screenDiagnosis: diag('needs-relaunch') }))
    expect(by(rows, 'screen')).toMatchObject({ status: 'needs-ok', fix: 'reopen', buttonLabel: 'Reopen Métis' })
    expect(by(rows, 'meetingAudio')).toMatchObject({ fix: 'reopen' })
  })

  it('a grant held by another build offers Repair, never Open System Settings alone', () => {
    const rows = deriveCaptureRights(mac({ screenDiagnosis: diag('not-effective', 'repair') }))
    expect(by(rows, 'screen')).toMatchObject({ status: 'needs-ok', fix: 'repair', buttonLabel: 'Repair' })
  })

  it('granted is Ready only after the self-test passed; until then the one button is the test', () => {
    const untested = deriveCaptureRights(mac())
    expect(by(untested, 'screen')).toMatchObject({ status: 'needs-ok', fix: 'test', buttonLabel: 'Test screen' })
    expect(by(untested, 'meetingAudio')).toMatchObject({
      status: 'needs-ok',
      fix: 'test',
      buttonLabel: 'Test meeting audio'
    })
    const tested = deriveCaptureRights(mac({}, { screen: 'passed', meetingAudio: 'passed' }))
    expect(by(tested, 'screen')).toMatchObject({ status: 'ready', statusText: 'Ready', fix: 'none' })
    expect(by(tested, 'meetingAudio')).toMatchObject({ status: 'ready', fix: 'none' })
    expect(by(tested, 'microphone')).toMatchObject({ status: 'ready' })
    expect(by(tested, 'accessibility')).toMatchObject({ status: 'ready' })
  })

  it('a passed test cannot turn a non-granted right green', () => {
    const rows = deriveCaptureRights(
      mac({ screenRecording: 'denied', screenDiagnosis: diag('denied') }, { screen: 'passed', meetingAudio: 'passed' })
    )
    expect(by(rows, 'screen').status).toBe('needs-ok')
    expect(by(rows, 'meetingAudio').status).toBe('needs-ok')
  })

  it('granted but the meeting audio test heard nothing: not a dead end, the button goes to Settings', () => {
    const rows = deriveCaptureRights(mac({}, { screen: 'passed', meetingAudio: 'failed' }))
    expect(by(rows, 'meetingAudio')).toMatchObject({
      status: 'needs-ok',
      fix: 'open-settings',
      buttonLabel: 'Open System Settings'
    })
    expect(by(rows, 'meetingAudio').hint).toContain('Turn on Métis')
  })

  it('a test that could not run (blocked) is offered again, never shown as a hearing failure', () => {
    const rows = deriveCaptureRights(mac({}, { meetingAudio: 'blocked' }))
    expect(by(rows, 'meetingAudio')).toMatchObject({ status: 'needs-ok', fix: 'test' })
  })

  it('a blocked test has its own sentence and button for each reason, never the untested row', () => {
    const untested = by(deriveCaptureRights(mac({}, { screen: 'idle' })), 'screen')
    const row = (kind: 'meetingAudio' | 'screen', reason?: 'permission' | 'not-armed' | 'unavailable') =>
      by(deriveCaptureRights({ ...mac({}, { [kind]: 'blocked' }), blocked: { [kind]: reason } }), kind)
    expect(row('screen', 'permission')).toMatchObject({ fix: 'open-settings', buttonLabel: 'Open System Settings' })
    expect(row('meetingAudio', 'not-armed').hint).toContain('Stop Listening')
    expect(row('meetingAudio', 'not-armed')).toMatchObject({ fix: 'test' })
    expect(row('screen', 'unavailable').hint).toContain('could not start capturing your screen')
    const hints = new Set(
      (['permission', 'not-armed', 'unavailable'] as const).map((r) => row('meetingAudio', r).hint)
    )
    expect(hints.size).toBe(3)
    for (const h of hints) expect(h).not.toBe(untested.hint)
    expect(row('screen').hint).toBe('The test could not run. Try again.')
  })

  it('on Windows a refused meeting-audio capture has no pane to open: its own hint, test again', () => {
    const rows = deriveCaptureRights({ ...win({}, { meetingAudio: 'blocked' }), blocked: { meetingAudio: 'permission' } })
    expect(by(rows, 'meetingAudio')).toMatchObject({ fix: 'test' })
    expect(by(rows, 'meetingAudio').hint).toContain('sound settings')
  })

  it('a running test has no button', () => {
    const rows = deriveCaptureRights(mac({}, { meetingAudio: 'running' }))
    expect(by(rows, 'meetingAudio')).toMatchObject({ fix: 'none', buttonLabel: null })
  })

  it('a black or blank frame means the screen is not really on', () => {
    const rows = deriveCaptureRights(mac({}, { screen: 'failed' }))
    expect(by(rows, 'screen')).toMatchObject({ status: 'needs-ok', fix: 'open-settings' })
  })
})

describe('deriveCaptureRights on Windows', () => {
  it('has no Accessibility row', () => {
    expect(deriveCaptureRights(win()).map((r) => r.kind)).toEqual(['microphone', 'meetingAudio', 'screen'])
  })

  it('microphone: denied opens the privacy page, never asked asks, restricted is blocked', () => {
    expect(by(deriveCaptureRights(win({ microphone: 'denied' })), 'microphone')).toMatchObject({
      status: 'needs-ok',
      fix: 'open-settings',
      buttonLabel: 'Open Settings'
    })
    expect(by(deriveCaptureRights(win({ microphone: 'unknown' })), 'microphone')).toMatchObject({ fix: 'ask' })
    expect(
      by(deriveCaptureRights(win({ microphone: 'denied', microphoneRestricted: true })), 'microphone')
    ).toMatchObject({ status: 'blocked', fix: 'none' })
  })

  it('meeting audio needs no OS permission: the silent self-test decides', () => {
    expect(by(deriveCaptureRights(win()), 'meetingAudio')).toMatchObject({
      status: 'needs-ok',
      fix: 'test',
      buttonLabel: 'Test meeting audio'
    })
    expect(by(deriveCaptureRights(win({}, { meetingAudio: 'passed' })), 'meetingAudio')).toMatchObject({
      status: 'ready'
    })
    const failed = by(deriveCaptureRights(win({}, { meetingAudio: 'failed' })), 'meetingAudio')
    expect(failed).toMatchObject({ status: 'needs-ok', fix: 'test' })
    expect(failed.hint).toBeTruthy()
  })

  it('screen: refused by Windows opens the page; otherwise Ready only after the frame test passes', () => {
    expect(by(deriveCaptureRights(win({ screenRecording: 'denied' })), 'screen')).toMatchObject({
      status: 'needs-ok',
      fix: 'open-settings'
    })
    expect(by(deriveCaptureRights(win({ screenRecording: 'granted' })), 'screen')).toMatchObject({
      status: 'needs-ok',
      fix: 'test'
    })
    expect(by(deriveCaptureRights(win({ screenRecording: 'granted' }, { screen: 'passed' })), 'screen')).toMatchObject({
      status: 'ready'
    })
  })
})

describe('copy rules', () => {
  it('has no em dashes anywhere', () => {
    const everything = [mac(), win(), mac({ microphone: 'denied', screenDiagnosis: diag('restricted') })]
      .flatMap((input) => deriveCaptureRights(input))
      .map((r) => JSON.stringify(r))
      .join('\n')
    expect(everything).not.toMatch(/—/)
  })
})

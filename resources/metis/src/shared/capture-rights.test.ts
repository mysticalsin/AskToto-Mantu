import { describe, expect, it } from 'vitest'
import type { ScreenDiagnosisState } from './screen-permission'
import {
  appBundleName,
  appBundlePathFromExec,
  captureRightPaneUrl,
  captureRightPaneUrls,
  combineCaptureRows,
  deriveCaptureRights,
  macAtLeast,
  withMicrophoneDevices,
  withScreenReader,
  withSpeakerDevices,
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

  it('never asked: one Allow button per right that can be asked, and plain status words', () => {
    const rows = deriveCaptureRights(
      mac({
        microphone: 'unknown',
        screenRecording: 'unknown',
        accessibility: 'denied',
        screenDiagnosis: diag('not-asked')
      })
    )
    expect(by(rows, 'microphone')).toMatchObject({ status: 'needs-ok', statusText: 'Needs your OK', fix: 'ask' })
    expect(by(rows, 'screen')).toMatchObject({ status: 'needs-ok', fix: 'ask', buttonLabel: 'Allow' })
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

  it('a Screen Recording grant that waits for a relaunch offers Reopen now', () => {
    const rows = deriveCaptureRights(mac({ screenDiagnosis: diag('needs-relaunch') }))
    expect(by(rows, 'screen')).toMatchObject({ status: 'needs-ok', fix: 'reopen', buttonLabel: 'Reopen now' })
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
    expect(row('screen', 'unavailable')).toMatchObject({
      statusText: 'Could not test',
      hint: expect.stringContaining('could not start capturing your screen')
    })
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

  it('a running test has no model button, and the row publishes the self-test phase', () => {
    const rows = deriveCaptureRights(mac({}, { meetingAudio: 'running' }))
    expect(by(rows, 'meetingAudio')).toMatchObject({ fix: 'none', buttonLabel: null })
    const phase = (
      kind: 'meetingAudio' | 'screen',
      tests: RightsInput['tests'],
      reason?: 'permission'
    ): string | undefined => {
      const input = { ...mac({}, tests), blocked: reason ? { [kind]: reason } : {} }
      return (by(deriveCaptureRights(input), kind) as { testState?: string }).testState
    }
    expect(phase('meetingAudio', { meetingAudio: 'running' })).toBe('testing')
    expect(phase('screen', { screen: 'passed' })).toBe('passed')
    expect(phase('screen', { screen: 'failed' })).toBe('failed')
    expect(phase('meetingAudio', { meetingAudio: 'blocked' }, 'permission')).toBe('blocked')
    expect(phase('screen', {})).toBe('idle')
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

describe('F9: one clear wording per state for meeting audio and screen', () => {
  const screenOf = (input: RightsInput) => by(deriveCaptureRights(input), 'screen')
  it('not asked: Allow, with the why', () => {
    const r = screenOf(mac({ screenDiagnosis: diag('not-asked'), screenRecording: 'denied' }))
    expect(r.buttonLabel).toBe('Allow')
    expect(r.fix).toBe('ask')
    expect(r.hint).toContain('other side of calls')
  })
  it('denied after the prompt: Open System Settings, and once opened it says it is waiting for the person', () => {
    const input = mac({ screenDiagnosis: diag('denied'), screenRecording: 'denied' })
    expect(screenOf(input).fix).toBe('open-settings')
    const waiting = screenOf({ ...input, ui: { waiting: true } })
    expect(waiting.statusText).toBe('Waiting for you in System Settings')
    expect(waiting.hint).toContain('updates by itself')
    expect(waiting.buttonLabel).toBe('Open System Settings')
  })
  it('granted but needs a reopen: one step, Reopen now', () => {
    const r = screenOf(mac({ screenDiagnosis: diag('needs-relaunch'), screenRecording: 'denied' }))
    expect(r).toMatchObject({ fix: 'reopen', buttonLabel: 'Reopen now', statusText: 'Needs reopen' })
    expect(r.hint).toBe('Métis needs to reopen to finish.')
  })
  it('restricted by the organisation: blocked with no button; ready only after the test passed', () => {
    const blocked = screenOf(mac({ screenDiagnosis: diag('restricted'), screenRecording: 'denied' }))
    expect(blocked).toMatchObject({ status: 'blocked', buttonLabel: null, statusText: 'Blocked by your organisation' })
    expect(screenOf(mac()).status).toBe('needs-ok')
    expect(screenOf(mac({}, { screen: 'passed' })).status).toBe('ready')
  })
  it('Windows needs no OS permission: ready after the two self-tests alone', () => {
    const rows = deriveCaptureRights(win({}, { meetingAudio: 'passed', screen: 'passed' }))
    expect(by(rows, 'meetingAudio').status).toBe('ready')
    expect(by(rows, 'screen').status).toBe('ready')
    expect(by(deriveCaptureRights(win()), 'meetingAudio').fix).toBe('test')
  })
})

describe('F9: combined onboarding row', () => {
  it('is Ready only when both self-tests passed, else the first thing still needed', () => {
    const rows = (t: RightsInput['tests']) => deriveCaptureRights(mac({}, t))
    expect(combineCaptureRows(rows({}))?.status).toBe('needs-ok')
    expect(combineCaptureRows(rows({ meetingAudio: 'passed' }))?.kind).toBe('screen')
    expect(combineCaptureRows(rows({ meetingAudio: 'passed', screen: 'passed' }))?.status).toBe('ready')
    expect(combineCaptureRows([])).toBeNull()
  })
})

describe('F9: app path helpers and pane fallbacks', () => {
  it('finds the .app a macOS executable runs from, and the name Settings lists', () => {
    const exec = '/Applications/Metis QA.app/Contents/MacOS/Metis QA'
    expect(appBundlePathFromExec(exec)).toBe('/Applications/Metis QA.app')
    expect(appBundlePathFromExec('/usr/local/bin/node')).toBeNull()
    expect(appBundleName('/Applications/Metis QA.app')).toBe('Metis QA')
    expect(appBundleName(null)).toBe('Métis')
  })
  it('macOS 13 and later tries the exact anchor, the extension id, then the Privacy & Security page', () => {
    const urls = captureRightPaneUrls('darwin', '27.2', 'screen')
    expect(urls).toEqual([
      'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
      'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_ScreenCapture',
      'x-apple.systempreferences:com.apple.preference.security'
    ])
    expect(captureRightPaneUrls('darwin', '12.6', 'screen')).toHaveLength(2)
    expect(captureRightPaneUrls('linux', '1', 'screen')).toEqual([])
  })

  it('Linux does not call the settings button System Settings', () => {
    const rows = deriveCaptureRights(mac({ accessibility: 'denied' }, {}))
    const linux = deriveCaptureRights({ ...mac({ accessibility: 'denied' }), platform: 'linux' })
    expect(by(rows, 'accessibility').buttonLabel).toBe('Open System Settings')
    expect(linux.some((row) => row.kind === 'accessibility')).toBe(false)
    expect(linux.some((row) => row.buttonLabel === 'Open System Settings')).toBe(false)
  })

  it('does not call a microphone Ready when this computer never asks for permission', () => {
    const linux = deriveCaptureRights({
      platform: 'linux',
      perms: { microphone: 'not-required', screenRecording: 'not-required' },
      tests: {}
    })
    expect(by(linux, 'microphone').statusText).toBe('No permission needed')
    expect(by(linux, 'microphone').statusText).not.toBe('Ready')
    expect(withMicrophoneDevices(by(linux, 'microphone'), 0)).toMatchObject({
      status: 'needs-ok',
      statusText: 'No microphone',
      hint: 'No microphone was found. Connect one and try again.',
      buttonLabel: null
    })
    expect(withMicrophoneDevices(by(linux, 'microphone'), 0).statusText).not.toBe('No permission needed')
    expect(withMicrophoneDevices(by(linux, 'microphone'), null).hint).toBeNull()
    expect(withMicrophoneDevices(by(linux, 'microphone'), 1).hint).toBeNull()
    const audio = by(linux, 'meetingAudio')
    expect(withSpeakerDevices(audio, 0)).toMatchObject({
      status: 'needs-ok',
      statusText: 'No speaker',
      hint: 'This computer has no speaker output, so meeting audio cannot be tested.',
      buttonLabel: null
    })
    expect(withSpeakerDevices(audio, null)).toEqual(audio)
    const screen = by(linux, 'screen')
    expect(withScreenReader(screen, true)).toMatchObject({
      status: 'needs-ok',
      statusText: 'No screen reader',
      hint: 'The screen reader is not on this computer, so the screen cannot be read.',
      buttonLabel: null
    })
    expect(withScreenReader(screen, false)).toEqual(screen)
  })

  it('an unrun capture test says it has not been tested', () => {
    const linux = deriveCaptureRights({
      platform: 'linux',
      perms: {
        microphone: 'not-required',
        screenRecording: 'not-required',
        screenDiagnosis: diag('granted')
      },
      tests: {}
    })
    expect(by(linux, 'screen')).toMatchObject({ statusText: 'Not tested', fix: 'test', buttonLabel: 'Test screen' })
    expect(by(linux, 'meetingAudio')).toMatchObject({
      statusText: 'Not tested',
      fix: 'test',
      buttonLabel: 'Test meeting audio'
    })
  })
})

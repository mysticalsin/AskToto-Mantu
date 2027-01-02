import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readModuleSource } from '../../../test-helpers/module-source'
import { listenFixLabel, osGrantedRow, readyEdge, TURN_ON_MEETING_AUDIO } from './ListenRightsFix'

const read = (f: string): string => readFileSync(join(__dirname, f), 'utf8')

function readAppSurface(): string {
  const parts = ['AppGates', 'useOverlayChrome', 'useGlobalHotkeys', 'BarContainer']
  return parts
    .map((name) => readModuleSource(__dirname, `../features/bar/${name}`).text)
    .concat(readModuleSource(__dirname, '../features/answer/AnswerContainer').text)
    .concat(readModuleSource(__dirname, '../App').text)
    .join('\n')
}

describe('ListenRightsFix', () => {
  it('is one button: "Turn on Meeting audio" for the ask and the Settings step, the row wording for Reopen', () => {
    expect(listenFixLabel({ fix: 'ask', buttonLabel: 'Allow' })).toBe(TURN_ON_MEETING_AUDIO)
    expect(listenFixLabel({ fix: 'open-settings', buttonLabel: 'Open System Settings' })).toBe(TURN_ON_MEETING_AUDIO)
    expect(listenFixLabel({ fix: 'reopen', buttonLabel: 'Reopen now' })).toBe('Reopen now')
  })
  it('a grant mid-session restarts Listen once, on the edge only', () => {
    expect(readyEdge(true, true)).toBe(true) // was not Ready while the banner was up, now Ready: restart
    expect(readyEdge(false, true)).toBe(false) // already Ready on mount: never restarts a healthy meeting
    expect(readyEdge(true, false)).toBe(false)
  })
  it('Copilot shows it instead of the two raw settings buttons, and keeps the microphone button for real mic failures', () => {
    const copilot = read('Copilot.tsx')
    expect(copilot).toContain('<ListenRightsFix onReady={onSystemAudioReady} />')
    expect(copilot.slice(copilot.indexOf('{error && ('))).not.toContain('Open Screen Recording settings')
    expect(copilot).toMatch(/!isMeetingAudioNote\(error\) && \/start the microphone/)
  })
  it('the start toast hosts it, stays until fixed, and offers the start on a press when Ready', () => {
    const toast = read('OperatorGateToast.tsx')
    expect(toast).toContain('<ListenRightsFix')
    expect(toast).toContain('onListenRightsReady?.()')
    // Main refuses a start with no trusted click on a meeting-start control, so Ready only shows the button.
    expect(toast).toContain('<ListenRightsFix onReady={() => setGranted(true)} />')
    expect(toast).toMatch(/data-metis-meeting-start=""[\s\S]*'Start listening'/)
    expect(toast).toMatch(/isOnDeviceWaitNotice\(message\) \|\| rights/)
    const app = readAppSurface()
    // The grant runs the refused entry point, and only when nothing is listening (a toggle would END a live one).
    expect(app).toContain('rightsStart.runPending(')
    expect(app).toContain('listen.listening')
    expect(app).toMatch(
      /if \(listen\.listening\) setOperatorGateNotice\(\(n\) => \(isListenRightsNotice\(n\) \? null : n\)\)/
    )
    expect(app).toContain('onSystemAudioReady={listen.recoverSystem}')
  })
  it('Ready here is the OS grant, the rule the preflight uses', () => {
    expect(osGrantedRow({ status: 'needs-ok', fix: 'test' })).toBe(true)
    expect(osGrantedRow({ status: 'ready', fix: 'none' })).toBe(true)
    expect(osGrantedRow({ status: 'needs-ok', fix: 'ask' })).toBe(false)
    expect(osGrantedRow({ status: 'needs-ok', fix: 'reopen' })).toBe(false)
    expect(osGrantedRow(null)).toBe(false)
  })
})

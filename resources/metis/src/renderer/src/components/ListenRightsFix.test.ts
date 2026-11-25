import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { listenFixLabel, osGrantedRow, readyEdge, TURN_ON_MEETING_AUDIO } from './ListenRightsFix'

const read = (f: string): string => readFileSync(join(__dirname, f), 'utf8')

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
  it('the start toast hosts it, stays until fixed, and starts Listen when Ready', () => {
    const toast = read('OperatorGateToast.tsx')
    expect(toast).toContain('<ListenRightsFix')
    expect(toast).toContain('onListenRightsReady?.()')
    expect(toast).toMatch(/isOnDeviceWaitNotice\(message\) \|\| rights/)
    const app = read('../App.tsx')
    // Only ever starts a stopped Listen: a toggle on a live meeting would END it.
    expect(app).toContain('onListenRightsReady={() => { if (!listen.listening) toggleListen() }}')
    expect(app).toMatch(
      /if \(listen\.listening\) setOperatorGateNotice\(\(n\) => \(isListenRightsNotice\(n\) \? null : n\)\)/
    )
    expect(read('../App.tsx')).toContain('onSystemAudioReady={listen.recoverSystem}')
  })
  it('never plays the self-test tone during a meeting and never mounts the hook on Windows', () => {
    const src = read('ListenRightsFix.tsx')
    expect(src).toContain('useCaptureRights({ autoTest: false })')
    expect(src).not.toContain('autoTest: true')
    expect(src).toMatch(/isWindows \? null : <ListenRightsFixMac/)
    expect(read('OnboardingCaptureRight.tsx')).toContain('autoTest: true') // onboarding is the one place that tests
  })
  it('Ready here is the OS grant, the rule the preflight uses', () => {
    expect(osGrantedRow({ status: 'needs-ok', fix: 'test' })).toBe(true)
    expect(osGrantedRow({ status: 'ready', fix: 'none' })).toBe(true)
    expect(osGrantedRow({ status: 'needs-ok', fix: 'ask' })).toBe(false)
    expect(osGrantedRow({ status: 'needs-ok', fix: 'reopen' })).toBe(false)
    expect(osGrantedRow(null)).toBe(false)
  })
})

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { mediaAllowed } from './recording-consent-gate'

const app = readFileSync(join(__dirname, '../App.tsx'), 'utf8')
const settings = readFileSync(join(__dirname, '../features/settings/SettingsRoot.tsx'), 'utf8')
const main = readFileSync(join(__dirname, '../../../main/listening-state-ipc.ts'), 'utf8')

describe('recording stays off until consent', () => {
  it('startListen is the shared gate for the toggle, a new meeting, and resume', () => {
    const startAt = app.indexOf('const startListen = useCallback')
    const listenStart = app.indexOf('void listen.start(', startAt)
    const gate = app.indexOf('recordingConsent === false', startAt)
    expect(gate).toBeGreaterThan(startAt)
    expect(gate).toBeLessThan(listenStart)
    const fresh = app.slice(app.indexOf('const newMeeting = useCallback'), app.indexOf('const newMeeting = useCallback') + 500)
    const resume = app.slice(app.indexOf('const resumePastMeeting = useCallback'), app.indexOf('const resumePastMeeting = useCallback') + 600)
    expect(fresh).toMatch(/startListen\(false\)/)
    expect(resume).toMatch(/startListen\(true/)
    expect(main.indexOf('recordingAllowed()')).toBeLessThan(main.indexOf('setListeningActive(on)'))
    expect(main).toMatch(/no-recording-consent/)
    const voice = readFileSync(join(__dirname, '../../../main/voice/voice-actions-runtime.ts'), 'utf8')
    const speech = readFileSync(join(__dirname, '../../../main/speech-desktop-runtime.ts'), 'utf8')
    expect(voice).toMatch(/recordingConsent !== true/)
    expect(speech).toMatch(/recordingAllowed\(\) !== true/)
    expect(settings).toMatch(/I will inform participants before recording/)
    expect(settings).toMatch(/recordingConsent/)
    expect(mediaAllowed(false)).toEqual({ recording: false, listening: false, autoRecord: false })
    expect(mediaAllowed(true)).toEqual({ recording: true, listening: true, autoRecord: false })
  })
})

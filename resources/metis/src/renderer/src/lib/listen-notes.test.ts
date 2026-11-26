import { describe, expect, it } from 'vitest'
import {
  ADMISSION_DENIED_MSG,
  CLOUD_LANGUAGE_NEXT_START_MSG,
  LOADING_DROPPED_MSG,
  ON_DEVICE_FALLBACK_NOTE,
  MIC_RECOVERY_FAILED_MSG,
  missingSideNote,
  captureStartFailureMessage,
  cloudSpeechStartMessage,
  cloudTrackLostMessage,
  cloudTrackReconnectingMessage,
  revokeReasonAllowsSave,
  revokedCaptureMessage,
  themSilentMessage
} from './listen-notes'

describe('Q03 revokedCaptureMessage (D2-6, D7-4, D7-13)', () => {
  it('names the event that ended the meeting, per platform', () => {
    expect(revokedCaptureMessage('screen-locked', false)).toBe('Listening stopped when your Mac locked.')
    expect(revokedCaptureMessage('screen-locked', true)).toBe('Listening stopped when your PC locked.')
    expect(revokedCaptureMessage('system-suspend', false)).toBe('Listening stopped when your Mac went to sleep.')
    expect(revokedCaptureMessage('system-suspend', true)).toBe('Listening stopped when your PC went to sleep.')
    expect(revokedCaptureMessage('sign-out', false)).toBe('Listening stopped because your sign-in ended.')
    expect(revokedCaptureMessage('auth-revoked', true)).toBe('Listening stopped because your sign-in ended.')
    expect(revokedCaptureMessage('shutdown', false)).toBe('Listening stopped.')
    expect(revokedCaptureMessage(undefined, false)).toBe('Listening stopped.')
  })

  it('never exposes the internal admission wording', () => {
    for (const reason of ['screen-locked', 'system-suspend', 'sign-out', 'auth-revoked', 'window-hidden', 'shutdown'])
      expect(revokedCaptureMessage(reason, false)).not.toMatch(/admission|revoked/i)
  })

  it('does not allow a transcript save when the sign-in ended', () => {
    expect(revokeReasonAllowsSave('screen-locked')).toBe(true)
    expect(revokeReasonAllowsSave('system-suspend')).toBe(true)
    expect(revokeReasonAllowsSave('sign-out')).toBe(false)
    expect(revokeReasonAllowsSave('auth-revoked')).toBe(false)
  })
})

describe('Q03 captureStartFailureMessage (D2-8)', () => {
  const base = { source: 'mic' as const, sysPermDenied: false, windows: false }

  it('classifies a busy microphone', () => {
    for (const micErrorName of ['NotReadableError', 'AbortError'])
      expect(captureStartFailureMessage({ ...base, micErrorName })).toMatch(/another app is using it/)
  })

  it('classifies a missing microphone', () => {
    for (const micErrorName of ['NotFoundError', 'OverconstrainedError'])
      expect(captureStartFailureMessage({ ...base, micErrorName })).toMatch(/No microphone was found/)
  })

  it('keeps the permission copy for NotAllowedError and unknown causes, per platform', () => {
    expect(captureStartFailureMessage({ ...base, micErrorName: 'NotAllowedError' })).toMatch(
      /System Settings → Privacy & Security → Microphone/
    )
    expect(captureStartFailureMessage({ ...base, micErrorName: null, windows: true })).toMatch(
      /Windows microphone access/
    )
  })

  it('says both sides failed in Both mode instead of blaming only the microphone', () => {
    const message = captureStartFailureMessage({
      source: 'both',
      micErrorName: 'NotReadableError',
      sysPermDenied: true,
      windows: false
    })
    expect(message).toMatch(/^Couldn't start the microphone or system audio\./)
    expect(message).toMatch(/another app is using it/)
    expect(message).toMatch(/Screen Recording/)
  })

  it('keeps the system-only copy', () => {
    expect(captureStartFailureMessage({ source: 'system', sysPermDenied: true, windows: false })).toMatch(
      /needs Screen Recording permission/
    )
    expect(captureStartFailureMessage({ source: 'system', sysPermDenied: false, windows: true })).toMatch(
      /default output device/
    )
  })

  it('rewrites an admission denial in plain words', () => {
    expect(ADMISSION_DENIED_MSG).toBe("Métis couldn't start listening. Try again.")
    expect(ADMISSION_DENIED_MSG).not.toMatch(/admission/i)
  })
})

describe('Q03 cloudSpeechStartMessage (D2-11)', () => {
  it('never leaks transport or environment-variable text', () => {
    for (const code of ['CONNECT', 'EGRESS', 'CREDENTIALS', 'UNCONFIGURED', 'CLOUD_ONLY', 'AUTH', undefined])
      expect(cloudSpeechStartMessage(code)).not.toMatch(/WebSocket|CF_AI_GATEWAY|METIS_|getaddrinfo|env/i)
  })

  it('maps codes to fixed, actionable copy', () => {
    expect(cloudSpeechStartMessage('CONNECT')).toMatch(/Couldn't reach the cloud speech service/)
    expect(cloudSpeechStartMessage('EGRESS')).toMatch(/Couldn't reach the cloud speech service/)
    expect(cloudSpeechStartMessage('CREDENTIALS')).toMatch(/isn't set up on this device/)
    expect(cloudSpeechStartMessage('UNCONFIGURED')).toMatch(/ask your administrator/)
    expect(cloudSpeechStartMessage('CLOUD_ONLY')).toMatch(/organization requires cloud speech/)
  })
})

describe('LS-2 lean cloudSpeechStartMessage', () => {
  const codes = ['CONNECT', 'EGRESS', 'CREDENTIALS', 'UNCONFIGURED', undefined, 'SOMETHING_ELSE']

  it('says the backup is still downloading, with its percentage, instead of pointing at a dead end', () => {
    for (const state of ['waiting', 'downloading', 'verifying'])
      for (const code of codes) {
        const message = cloudSpeechStartMessage(code, { state, pct: 42.9 })
        expect(message).toMatch(/The on-device backup is still downloading \(42%\); try again in a few minutes\./)
        expect(message).not.toMatch(/Settings → Audio/)
      }
    expect(cloudSpeechStartMessage('CONNECT', { state: 'downloading', pct: null })).toBe(
      "Couldn't reach cloud speech. The on-device backup is still downloading; try again in a few minutes."
    )
    expect(cloudSpeechStartMessage('CONNECT', { state: 'downloading', pct: 150 })).toMatch(/\(99%\)/)
  })

  it('says the backup is not available when it failed, is retrying, is off, needs space or is blocked', () => {
    for (const state of ['retrying', 'failed', 'needs-space', 'blocked-by-policy', 'off'])
      for (const code of codes) {
        const message = cloudSpeechStartMessage(code, { state, pct: 10 })
        expect(message).toMatch(/The on-device backup isn't available\./)
        expect(message).not.toMatch(/Settings → Audio|downloading/)
      }
  })

  it('keeps the on-device advice only when the backup is ready or the package bundles Parakeet', () => {
    for (const code of codes) {
      const plain = cloudSpeechStartMessage(code)
      expect(plain).toMatch(/Settings → Audio/)
      expect(cloudSpeechStartMessage(code, null)).toBe(plain)
      expect(cloudSpeechStartMessage(code, undefined)).toBe(plain)
      expect(cloudSpeechStartMessage(code, { state: 'ready', pct: 100 })).toBe(plain)
      expect(cloudSpeechStartMessage(code, { state: 'not-applicable', pct: null })).toBe(plain)
    }
  })

  it('never changes the managed cloud-only copy', () => {
    for (const state of ['downloading', 'failed', 'ready'])
      expect(cloudSpeechStartMessage('CLOUD_ONLY', { state, pct: 5 })).toBe(cloudSpeechStartMessage('CLOUD_ONLY'))
  })

  it('claims on-device speech is ready or available in no variant but the exact fallback note', () => {
    for (const state of ['waiting', 'downloading', 'verifying', 'retrying', 'failed', 'off'])
      for (const code of codes)
        expect(cloudSpeechStartMessage(code, { state, pct: 1 })).not.toMatch(
          /on-device (backup|speech) (is )?(ready|available)/i
        )
    expect(ON_DEVICE_FALLBACK_NOTE).toBe("Using on-device speech: cloud speech isn't available right now.")
  })
})

describe('Q03 fixed notes', () => {
  it('words the cloud track states per side', () => {
    expect(cloudTrackReconnectingMessage('you')).toBe('Cloud transcription for your microphone dropped. Reconnecting…')
    expect(cloudTrackReconnectingMessage('them')).toBe('Cloud transcription for the other side dropped. Reconnecting…')
    expect(cloudTrackLostMessage('you')).toBe(
      'Cloud transcription for your microphone stopped. Stop and start listening to reconnect.'
    )
    expect(cloudTrackLostMessage('them')).toMatch(/the other side stopped/)
  })

  it('keeps the other new copy exact', () => {
    expect(MIC_RECOVERY_FAILED_MSG).toBe(
      'Microphone input stopped and could not reconnect. Connect or choose a microphone, and Métis will try again.'
    )
    expect(CLOUD_LANGUAGE_NEXT_START_MSG).toBe('The new speech language applies the next time you start listening.')
    expect(LOADING_DROPPED_MSG).toBe('The speech model is still loading, so early audio was skipped.')
  })

  it('covers both causes of a silent far side on macOS (D2-12)', () => {
    expect(themSilentMessage(false)).toBe(
      "No audio from the other side yet. If they're speaking, check the call volume and that Screen Recording is on."
    )
    expect(themSilentMessage(true)).toMatch(/default output device/)
  })
})

describe('missingSideNote (moved out of Listen unchanged)', () => {
  it('says nothing when both sides came up, or the source was one side', () => {
    expect(missingSideNote('both', true, true, false, false)).toBeNull()
    expect(missingSideNote('mic', true, false, false, false)).toBeNull()
    expect(missingSideNote('system', false, true, false, false)).toBeNull()
  })

  it('names the missing system audio per platform and permission', () => {
    expect(missingSideNote('both', true, false, false, true)).toMatch(/default output device/)
    expect(missingSideNote('both', true, false, true, false)).toMatch(/needs Screen Recording permission/)
    expect(missingSideNote('both', true, false, false, false)).toMatch(/Grant Screen Recording to hear the other side/)
  })

  it('names the missing microphone', () => {
    expect(missingSideNote('both', false, true, false, false)).toBe(
      'Microphone unavailable. Listening to system audio only.'
    )
  })
})

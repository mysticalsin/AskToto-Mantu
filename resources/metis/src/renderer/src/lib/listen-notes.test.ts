import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { Bar, type BarProps } from '../components/Bar'
import { Copilot } from '../components/Copilot'
import { listenFixLabel } from '../components/ListenRightsFix'
import { isMeetingAudioNote } from './listen-preflight'
import { noteAfterCapture } from './listen-engine-fallback'
import {
  ADMISSION_DENIED_MSG,
  CLOUD_LANGUAGE_NEXT_START_MSG,
  DROPPED_MSG,
  LINUX_MEETING_AUDIO_OFF_NOTE,
  LOADING_DROPPED_MSG,
  transcriptionBehindNote,
  ON_DEVICE_FALLBACK_NOTE,
  MIC_RECOVERY_FAILED_MSG,
  missingSideCapture,
  missingSideNote,
  captureStartFailureMessage,
  cloudSpeechStartMessage,
  cloudTrackLostMessage,
  cloudTrackReconnectingMessage,
  revokeReasonAllowsSave,
  revokedCaptureMessage,
  themSilentMessage
} from './listen-notes'

describe('transcription behind', () => {
  it('names Deepgram Nova-3 only when a broker can take the meeting', () => {
    expect(transcriptionBehindNote(false)).toBe(DROPPED_MSG)
    expect(transcriptionBehindNote(false)).not.toMatch(/Deepgram/)
    expect(transcriptionBehindNote(true)).toContain('Deepgram Nova-3')
  })
})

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
      /Settings → Speech/
    )
    expect(
      captureStartFailureMessage({ source: 'system', sysPermDenied: true, windows: false, platform: 'linux' })
    ).not.toMatch(/Screen Recording/)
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
        expect(message).not.toMatch(/Settings → Speech/)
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
        expect(message).not.toMatch(/Settings → Speech|downloading/)
      }
  })

  it('keeps the on-device advice only when the backup is ready or the package bundles Parakeet', () => {
    for (const code of codes) {
      const plain = cloudSpeechStartMessage(code)
      expect(plain).toMatch(/Settings → Speech/)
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
    expect(themSilentMessage('linux')).toMatch(/this computer's speakers/)
    expect(themSilentMessage('linux')).not.toMatch(/Screen Recording/)
  })
})

const MEETING_AUDIO_OFF = 'Meeting audio is off. Listening to your microphone only.'
const MIC_MISSING = 'Microphone unavailable. Listening to system audio only.'

describe('missingSideNote (OA-11)', () => {
  it('says nothing when both sides came up, the source was one side, or both sides missed', () => {
    expect(missingSideNote('both', true, true, false, false)).toBeNull()
    expect(missingSideNote('both', true, true, true, true)).toBeNull()
    expect(missingSideNote('mic', true, false, true, false)).toBeNull()
    expect(missingSideNote('mic', false, false, false, true)).toBeNull()
    expect(missingSideNote('system', false, true, true, true)).toBeNull()
    expect(missingSideNote('system', true, false, false, false)).toBeNull()
    expect(missingSideNote('both', false, false, true, false)).toBeNull()
    expect(missingSideNote('both', false, false, false, true)).toBeNull()
  })

  it('Mac, system missing, denied: one short line and no System Settings paragraph', () => {
    const note = missingSideNote('both', true, false, true, false)
    expect(note).toBe(MEETING_AUDIO_OFF)
    expect(note).not.toMatch(/System Settings|Screen Recording|default output device/)
  })

  it('Mac, system missing, not denied: the same line', () => {
    expect(missingSideNote('both', true, false, false, false)).toBe(MEETING_AUDIO_OFF)
    expect(missingSideNote('both', true, false, true, false)).toBe(missingSideNote('both', true, false, false, false))
  })

  it('Windows, system missing: no banner, whether or not the grant was denied', () => {
    expect(missingSideNote('both', true, false, true, true)).toBeNull()
    expect(missingSideNote('both', true, false, false, true)).toBeNull()
  })

  it('Linux, system missing: points at the speakers and does not offer the Mac grant', () => {
    const note = missingSideNote('both', true, false, true, 'linux')
    expect(note).toBe(LINUX_MEETING_AUDIO_OFF_NOTE)
    expect(note).toMatch(/this computer's speakers/)
    expect(note).not.toMatch(/Screen Recording|System Settings|Meeting audio is off/)
    expect(isMeetingAudioNote(note ?? '')).toBe(false)
  })

  it('names the missing microphone on both operating systems', () => {
    expect(missingSideNote('both', false, true, false, false)).toBe(MIC_MISSING)
    expect(missingSideNote('both', false, true, true, false)).toBe(MIC_MISSING)
    expect(missingSideNote('both', false, true, false, true)).toBe(MIC_MISSING)
    expect(missingSideNote('both', false, true, true, true)).toBe(MIC_MISSING)
  })
})

function barProps(overrides: Partial<BarProps> = {}): BarProps {
  return {
    value: '',
    onChange: vi.fn(),
    onSubmit: vi.fn(),
    onStop: vi.fn(),
    busy: false,
    listening: false,
    onToggleListen: vi.fn(),
    paused: false,
    onTogglePause: vi.fn(),
    onCapture: vi.fn(),
    capturing: false,
    captureAccel: '',
    onSettings: vi.fn(),
    onHistory: vi.fn(),
    onMinimize: vi.fn(),
    stealth: true,
    onToggleStealth: vi.fn(),
    startedAt: 0,
    panelOpen: false,
    onTogglePanel: vi.fn(),
    canTogglePanel: false,
    focusSignal: 0,
    mode: 'general',
    onSetMode: vi.fn(),
    onSpotlightRef: vi.fn(),
    ...overrides
  }
}

function copilotHtml(error: string | null): string {
  return renderToStaticMarkup(
    createElement(Copilot, {
      lines: [],
      suggestion: null,
      mode: 'general',
      listening: true,
      loading: false,
      loadingPct: null,
      error,
      showTranscript: false,
      onEnd: () => undefined
    })
  )
}

/** Same object listen.ts stores: the chip uses `note`, the Copilot error uses `banner`. */
function degradedFrom(micCaptured: boolean, sysPermDenied: boolean, windows: boolean) {
  const { note, banner } = missingSideCapture('both', micCaptured, !micCaptured, sysPermDenied, windows)
  const captureDegraded = note
    ? { side: micCaptured ? ('them' as const) : ('you' as const), note, permission: micCaptured && sysPermDenied }
    : null
  return { note, banner, captureDegraded }
}

describe('missingSideCapture (Windows keeps the Mic only chip)', () => {
  it('Windows mic-only still yields captureDegraded and the chip, with no Copilot banner', () => {
    for (const denied of [true, false]) {
      const { banner, captureDegraded } = degradedFrom(true, denied, true)
      expect(banner).toBeNull()
      expect(captureDegraded).toEqual({ side: 'them', note: MEETING_AUDIO_OFF, permission: denied })
      expect(captureDegraded?.note).not.toMatch(/System Settings|Screen Recording|default output device/)
      const chip = renderToStaticMarkup(
        createElement(Bar, barProps({ listening: true, captureDegraded }))
      )
      expect(chip).toContain('Mic only')
      expect(chip).not.toContain('Heard live')
      expect(chip).toContain(MEETING_AUDIO_OFF)
      const copilot = copilotHtml(banner)
      expect(copilot).not.toContain(MEETING_AUDIO_OFF)
      expect(copilot).not.toContain('Open Microphone settings')
      expect(copilot).not.toContain('Turn on Meeting audio')
      expect(copilot).not.toContain('System Settings')
      expect(noteAfterCapture('parakeet', null, banner, false)).toBeNull()
      expect(noteAfterCapture('apple', 'older note', banner, false)).toBeNull()
      expect(noteAfterCapture('whisper', null, banner, false)).toBeNull()
      expect(noteAfterCapture('whisper', LOADING_DROPPED_MSG, banner, false)).toBe(LOADING_DROPPED_MSG)
    }
  })

  it('Mac mic-only keeps the short banner, so Turn on Meeting audio stays and mic settings do not', () => {
    for (const denied of [true, false]) {
      const { banner, note, captureDegraded } = degradedFrom(true, denied, false)
      expect(banner).toBe(MEETING_AUDIO_OFF)
      expect(note).toBe(banner)
      expect(captureDegraded).toEqual({ side: 'them', note: MEETING_AUDIO_OFF, permission: denied })
      expect(isMeetingAudioNote(banner ?? '')).toBe(true)
      expect(listenFixLabel({ fix: 'ask', buttonLabel: 'Open System Settings' })).toBe('Turn on Meeting audio')
      const copilot = copilotHtml(banner)
      expect(copilot).toContain(MEETING_AUDIO_OFF)
      expect(copilot).not.toContain('Open Microphone settings')
      expect(noteAfterCapture('parakeet', null, banner, false)).toBe(MEETING_AUDIO_OFF)
    }
  })

  it('a missing microphone still banners on both operating systems and the chip says No mic', () => {
    for (const windows of [false, true]) {
      const { banner, note, captureDegraded } = degradedFrom(false, false, windows)
      expect(banner).toBe(MIC_MISSING)
      expect(note).toBe(MIC_MISSING)
      expect(captureDegraded).toEqual({ side: 'you', note: MIC_MISSING, permission: false })
      expect(isMeetingAudioNote(banner ?? '')).toBe(false)
      const chip = renderToStaticMarkup(
        createElement(Bar, barProps({ listening: true, captureDegraded }))
      )
      expect(chip).toContain('No mic')
      expect(chip).not.toContain('Mic only')
      expect(chip).not.toContain('Heard live')
      expect(copilotHtml(banner)).toContain('Open Microphone settings')
    }
  })

  it('does not invent a chip or a banner when capture is not exactly one missing side', () => {
    const quiet = [
      missingSideCapture('both', true, true, false, false),
      missingSideCapture('both', true, true, true, true),
      missingSideCapture('mic', true, false, true, true),
      missingSideCapture('system', false, true, false, false),
      missingSideCapture('both', false, false, true, true)
    ]
    for (const row of quiet) expect(row).toEqual({ banner: null, note: null })
    const chip = renderToStaticMarkup(createElement(Bar, barProps({ listening: true, captureDegraded: null })))
    expect(chip).toContain('Heard live')
    expect(chip).not.toContain('Mic only')
  })
})

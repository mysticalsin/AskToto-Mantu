import { describe, expect, it } from 'vitest'
import type { ScreenDiagnosis } from '@shared/screen-permission'
import {
  MEETING_AUDIO_OFF_NOTE,
  MIC_LOST_MSG,
  MIC_RECOVERY_FAILED_MSG,
  MIC_UNAVAILABLE_NOTE,
  ON_DEVICE_FALLBACK_NOTE,
  RUNTIME_FALLBACK_NOTE,
  THEM_LOST_MSG,
  cloudTrackLostMessage,
  cloudTrackReconnectingMessage,
  themSilentMessage
} from './listen-notes'
import { heardLiveChipTitle, type HeardLiveChipInput } from './heard-live-chip-title'
import type { CaptureHealth } from './listen-capture-state'
import { listenScreenNote } from './screen-permission-copy'

const FORBIDDEN = /hz|channel|engine|preflight/i

function health(
  selectionOutcome: CaptureHealth['selectionOutcome'],
  inputSampleRate: number | null,
  inputChannelCount: number | null
): CaptureHealth {
  return {
    requestedDevice: true,
    selectionOutcome,
    inputSampleRate,
    inputChannelCount,
    processingSampleRate: 16000,
    trackState: selectionOutcome === 'unavailable' ? 'unavailable' : 'connected'
  }
}

function title(
  overrides: Partial<HeardLiveChipInput> & { captureHealth?: CaptureHealth | null } = {}
): string | undefined {
  const { captureHealth, selectionOutcome, ...rest } = overrides
  const outcome =
    selectionOutcome !== undefined
      ? selectionOutcome
      : captureHealth === undefined
        ? 'requested-device'
        : (captureHealth?.selectionOutcome ?? null)
  return heardLiveChipTitle({
    paused: false,
    captureDegraded: null,
    noSpeechWarning: false,
    ...rest,
    selectionOutcome: outcome
  })
}

function plain(value: string | undefined): boolean {
  return Boolean(value) && !FORBIDDEN.test(value ?? '')
}

describe('heard live chip title', () => {
  it('is one live sentence and ignores sample rate and channel count', () => {
    const rates = [health('system-default', 48000, 1), health('requested-device', Number.NaN, 0)]
    rates.push(health('requested-device', -1, Number.POSITIVE_INFINITY))
    rates.push(health('system-default', null, null))
    for (const captureHealth of rates) {
      expect(title({ captureHealth })).toBe('Hearing this meeting.')
    }
  })

  it('lets no speech beat a fallback rate dump', () => {
    expect(title({ noSpeechWarning: true, captureHealth: health('fallback-default', 44100, 1) })).toBe(
      'No speech detected yet.'
    )
  })

  it('names a fallback microphone without the outcome code', () => {
    expect(title({ captureHealth: health('fallback-default', 44100, 1) })).toBe('Using the default microphone.')
  })

  it('names a missing microphone without an unknown rate', () => {
    expect(title({ captureHealth: health('unavailable', null, null) })).toBe('No microphone is available.')
  })

  it('omits the title while paused', () => {
    expect(
      title({
        paused: true,
        noSpeechWarning: true,
        captureDegraded: { side: 'them', note: MEETING_AUDIO_OFF_NOTE, permission: true },
        captureHealth: health('fallback-default', 48000, 1)
      })
    ).toBeUndefined()
  })

  it('drops a note when a later sentence names a rate or an engine', () => {
    const poisoned = [
      'Meeting audio is off. Input is 48000 Hz.',
      'Hearing you. The speech engine is whisper.',
      'Mic only. Settings meter is preflight only.'
    ]
    for (const note of poisoned) {
      expect(title({ captureDegraded: { side: 'them', note, permission: false } })).toBe(
        'Listening to the microphone only.'
      )
    }
  })

  it('keeps a long plain note and drops a note with no letter', () => {
    const capped = `${'A'.repeat(179)}.`
    const over = `${'A'.repeat(180)}.`
    expect(capped).toHaveLength(180)
    expect(over).toHaveLength(181)
    expect(title({ captureDegraded: { side: 'them', note: capped, permission: false } })).toBe(capped)
    expect(title({ captureDegraded: { side: 'them', note: over, permission: false } })).toBe(over)
    expect(title({ captureDegraded: { side: 'them', note: 'A', permission: false } })).toBe(
      'Listening to the microphone only.'
    )
    expect(title({ captureDegraded: { side: 'them', note: '...', permission: false } })).toBe(
      'Listening to the microphone only.'
    )
    expect(title({ captureDegraded: { side: 'you', note: '48000', permission: false } })).toBe(
      'No microphone is available.'
    )
    expect(title({ captureDegraded: { side: 'them', note: '9'.repeat(400), permission: false } })).toBe(
      'Listening to the microphone only.'
    )
  })

  it('does not put engine, rate, channel, or preflight wording on the chip', () => {
    const notes = [
      RUNTIME_FALLBACK_NOTE,
      'Input is 48000 Hz.',
      'Processing is 16 kHz.',
      'Processing is 16kHz.',
      'Settings meter is preflight only.',
      'Two channels are open.',
      'Open 2channels.',
      'Model whisper-base is running.',
      'Parakeet is starting.',
      'apple-speech is selected.',
      'cloud-stt dropped.',
      'selection system-default.',
      'Live microphone: requested-device; input 48000 Hz, 2 channel(s) → 16 kHz processing. ' +
        'Settings meter is preflight only.',
      `${'A'.repeat(220)}. Input is 48000 Hz.`,
      `${'A'.repeat(220)}. The speech engine is whisper.`,
      `${'A'.repeat(220)}. Settings meter is preflight only.`,
      `${'A'.repeat(220)}. Two channels are open.`
    ]
    for (const note of notes) {
      const value = title({ captureDegraded: { side: 'them', note, permission: false } })
      expect(value).toBe('Listening to the microphone only.')
      expect(plain(value)).toBe(true)
    }
  })

  it('uses the side sentence for a blank or marked-up note', () => {
    const blanks = ['', '   ', '\n\t', ' '.repeat(400), '<script>alert(1)</script>.', `${'A'.repeat(200)}<x>`]
    for (const note of blanks) {
      expect(title({ captureDegraded: { side: 'them', note, permission: false } })).toBe(
        'Listening to the microphone only.'
      )
    }
    expect(title({ captureDegraded: { side: 'you', note: '   ', permission: false } })).toBe(
      'No microphone is available.'
    )
    const malformed = { side: 'you' as const, note: 12 as unknown as string, permission: false }
    expect(title({ captureDegraded: malformed })).toBe('No microphone is available.')
  })

  it('keeps quotes, ampersands, and collapsed line breaks', () => {
    expect(title({ captureDegraded: { side: 'you', note: 'Say "hello" & wait.', permission: false } })).toBe(
      'Say "hello" & wait.'
    )
    expect(
      title({ captureDegraded: { side: 'them', note: 'Hearing you.\nIgnore the rest.', permission: false } })
    ).toBe('Hearing you. Ignore the rest.')
  })

  it('prefers the capture note over the no-speech cue', () => {
    expect(
      title({
        noSpeechWarning: true,
        captureDegraded: { side: 'them', note: 'Meeting audio is off. More follows.', permission: true }
      })
    ).toBe('Meeting audio is off. More follows.')
  })

  it('does not keep state between calls', () => {
    expect(title({ paused: true })).toBeUndefined()
    expect(title({ noSpeechWarning: true })).toBe('No speech detected yet.')
    expect(title()).toBe('Hearing this meeting.')
    expect(title({ captureHealth: null, captureDegraded: null })).toBe('Hearing this meeting.')
  })

  it('keeps every plain product note and replaces one that names an engine', () => {
    const notes = [
      MEETING_AUDIO_OFF_NOTE,
      MIC_LOST_MSG,
      MIC_RECOVERY_FAILED_MSG,
      MIC_UNAVAILABLE_NOTE,
      ON_DEVICE_FALLBACK_NOTE,
      RUNTIME_FALLBACK_NOTE,
      THEM_LOST_MSG,
      themSilentMessage(true),
      themSilentMessage(false),
      cloudTrackLostMessage('you'),
      cloudTrackLostMessage('them'),
      cloudTrackReconnectingMessage('you'),
      cloudTrackReconnectingMessage('them')
    ]
    for (const note of notes) {
      const value = title({ captureDegraded: { side: 'them', note, permission: false } })
      expect(plain(value)).toBe(true)
      expect(value).toBe(FORBIDDEN.test(note) ? 'Listening to the microphone only.' : note)
    }
  })

  it('keeps a long note after collapsing whitespace', () => {
    const body = 'Hearing the room. '.repeat(20).trim()
    const spaced = `\n${body.replaceAll(' ', '  ')}\t`
    expect(body.length).toBeGreaterThan(180)
    expect(title({ captureDegraded: { side: 'them', note: spaced, permission: false } })).toBe(body)
  })
})

const diagnosisBase: ScreenDiagnosis = {
  state: 'denied',
  reasons: [],
  action: 'open-settings',
  duplicates: [],
  grantedFor: null,
  repairFailed: false
}

function diagnosisNote(patch: Partial<ScreenDiagnosis>): string {
  const text = listenScreenNote({ ...diagnosisBase, ...patch }, true)?.note
  if (!text) throw new Error(`no mic-only note for ${patch.state}`)
  return text
}

it('keeps every mic-only Screen Recording diagnosis', () => {
  const notes = [
    diagnosisNote({ state: 'not-asked', action: 'request' }),
    diagnosisNote({ state: 'denied', action: 'open-settings' }),
    diagnosisNote({ state: 'needs-relaunch', action: 'relaunch' }),
    diagnosisNote({ state: 'restricted', action: 'none' }),
    diagnosisNote({ state: 'not-effective', action: 'move-to-applications', reasons: ['translocated'] }),
    diagnosisNote({
      state: 'not-effective',
      action: 'repair',
      reasons: ['identity-changed'],
      grantedFor: { version: '1.9.6', cdhash: 'b'.repeat(40) }
    }),
    diagnosisNote({
      state: 'not-effective',
      action: 'open-settings',
      reasons: ['attested-then-relaunched'],
      repairFailed: true,
      grantedFor: { version: '1.9.6', cdhash: 'b'.repeat(40) }
    }),
    diagnosisNote({
      state: 'not-effective',
      action: 'repair',
      reasons: ['duplicate-bundles'],
      duplicates: [{ path: '/Users/someone/Applications/Metis.app', version: '1.5.4' }]
    })
  ]
  expect(Math.max(...notes.map((text) => text.length))).toBeGreaterThan(180)
  for (const text of notes) {
    expect(text).not.toMatch(/hz|channel|engine|preflight/i)
    expect(
      heardLiveChipTitle({
        paused: false,
        captureDegraded: { side: 'them', note: text },
        selectionOutcome: 'requested-device',
        noSpeechWarning: false
      })
    ).toBe(text)
  }
  const paused = heardLiveChipTitle({
    paused: true,
    captureDegraded: { side: 'them', note: notes[0] },
    selectionOutcome: 'requested-device',
    noSpeechWarning: true
  })
  expect(paused).toBeUndefined()
})

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { Bar, type BarProps } from './Bar'

// This test is Bar.heard-live-chip.test.tsx, next to Bar.tsx. The pin below reads that component.
const barSrc = readFileSync(
  fileURLToPath(import.meta.url).replace(/heard-live-chip\.test\.tsx$/, 'tsx'),
  'utf8'
).replace(/\r\n/g, '\n')

function props(overrides: Partial<BarProps> = {}): BarProps {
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

const DIAGNOSTIC_TITLE = /hz|channel|engine|preflight/i

function liveHealth(
  selectionOutcome: 'system-default' | 'requested-device' | 'fallback-default' | 'unavailable',
  inputSampleRate: number | null,
  inputChannelCount: number | null
) {
  return {
    requestedDevice: true,
    selectionOutcome,
    inputSampleRate,
    inputChannelCount,
    processingSampleRate: 16000 as const,
    trackState: selectionOutcome === 'unavailable' ? ('unavailable' as const) : ('connected' as const)
  }
}

/** True when no rendered title carries rate, channel, engine, or preflight wording. */
function chipTitleClean(html: string): boolean {
  const titles = [...html.matchAll(/\btitle="([^"]*)"/g)].map((match) => match[1] ?? '')
  return titles.every((title) => !DIAGNOSTIC_TITLE.test(title))
}

describe('Bar Heard-live chip capture degradation', () => {
  // Tony 2026-07-20: a whole meeting ran mic-only (Screen Recording off) behind a chip that said
  // "Heard live" — the chip must stop claiming a side it isn't capturing.
  const note =
    'System audio needs Screen Recording permission. Listening to microphone only; grant it in ' +
    'System Settings → Privacy & Security → Screen Recording, then restart Listen.'

  it('says Heard live only while nothing is degraded', () => {
    const html = renderToStaticMarkup(<Bar {...props({ listening: true })} />)
    expect(html).toContain('Heard live')
    expect(html).toContain('title="Hearing this meeting."')
    expect(html).not.toContain('Mic only')
  })

  it('flips to Mic only and keeps the permission note when the them side is missing', () => {
    const html = renderToStaticMarkup(
      <Bar
        {...props({
          listening: true,
          captureDegraded: { side: 'them', note, permission: true },
          captureHealth: liveHealth('requested-device', 48000, 2)
        })}
      />
    )
    expect(html).toContain('Mic only')
    expect(html).not.toContain('Heard live')
    expect(html).toContain(`title="${note.replaceAll('&', '&amp;')}"`)
    expect(html).toContain('then restart Listen')
    expect(chipTitleClean(html)).toBe(true)
  })

  it('flips to No mic when the mic side is missing', () => {
    const html = renderToStaticMarkup(
      <Bar
        {...props({
          listening: true,
          captureDegraded: {
            side: 'you',
            note: 'Microphone unavailable. Listening to system audio only.',
            permission: false
          }
        })}
      />
    )
    expect(html).toContain('No mic')
    expect(html).not.toContain('Heard live')
    expect(html).toContain('title="Microphone unavailable. Listening to system audio only."')
  })

  it('lets Paused win over the degraded state (an intentional pause is not a capture problem)', () => {
    const html = renderToStaticMarkup(
      <Bar {...props({ listening: true, paused: true, captureDegraded: { side: 'them', note, permission: true } })} />
    )
    expect(html).toContain('Paused')
    expect(html).not.toContain('Mic only')
  })

  it('shows bounded no-speech as a lower-priority cue and one status sentence', () => {
    const html = renderToStaticMarkup(
      <Bar
        {...props({
          listening: true,
          noSpeechWarning: true,
          captureHealth: liveHealth('fallback-default', 48000, 1)
        })}
      />
    )
    expect(html).toContain('No speech detected')
    expect(html).toContain('title="No speech detected yet."')
    expect(chipTitleClean(html)).toBe(true)
  })

  it('keeps degraded capture ahead of the no-speech cue', () => {
    const html = renderToStaticMarkup(
      <Bar
        {...props({
          listening: true,
          noSpeechWarning: true,
          captureDegraded: { side: 'them', note, permission: true }
        })}
      />
    )
    expect(html).toContain('Mic only')
    expect(html).not.toContain('No speech detected')
  })

  it('keeps unavailable capture ahead of the no-speech cue', () => {
    const html = renderToStaticMarkup(
      <Bar
        {...props({
          listening: true,
          noSpeechWarning: true,
          captureHealth: {
            requestedDevice: true,
            selectionOutcome: 'unavailable',
            inputSampleRate: null,
            inputChannelCount: null,
            processingSampleRate: 16000,
            trackState: 'unavailable'
          }
        })}
      />
    )
    expect(html).toContain('No mic')
    expect(html).toContain('title="No microphone is available."')
    expect(html).not.toContain('No speech detected')
    expect(chipTitleClean(html)).toBe(true)
  })

  it('refreshes the live chip across warning and late health transitions', () => {
    const base = props({ listening: true })
    const silent = renderToStaticMarkup(<Bar {...base} noSpeechWarning />)
    const admitted = renderToStaticMarkup(<Bar {...base} noSpeechWarning={false} />)
    const fallback = renderToStaticMarkup(
      <Bar
        {...base}
        captureHealth={{
          requestedDevice: true,
          selectionOutcome: 'fallback-default',
          inputSampleRate: 44100,
          inputChannelCount: 1,
          processingSampleRate: 16000,
          trackState: 'connected'
        }}
      />
    )
    expect(silent).toContain('No speech detected')
    expect(silent).toContain('title="No speech detected yet."')
    expect(admitted).toContain('Heard live')
    expect(admitted).toContain('title="Hearing this meeting."')
    expect(admitted).not.toContain('No speech detected')
    expect(fallback).toContain('Mic fallback')
    expect(fallback).toContain('title="Using the default microphone."')
    expect(chipTitleClean(fallback)).toBe(true)
    // The Node renderer cannot retain a hook instance between markup passes. Pin the useMemo dependency
    // contract directly so a real renderer re-render receives every transition above.
    expect(barSrc).toMatch(
      /props\.captureDegraded,\s*props\.captureHealth,\s*props\.noSpeechWarning,\s*props\.value/
    )
  })

  it('keeps the live chip to one sentence when health and the recognizer are both set', () => {
    const html = renderToStaticMarkup(
      <Bar
        {...props({
          listening: true,
          captureHealth: liveHealth('system-default', Number.NaN, 0),
          recognizerStatus: {
            engine: 'whisper',
            model: 'whisper-base',
            languageMode: 'explicit',
            language: 'French',
            requestedLanguage: 'French'
          }
        })}
      />
    )
    expect(html).toContain('Heard live')
    expect(html).toContain('title="Hearing this meeting."')
    expect(html).not.toContain('whisper-base')
    expect(html).not.toContain('whisper-large-v3-turbo')
    expect(html).not.toContain('Transcription:')
    expect(html).not.toContain('French')
    expect(html).not.toContain('16 kHz')
    expect(html).not.toContain('preflight')
    expect(chipTitleClean(html)).toBe(true)
  })

  it('uses the microphone sentence alone when capture is degraded', () => {
    const html = renderToStaticMarkup(
      <Bar
        {...props({
          listening: true,
          captureDegraded: { side: 'you', note: 'Microphone unavailable.', permission: false },
          captureHealth: liveHealth('unavailable', null, null)
        })}
      />
    )
    expect(html).toContain('title="Microphone unavailable."')
    expect(html).not.toContain('Transcription:')
    expect(chipTitleClean(html)).toBe(true)
  })

  it('keeps Windows and Mac silence notes without rate or engine wording', () => {
    const windows =
      'Not hearing the other side. Check the call volume and that the meeting is playing ' +
      'through your default output device.'
    const mac =
      "No audio from the other side yet. If they're speaking, check the call volume and that Screen Recording is on."
    const winHtml = renderToStaticMarkup(
      <Bar
        {...props({
          listening: true,
          captureDegraded: { side: 'them', note: windows, permission: false },
          captureHealth: liveHealth('system-default', 48000, 1)
        })}
      />
    )
    const macHtml = renderToStaticMarkup(
      <Bar
        {...props({
          listening: true,
          captureDegraded: { side: 'them', note: mac, permission: true },
          captureHealth: liveHealth('requested-device', 44100, 1)
        })}
      />
    )
    expect(winHtml).toContain(`title="${windows}"`)
    expect(macHtml).toContain(`title="${mac.replaceAll("'", '&#x27;')}"`)
    expect(chipTitleClean(winHtml)).toBe(true)
    expect(chipTitleClean(macHtml)).toBe(true)
  })

  it('replaces a diagnostic or blank note with the side sentence', () => {
    const notes = [
      'Input is 48000 Hz.',
      'Settings meter is preflight only.',
      'Two channels are open.',
      'The offline speech engine is not included in this install.',
      '',
      '   ',
      '\n\t',
      ' '.repeat(400),
      '<script>alert(1)</script>.',
      `${'A'.repeat(200)}<x>`
    ]
    for (const bad of notes) {
      const html = renderToStaticMarkup(
        <Bar
          {...props({
            listening: true,
            captureDegraded: { side: 'them', note: bad, permission: false },
            captureHealth: liveHealth('fallback-default', -1, Number.NaN)
          })}
        />
      )
      expect(html).toContain('title="Listening to the microphone only."')
      expect(chipTitleClean(html)).toBe(true)
    }
    const you = renderToStaticMarkup(
      <Bar
        {...props({
          listening: true,
          captureDegraded: { side: 'you', note: '   ', permission: false },
          captureHealth: liveHealth('unavailable', null, null)
        })}
      />
    )
    expect(you).toContain('title="No microphone is available."')
    expect(chipTitleClean(you)).toBe(true)
  })

  it('keeps a plain note past the old length cap', () => {
    const note = `${'A'.repeat(180)}.`
    expect(note).toHaveLength(181)
    const html = renderToStaticMarkup(
      <Bar
        {...props({
          listening: true,
          captureDegraded: { side: 'them', note, permission: false },
          captureHealth: liveHealth('requested-device', 48000, 1)
        })}
      />
    )
    expect(html).toContain(`title="${note}"`)
    expect(chipTitleClean(html)).toBe(true)
  })

  it('keeps a quoted cause as one sentence', () => {
    const html = renderToStaticMarkup(
      <Bar
        {...props({
          listening: true,
          captureDegraded: { side: 'you', note: 'Say "hello" & wait.', permission: false },
          captureHealth: liveHealth('requested-device', 16000, 8)
        })}
      />
    )
    expect(html).toContain('Say &quot;hello&quot; &amp; wait.')
    expect(chipTitleClean(html)).toBe(true)
  })
})

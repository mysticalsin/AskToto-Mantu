import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { overlayAllowsMinimize } from '@shared/overlay-chrome'
import { orbHostPaintsText } from '../lib/bar-pill-orb'
import { Bar, type BarProps } from './Bar'

const barSrc = readFileSync(join(__dirname, 'Bar.tsx'), 'utf8').replace(/\r\n/g, '\n')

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

describe('Bar expand control names what it can do', () => {
  it('says there is nothing to expand when the panel has no body', () => {
    const html = renderToStaticMarkup(<Bar {...props()} />)
    expect(html).toContain('aria-label="Nothing to expand yet"')
    expect(html).toContain('title="Nothing to expand yet"')
    expect(html).not.toContain('aria-label="Expand"')
  })

  it('says Expand only when there is a panel to open', () => {
    const closed = renderToStaticMarkup(<Bar {...props({ canTogglePanel: true, panelOpen: false })} />)
    const open = renderToStaticMarkup(<Bar {...props({ canTogglePanel: true, panelOpen: true })} />)
    expect(closed).toContain('aria-label="Expand"')
    expect(open).toContain('aria-label="Collapse"')
  })
})

describe('Bar minimize-to-circle is layout-gated', () => {
  it('shows the minimize control on bar and hides it on hide/island', () => {
    const bar = renderToStaticMarkup(<Bar {...props({ canMinimize: overlayAllowsMinimize('bar') })} />)
    const hide = renderToStaticMarkup(<Bar {...props({ canMinimize: overlayAllowsMinimize('hide') })} />)
    const island = renderToStaticMarkup(<Bar {...props({ canMinimize: overlayAllowsMinimize('island') })} />)
    expect(bar).toContain('Minimize to the orb')
    expect(hide).not.toContain('Minimize to the orb')
    expect(island).not.toContain('Minimize to the orb')
  })

  it('docks a solving thinking-orb at rest with no painted caption', () => {
    const html = renderToStaticMarkup(<Bar {...props({ canMinimize: overlayAllowsMinimize('bar') })} />)
    expect(html).toContain('data-bar-pill-orb')
    expect(html).toContain('data-orb-state="solving"')
    expect(html).toContain('data-orb-visible="41"')
    expect(html).toContain('data-orb-backing="128"')
    expect(orbHostPaintsText(html)).toBe(false)
    expect(html).not.toContain('Solving…')
  })

  it('uses the listening thinking-orb on the docked visible circle, not a second red disc', () => {
    const html = renderToStaticMarkup(
      <Bar {...props({ canMinimize: overlayAllowsMinimize('bar'), listening: true })} />
    )
    expect(html).toContain('data-bar-pill-orb')
    expect(html).toContain('data-orb-listening')
    expect(html).toContain('data-orb-state="listening"')
    expect(html).toContain('data-orb-visible="41"')
    expect(html).toContain('data-orb-backing="128"')
    expect(html).not.toContain('aw-orb__rec')
    expect(html).not.toContain('data-orb-mood="connecting"')
  })

  it('keeps the left Settings M a locked circle when Listen starts', () => {
    const idle = renderToStaticMarkup(<Bar {...props()} />)
    const listen = renderToStaticMarkup(<Bar {...props({ listening: true })} />)
    for (const html of [idle, listen]) {
      expect(html).toContain('data-bar-mark')
      expect(html).toContain('aw-bar-mark')
      expect(html).toContain('aw-bar-mark__disk')
      expect(html).toContain('rounded-full')
      expect(html).toMatch(/aria-label="Settings"/)
    }
    expect(listen).not.toContain('w-[100px]')
    expect(listen).toContain('data-bar-mark')
    expect(listen).toContain('data-bar-listen-timer')
    expect(listen).not.toContain('New meeting')
    const mark = listen.slice(listen.indexOf('data-bar-mark'), listen.indexOf('</button>', listen.indexOf('data-bar-mark')))
    expect(mark).not.toMatch(/rounded-\[10px\]/)
  })
})

describe('Bar listening toolbar does not stack New meeting on the timer', () => {
  it('hides New meeting while listening and keeps Transcript + timer + orb', () => {
    const listen = renderToStaticMarkup(<Bar {...props({ listening: true, canMinimize: true })} />)
    const idle = renderToStaticMarkup(<Bar {...props({ listening: false, canMinimize: true })} />)

    expect(listen).toContain('data-bar-listening="true"')
    expect(listen).toContain('data-bar-listen-timer')
    expect(listen).toContain('Transcript')
    expect(listen).toContain('data-bar-pill-orb')
    expect(listen).not.toContain('New meeting')
    expect(idle).toContain('History')
    expect(idle).not.toContain('data-bar-listen-timer')
  })
})

describe('Bar past deals control', () => {
  it('keeps past deals discoverable when Dust is not configured', () => {
    const html = renderToStaticMarkup(<Bar {...props({ spotlightReady: false })} />)

    expect(html).toContain('aria-label="Find similar past deals · Connect Dust in Settings → AI"')
  })

  it('uses the concise past deals label when Dust is ready', () => {
    const html = renderToStaticMarkup(<Bar {...props({ spotlightReady: true })} />)

    expect(html).toContain('aria-label="Find similar past deals"')
  })
})

describe('Bar deep thinking control', () => {
  it('deep thinking says the trade-off', () => {
    const on = renderToStaticMarkup(<Bar {...props({ thinkingOn: true })} />)
    const off = renderToStaticMarkup(<Bar {...props({ thinkingOn: false })} />)

    expect(on).toMatch(/aria-label="[^"]*slower, more careful answers"/)
    expect(off).toMatch(/aria-label="[^"]*quicker answers"/)
  })

  it('does not turn deep thinking on before an answer can use it', () => {
    const html = renderToStaticMarkup(<Bar {...props({ thinkingOn: true, askReadiness: 'dust' })} />)
    const tag = html.slice(html.indexOf('Deep thinking waits until you sign in to Dust'), html.indexOf('Deep thinking waits until you sign in to Dust') + 500)
    expect(tag.startsWith('Deep thinking waits until you sign in to Dust')).toBe(true)
    expect(tag).toContain('disabled')
    expect(html).toContain('data-blocked-control="Deep thinking waits until you sign in to Dust"')
    expect(tag).not.toContain('rainbow-ring')
  })
})

describe('Bar screen-freshness chip', () => {
  // The chip derives its age from capturedAt + Date.now() at render time (no fake-timer tick needed
  // for a static render) — vi.setSystemTime just pins "now" so elapsed is deterministic here.
  afterEach(() => {
    vi.useRealTimers()
  })

  it('is visible under 60s', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    const html = renderToStaticMarkup(<Bar {...props({ screenCapturedAt: 1_000_000 - 59_000 })} />)

    expect(html).toContain('Seen 59s ago')
  })

  it('is gone once the capture is older than 60s', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    const html = renderToStaticMarkup(<Bar {...props({ screenCapturedAt: 1_000_000 - 61_000 })} />)

    expect(html).not.toContain('Seen')
  })

  it('returns the instant a fresh capture lands', () => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    const stale = renderToStaticMarkup(<Bar {...props({ screenCapturedAt: 1_000_000 - 61_000 })} />)
    expect(stale).not.toContain('Seen')

    const fresh = renderToStaticMarkup(<Bar {...props({ screenCapturedAt: 1_000_000 })} />)
    expect(fresh).toContain('Seen now')
  })
})

describe('Bar Heard-live chip capture degradation', () => {
  // Tony 2026-07-20: a whole meeting ran mic-only (Screen Recording off) behind a chip that said
  // "Heard live" — the chip must stop claiming a side it isn't capturing.
  const note =
    'System audio needs Screen Recording permission. Listening to microphone only; grant it in System Settings → Privacy & Security → Screen Recording, then restart Listen.'

  it('says Heard live only while nothing is degraded', () => {
    const html = renderToStaticMarkup(<Bar {...props({ listening: true })} />)
    expect(html).toContain('Heard live')
    expect(html).not.toContain('Mic only')
  })

  it('flips to Mic only with the full cause as tooltip when the them side is missing', () => {
    const html = renderToStaticMarkup(
      <Bar {...props({ listening: true, captureDegraded: { side: 'them', note, permission: true } })} />
    )
    expect(html).toContain('Mic only')
    expect(html).not.toContain('Heard live')
    expect(html).toContain('Screen Recording permission')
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
  })

  it('lets Paused win over the degraded state (an intentional pause is not a capture problem)', () => {
    const html = renderToStaticMarkup(
      <Bar {...props({ listening: true, paused: true, captureDegraded: { side: 'them', note, permission: true } })} />
    )
    expect(html).toContain('Paused')
    expect(html).not.toContain('Mic only')
  })

  it('shows bounded no-speech as a lower-priority cue and retains the real capture format in the tooltip', () => {
    const html = renderToStaticMarkup(
      <Bar
        {...props({
          listening: true,
          noSpeechWarning: true,
          captureHealth: {
            requestedDevice: true,
            selectionOutcome: 'fallback-default',
            inputSampleRate: 48000,
            inputChannelCount: 1,
            processingSampleRate: 16000,
            trackState: 'connected'
          }
        })}
      />
    )
    expect(html).toContain('No speech detected')
    expect(html).toContain('input 48000 Hz, 1 channel(s) → 16 kHz processing')
    expect(html).toContain('Settings meter is preflight only')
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
    expect(html).not.toContain('No speech detected')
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
    expect(admitted).toContain('Heard live')
    expect(admitted).not.toContain('No speech detected')
    expect(fallback).toContain('Mic fallback')
    expect(fallback).toContain('input 44100 Hz, 1 channel(s) → 16 kHz processing')
    // The Node renderer cannot retain a hook instance between markup passes. Pin the useMemo dependency
    // contract directly so a real renderer re-render receives every transition above.
    expect(barSrc).toMatch(
      /props\.captureDegraded,\s*props\.captureHealth,\s*props\.noSpeechWarning,\s*props\.recognizerStatus,\s*props\.value/
    )
  })

  it('names the actual compact Whisper base model and language mode in live status', () => {
    const html = renderToStaticMarkup(
      <Bar
        {...props({
          listening: true,
          recognizerStatus: {
            engine: 'whisper',
            model: 'whisper-base',
            languageMode: 'detecting',
            language: null,
            requestedLanguage: null
          }
        })}
      />
    )
    expect(html).toContain('Transcription: whisper-base; language detecting.')
    expect(html).not.toContain('whisper-large-v3-turbo')
  })

  it('keeps safe recognizer details in the degraded capture tooltip', () => {
    const html = renderToStaticMarkup(
      <Bar
        {...props({
          listening: true,
          captureDegraded: { side: 'you', note: 'Microphone unavailable.', permission: false },
          recognizerStatus: {
            engine: 'whisper',
            model: 'whisper-base',
            languageMode: 'detecting',
            language: null,
            requestedLanguage: null
          }
        })}
      />
    )
    expect(html).toContain('Microphone unavailable. Transcription: whisper-base; language detecting.')
  })
})

// MQA-036 (docs/qa/BUG-LEDGER.md): the eye button toggles `contentProtection` — whether OTHER people can
// see the Métis overlay in a screen share — but it was labelled "Private view", which is the name of a
// DIFFERENT setting (`privateView`, whether Métis can see YOUR screen), and its tooltip reported the
// inverse state. A user mid-screen-share clicked it believing it hid something and instead revealed the
// overlay to the whole call. The label must describe what the button actually does.
describe('Bar screen-share visibility control (MQA-036)', () => {
  it('never labels the contentProtection button with the other setting name "Private view"', () => {
    const hidden = renderToStaticMarkup(<Bar {...props({ stealth: true })} />)
    const visible = renderToStaticMarkup(<Bar {...props({ stealth: false })} />)
    const locked = renderToStaticMarkup(<Bar {...props({ stealth: true, stealthLocked: true })} />)

    for (const html of [hidden, visible, locked]) {
      expect(html.toLowerCase()).not.toContain('private view')
    }
  })

  it('states the CURRENT state and what clicking will do, in both directions', () => {
    const hidden = renderToStaticMarkup(<Bar {...props({ stealth: true })} />)
    expect(hidden).toContain('Hidden from screen share')
    expect(hidden).toContain('Click to make Métis visible')

    const visible = renderToStaticMarkup(<Bar {...props({ stealth: false })} />)
    expect(visible).toContain('Visible in screen share')
    expect(visible).toContain('Click to hide Métis')
  })
})

// t1171u — the eye next to the rainbow defaults OFF. OFF leaves the bar in the screen share.
// ON is the opt-in that hides the bar (and onboarding, which shares this window) and paints the hide rainbow.
describe('Bar eye hide-from-share is opt-in (t1171u)', () => {
  it('leaves the eye off and skips the hide rainbow while the bar is in the share', () => {
    const html = renderToStaticMarkup(<Bar {...props({ stealth: false, busy: false })} />)
    expect(html).toContain('aria-pressed="false"')
    expect(html).toContain('Visible in screen share. Click to hide Métis.')
    expect(html).not.toContain('aw-hidden-rainbow')
  })

  it('does not offer a hide click where the window cannot leave a screen share', () => {
    const html = renderToStaticMarkup(<Bar {...props({ stealth: true, screenShareHideSupported: false })} />)
    expect(html).toContain('Hiding Métis from a screen share is not available on this computer.')
    expect(html).not.toContain('Click to hide Métis')
    expect(html).toContain('disabled')
    expect(html).toContain(
      'data-blocked-control="Hiding Métis from a screen share is not available on this computer."'
    )
    expect(html).not.toContain('aw-hidden-rainbow')
  })

  it('presses the eye on to hide the bar and paint the hide rainbow', () => {
    const html = renderToStaticMarkup(<Bar {...props({ stealth: true, busy: false })} />)
    expect(html).toContain('aria-pressed="true"')
    expect(html).toContain('Hidden from screen share. Click to make Métis visible.')
    expect(html).toContain('aw-hidden-rainbow')
  })
})

describe('Bar read-only input (onboarding demo)', () => {
  it('is truly read-only with aria-readonly when readOnlyInput is set', () => {
    const html = renderToStaticMarkup(<Bar {...props({ readOnlyInput: true })} />)
    const input = /<input[^>]*aria-label="Ask Métis anything"[^>]*>/.exec(html)?.[0] ?? ''
    expect(input).toMatch(/readonly=""/i)
    expect(input).toContain('aria-readonly="true"')
  })
  it('stays editable by default', () => {
    const html = renderToStaticMarkup(<Bar {...props()} />)
    const input = /<input[^>]*aria-label="Ask Métis anything"[^>]*>/.exec(html)?.[0] ?? ''
    expect(input).not.toMatch(/readonly/i)
    expect(input).not.toContain('aria-readonly')
  })
  it('the onboarding demo sets it', () => {
    const demo = readFileSync(join(__dirname, 'OnboardingDemoScene.tsx'), 'utf8')
    expect(demo).toMatch(/readOnlyInput/)
  })
})

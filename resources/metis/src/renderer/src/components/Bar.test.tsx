import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { overlayAllowsMinimize } from '@shared/overlay-chrome'
import { orbHostPaintsText } from '../lib/bar-pill-orb'
import { Bar, type BarProps } from './Bar'
import { moreMenuItems } from './MoreMenu'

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
    expect(listen).not.toMatch(/data-bar-mark[\s\S]{0,500}rounded-\[10px\]/)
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
    // Feature 003: History moved into the labelled More menu, which is on the bar in both states.
    expect(idle).toContain('data-bar-more')
    expect(listen).toContain('data-bar-more')
    expect(idle).not.toContain('data-bar-history')
    expect(idle).not.toContain('data-bar-listen-timer')
  })
})

// Feature 003 US3: the bar keeps Capture screen and Listen; Spotlight Ref, Mode, Deep thinking and screen-share
// visibility are labelled items in More (their wording is pinned in more-menu.test.ts).
describe('Bar tools after feature 003', () => {
  it('shows Capture screen, Listen and More, and no other icon tools', () => {
    for (const spotlightReady of [false, true]) {
      const html = renderToStaticMarkup(<Bar {...props({ spotlightReady })} />)
      expect(html).toContain('aria-label="Capture screen')
      expect(html).toContain('aria-label="Start listening"')
      expect(html).toContain('data-bar-more')
      expect(html).not.toContain('Spotlight Ref')
      expect(html).not.toContain('Deep thinking')
      expect(html).not.toContain('screen share.')
    }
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
    // Feature 003 FR-009: the tooltip says which microphone in words; no sample rates or channels.
    expect(html).toContain('so Métis uses your default one.')
    expect(html).not.toMatch(/\bHz\b|channel\(s\)|preflight/)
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
    expect(fallback).toContain('so Métis uses your default one.')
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
    // Feature 003 FR-009: plain words; the model name stays out of the bar.
    expect(html).toContain('Transcribing, language detected automatically.')
    expect(html).not.toContain('whisper')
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
    expect(html).toContain('Microphone unavailable. Transcribing, language detected automatically.')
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

  it('states the CURRENT state in words, in both directions (now the More menu item, feature 003)', () => {
    const base = { mode: 'general' as const, thinkingOn: false, spotlightReady: true, stealthLocked: false, canOpenAgenda: true }
    const hidden = moreMenuItems({ ...base, stealth: true }).find((i) => i.id === 'share')
    expect(hidden).toMatchObject({ label: 'Show in screen share', value: 'Off', hint: 'Others on the call cannot see Métis' })
    const visible = moreMenuItems({ ...base, stealth: false }).find((i) => i.id === 'share')
    expect(visible).toMatchObject({ value: 'On', hint: 'Others on the call can see Métis' })
  })
})

// Feature 003 (UI pass 2026-11-20): the two bar tools say what they do when idle; the listening row stays icon-only.
describe('Bar tool labels', () => {
  it('idle: Capture and Listen carry visible labels', () => {
    const html = renderToStaticMarkup(<Bar {...props({ listening: false })} />)
    expect(html).toContain('<span data-bar-tool-label="true">Capture</span>')
    expect(html).toContain('<span data-bar-tool-label="true">Listen</span>')
  })
  it('listening: no tool labels, so the timer, Pause, Stop and Transcript keep their room', () => {
    const html = renderToStaticMarkup(<Bar {...props({ listening: true })} />)
    expect(html).not.toContain('data-bar-tool-label')
  })
})

// t1171u — the eye next to the rainbow defaults OFF. OFF leaves the bar in the screen share.
// ON is the opt-in that hides the bar (and onboarding, which shares this window) and paints the hide rainbow.
describe('Bar eye hide-from-share is opt-in (t1171u)', () => {
  const menu = {
    mode: 'general' as const,
    thinkingOn: false,
    spotlightReady: true,
    stealthLocked: false,
    canOpenAgenda: true
  }

  it('leaves the hide rainbow off while the bar stays in the share', () => {
    const html = renderToStaticMarkup(<Bar {...props({ stealth: false, busy: false })} />)
    expect(html).not.toContain('aw-hidden-rainbow')
    expect(html).not.toContain('aria-pressed')
    const share = moreMenuItems({ ...menu, stealth: false }).find((item) => item.id === 'share')
    expect(share?.value).toBe('On')
  })

  it('paints the hide rainbow when the bar is hidden from the share', () => {
    const html = renderToStaticMarkup(<Bar {...props({ stealth: true, busy: false })} />)
    expect(html).toContain('aw-hidden-rainbow')
    expect(html).not.toContain('aria-pressed')
    const share = moreMenuItems({ ...menu, stealth: true }).find((item) => item.id === 'share')
    expect(share?.value).toBe('Off')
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

import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { overlayAllowsMinimize } from '@shared/overlay-chrome'
import { orbHostPaintsText } from '../lib/bar-pill-orb'
import { Bar, type BarProps } from './Bar'
import { QuickActions } from './QuickActions'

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
    // The bookmark used to reuse data-bar-mark, so this window matched its rounded rect and a hover
    // preloaded Settings. One mark: the locked M. The moment control has its own hook.
    expect(listen.match(/data-bar-mark/g)).toHaveLength(1)
    expect(listen).toContain('data-bar-moment')
    for (const html of [idle, listen]) {
      const mark = html.match(/<button\b[^>]*aria-label="Settings"[^>]*>[\s\S]*?<\/button>/)
      expect(mark?.[0]).toContain('aw-bar-mark')
      expect(mark?.[0]).toContain('rounded-full')
      expect(mark?.[0]).not.toContain('rounded-[10px]')
      expect(mark?.[0]).not.toContain('w-[100px]')
    }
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
    for (const spotlightReady of [false, undefined] as const) {
      const html = renderToStaticMarkup(<Bar {...props({ spotlightReady })} />)

      expect(html).toContain('aria-label="Find similar past deals"')
      expect(html).toContain('Find similar past deals: Connect Dust')
      expect(html).not.toContain('aria-label="Find similar past deals: Connect Dust"')
      expect(html).not.toContain('aria-label="Find similar past deals · Connect Dust in Settings"')
      expect(html).not.toContain('Connect Dust in Settings')
    }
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

const END_ARIA = 'aria-label="End meeting &amp; get summary"'
const STOP_ARIA = 'aria-label="Stop meeting"'
const STOP_TITLE = 'title="Stop meeting"'

function busyStopMarkup(source: string): string {
  const start = source.indexOf('{props.busy ? (')
  const end = source.indexOf(') : (', start)
  return source.slice(start, end)
}

function ariaLabels(html: string): string[] {
  return [...html.matchAll(/aria-label="([^"]*)"/g)].map((match) => match[1])
}

describe('Bar live meeting controls have one Stop meeting label and one pause pair', () => {
  it('names one Stop meeting control and the shared pause pair', () => {
    const listening = renderToStaticMarkup(<Bar {...props({ listening: true, paused: false, busy: false })} />)
    const paused = renderToStaticMarkup(<Bar {...props({ listening: true, paused: true, busy: false })} />)
    const idle = renderToStaticMarkup(<Bar {...props({ listening: false, paused: true, busy: false })} />)

    expect(listening.split(STOP_ARIA).length - 1).toBe(1)
    expect(listening.split(STOP_TITLE).length - 1).toBe(1)
    expect(listening.match(new RegExp(END_ARIA, 'g'))).toBeNull()
    expect(listening).toContain('aria-label="Pause meeting"')
    expect(listening).toContain('title="Pause meeting"')
    expect(paused.split(STOP_ARIA).length - 1).toBe(1)
    expect(paused).toContain('aria-label="Resume meeting"')
    expect(paused).toContain('title="Resume meeting"')
    expect(idle.match(new RegExp(STOP_ARIA, 'g'))).toBeNull()
    expect(idle.match(new RegExp(END_ARIA, 'g'))).toBeNull()
    expect(idle).not.toContain('Pause meeting')
    expect(idle).not.toContain('Resume meeting')
    expect(idle).toContain('History')
    expect(idle).not.toContain('Open History')
    expect(idle).not.toContain('Open full history')
    for (const html of [listening, paused, idle]) {
      expect(html).not.toContain('Pause recording')
      expect(html).not.toContain('Resume recording')
      expect(html).not.toContain('Stop and end meeting')
      expect(html).not.toContain('Stop &amp; end meeting')
    }
    expect(listening).toContain('Stop meeting')
    expect(paused).toContain('Stop meeting')
    expect(idle).not.toContain('Stop meeting')
    expect(barSrc).not.toContain('END_MEETING_LABEL')
    expect(barSrc).toContain('aria-label="Stop meeting"')
    expect(barSrc).toContain('PAUSE_MEETING_LABEL')
    expect(barSrc).toContain('RESUME_MEETING_LABEL')
    expect(barSrc).toContain('HISTORY_LABEL')
    expect(barSrc).not.toContain("'End meeting & get summary'")
    expect(barSrc).not.toContain("'Pause meeting'")
    expect(barSrc).not.toContain("'Resume meeting'")
    expect(barSrc).not.toContain('Pause recording')
    expect(barSrc).not.toContain('Resume recording')
    expect(barSrc).not.toContain('Stop and end meeting')
    expect(barSrc).not.toContain('Stop & end meeting')
  })

  it('cancels a streaming answer without ending the meeting', () => {
    const busy = busyStopMarkup(barSrc)
    expect(busy).toContain('aria-label="Stop"')
    expect(busy).toContain('title="Stop"')
    expect(busy).toContain('onClick={props.onStop}')
    expect(busy).not.toContain('onToggleListen')
    expect(busy).not.toContain('Stop and end meeting')
    expect(busy).not.toContain('Stop & end meeting')
    expect(busy).not.toContain('Stop meeting')

    for (const value of ['', '   ', 'x'.repeat(400)]) {
      const live = renderToStaticMarkup(<Bar {...props({ listening: true, busy: true, paused: false, value })} />)
      const held = renderToStaticMarkup(<Bar {...props({ listening: true, busy: true, paused: true, value })} />)
      const idle = renderToStaticMarkup(<Bar {...props({ listening: false, busy: true, value })} />)
      for (const html of [live, held]) {
        expect(html).toContain('aria-label="Stop"')
        expect(html).toContain('title="Stop"')
        expect(html).not.toContain('aria-label="Stop and end meeting"')
        expect(html).not.toContain('title="Stop &amp; end meeting"')
        expect(html.split(STOP_ARIA).length - 1).toBe(1)
        expect(html.split(STOP_TITLE).length - 1).toBe(1)
        expect(html.match(new RegExp(END_ARIA, 'g'))).toBeNull()
      }
      expect(live).toContain('aria-label="Pause meeting"')
      expect(held).toContain('aria-label="Resume meeting"')
      expect(idle).toContain('aria-label="Stop"')
      expect(idle.match(new RegExp(END_ARIA, 'g'))).toBeNull()
      expect(idle.match(new RegExp(STOP_ARIA, 'g'))).toBeNull()
      expect(idle).not.toContain('Pause meeting')
    }
  })

  it('points QA flows at the shared end label and History', () => {
    const qa = join(__dirname, '../../../../scripts/qa')
    const scenario = readFileSync(join(qa, 'sandbox-acceptance/scenario.mjs'), 'utf8')
    const stress = readFileSync(join(qa, 'sandbox-acceptance/stress.mjs'), 'utf8')
    const hide = readFileSync(join(qa, 'golden-flows/right-edge-hide-rows.mjs'), 'utf8')
    const onboard = readFileSync(join(qa, 'golden-flows/onboarding-flows.mjs'), 'utf8')
    const nav = readFileSync(join(qa, 'golden-flows/navigation-guard-rows.mjs'), 'utf8')

    expect(scenario).toContain("const END_MEETING_LABEL = 'End meeting & get summary'")
    expect(scenario).not.toContain('Stop and end meeting')
    expect(stress).toContain('button[aria-label="End meeting & get summary"]')
    expect(stress).not.toContain('Stop and end meeting')
    expect(hide).toContain("name: 'End meeting & get summary'")
    expect(hide).not.toContain("'Stop meeting'")
    expect(onboard).not.toContain('Open History')
    expect(nav).not.toContain("name: 'Open full history'")
    expect(nav).toContain("name: 'History'")
  })
})

describe('Bar has one Stop meeting control', () => {
  it('while listening, only that control is named Stop meeting and it calls onToggleListen', () => {
    const live = renderToStaticMarkup(<Bar {...props({ listening: true, busy: true })} />)
    expect(ariaLabels(live).filter((label) => label === 'Stop meeting')).toHaveLength(1)
    expect(live.match(/title="Stop meeting"/g)).toHaveLength(1)
    expect(ariaLabels(live).filter((label) => label === 'Stop')).toHaveLength(1)
    expect(live).not.toMatch(/End meeting|Stop & end|Stop and end/)
    expect(live).toMatch(/<span[^>]*data-bar-recording/)
    expect(live).not.toMatch(/<button[^>]*data-bar-recording/)
    expect(live.match(/aria-label="Recording"/g)).toHaveLength(1)
    expect(live).not.toContain('aria-label="Start listening"')
    expect(live).not.toContain('data-metis-meeting-start')

    const paused = renderToStaticMarkup(<Bar {...props({ listening: true, paused: true })} />)
    expect(ariaLabels(paused).filter((label) => label === 'Stop meeting')).toHaveLength(1)
    expect(paused).toContain('aria-label="Recording paused"')
    const pausedBusy = renderToStaticMarkup(
      <Bar {...props({ listening: true, paused: true, busy: true })} />
    )
    expect(ariaLabels(pausedBusy).filter((label) => label === 'Stop meeting')).toHaveLength(1)
    expect(ariaLabels(pausedBusy).filter((label) => label === 'Stop')).toHaveLength(1)
    expect(pausedBusy).toContain('aria-label="Resume meeting"')

    const idle = renderToStaticMarkup(<Bar {...props()} />)
    expect(ariaLabels(idle).filter((label) => label === 'Stop meeting')).toHaveLength(0)
    expect(idle).toContain('aria-label="Start listening"')
    expect(idle).toContain('data-metis-meeting-start')

    const idleBusy = renderToStaticMarkup(<Bar {...props({ listening: false, busy: true })} />)
    expect(ariaLabels(idleBusy).filter((label) => label === 'Stop meeting')).toHaveLength(0)
    expect(ariaLabels(idleBusy).filter((label) => label === 'Stop')).toHaveLength(1)

    const stopAt = barSrc.indexOf('aria-label="Stop meeting"')
    expect(stopAt).toBeGreaterThan(-1)
    expect(barSrc.slice(stopAt, stopAt + 220)).toMatch(/onClick=\{props\.onToggleListen\}/)
    expect(barSrc).toMatch(/title="Stop"\s+aria-label="Stop"\s+onClick=\{props\.onStop\}/)
    expect(barSrc).not.toMatch(/listening \? props\.onToggleListen : props\.onStop/)
  })
})

const CHIP_RULES: Record<string, string> = {
  flex: 'display:flex',
  'flex-col': 'flex-direction:column',
  'flex-wrap': 'flex-wrap:wrap',
  'items-center': 'align-items:center',
  'justify-center': 'justify-content:center',
  'w-full': 'width:100%',
  'min-w-0': 'min-width:0',
  'max-w-full': 'max-width:100%',
  'gap-1.5': 'gap:6px',
  'px-1': 'padding-left:4px;padding-right:4px',
  'px-3': 'padding-left:12px;padding-right:12px',
  'py-1.5': 'padding-top:6px;padding-bottom:6px'
}

function chipCss(html: string): string {
  const present = new Set(
    [...html.matchAll(/class="([^"]*)"/g)].flatMap((match) => match[1].split(/\s+/))
  )
  return Object.entries(CHIP_RULES)
    .filter(([name]) => present.has(name))
    .map(([name, body]) => `.${name.replace(/\./g, '\\.')}{${body}}`)
    .join('\n')
}

describe('Quick action chips stay inside a 360px card', () => {
  it('the chip row is constrained to the card width', () => {
    const html = renderToStaticMarkup(
      <QuickActions onAction={() => undefined} rainbowRing={false} providerReady />
    )
    const rows = [...html.matchAll(/<div class="([^"]*)"/g)].map((match) => match[1])
    const chipRow = rows.find((row) => row.includes('flex-wrap'))
    expect(chipRow?.split(/\s+/)).toEqual(
      expect.arrayContaining(['flex-wrap', 'w-full', 'min-w-0', 'max-w-full'])
    )
    const buttons = [...html.matchAll(/<button\b([^>]*)>/g)].map((match) => {
      return /class="([^"]*)"/.exec(match[1])?.[1] ?? ''
    })
    expect(buttons).toHaveLength(4)
    for (const button of buttons) expect(button.split(/\s+/)).toContain('max-w-full')
  })

  let browser: import('playwright').Browser | null = null

  afterAll(async () => {
    await browser?.close()
  })

  async function chipBoxes(providerReady: boolean): Promise<{ label: string | null; outside: boolean }[]> {
    const { chromium } = await import('playwright')
    if (!browser) {
      try {
        browser = await chromium.launch({ headless: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : ''
        if (!message.includes("Executable doesn't exist")) throw error
        browser = await chromium.launch({ channel: 'chrome', headless: true })
      }
    }
    const page = await browser.newPage({ viewport: { width: 360, height: 400 } })
    const chips = renderToStaticMarkup(
      <QuickActions onAction={() => undefined} rainbowRing={false} providerReady={providerReady} />
    )
    await page.setContent(
      `<!DOCTYPE html><html><head><style>
        * { box-sizing: border-box; }
        html, body { margin: 0; }
        [data-card] { width: 360px; overflow: hidden; }
        button { font: 600 12px/16px ui-sans-serif, system-ui, sans-serif; }
        svg { width: 13px; height: 13px; flex: none; }
        ${chipCss(chips)}
      </style></head><body><div data-card>${chips}</div></body></html>`,
      { waitUntil: 'domcontentloaded' }
    )
    const measured = await page.evaluate(() => {
      const card = document.querySelector('[data-card]')
      if (!card) throw new Error('missing card')
      const box = card.getBoundingClientRect()
      return [...card.querySelectorAll('button')].map((node) => {
        const rect = node.getBoundingClientRect()
        return {
          label: node.getAttribute('aria-label'),
          outside:
            rect.left < box.left - 0.5 ||
            rect.right > box.right + 0.5 ||
            rect.top < box.top - 0.5 ||
            rect.bottom > box.bottom + 0.5
        }
      })
    })
    await page.close()
    return measured
  }

  it('no chip lies outside the card', async () => {
    const measured = await chipBoxes(true)
    expect(measured.map((chip) => chip.label)).toEqual([
      'What to say next',
      'Fact-check',
      'Explain',
      'Summarize screen'
    ])
    expect(measured.filter((chip) => chip.outside)).toEqual([])
  }, 30_000)

  it('disabled chips stay inside the same card', async () => {
    const measured = await chipBoxes(false)
    expect(measured).toHaveLength(4)
    expect(measured.filter((chip) => chip.outside)).toEqual([])
  }, 30_000)
})

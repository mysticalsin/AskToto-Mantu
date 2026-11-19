import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { type BriefFact, composeBrief } from '@shared/live-coach/brief'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { initialCoachState, type CoachState } from '@shared/live-coach/engine'
import type { CaptureItem, CoachCue } from '@shared/live-coach/types'
import { NATIVE_WINDOW_MATRIX, surfacePolicy, UI_SURFACE_HOST } from '@shared/window-layering'
import type { LiveCoachApi } from '../../lib/live-coach/use-live-coach'
import { requiredContrast, textContrast } from '../../lib/right-edge/contrast'
import { elementsOf, textOf, type El } from '../../test-helpers/hook-runtime'
import { CoachBriefCard } from './CoachBriefCard'
import { CoachConsentGate } from './CoachConsentGate'
import { LiveCoachMount, type LiveCoachMountProps } from './LiveCoachMount'
import { LiveCoachPanel } from './LiveCoachPanel'

const cue: CoachCue = {
  id: 'pace:share:1',
  type: 'pace',
  key: 'pace:share:1',
  chip: 'Hand over',
  say: 'What is your take on this?',
  why: 'You are doing most of the talking.',
  createdAtMs: 0,
  evidenceT: null,
  priority: 40
}

function coachOf(over: Partial<CoachState> = {}, userPaused = false, consentNeeded = false): LiveCoachApi {
  return {
    state: { ...initialCoachState(), ...over },
    done: vi.fn(),
    notUseful: vi.fn(),
    togglePause: vi.fn(),
    userPaused,
    consentNeeded,
    answerConsent: vi.fn()
  }
}
const withCue = (): Partial<CoachState> => ({ arbiter: { ...initialCoachState().arbiter, visible: cue } })

function propsOf(over: Partial<LiveCoachMountProps> = {}): LiveCoachMountProps {
  return {
    coach: coachOf(),
    listening: true,
    stopping: false,
    placement: 'right',
    minimized: false,
    contentProtection: true,
    onOpenPrivacySettings: vi.fn(),
    ...over
  }
}
const html = (over: Partial<LiveCoachMountProps> = {}): string =>
  renderToStaticMarkup(createElement(LiveCoachMount, propsOf(over)))
const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1
const buttonsOf = (over: Partial<LiveCoachMountProps> = {}): El[] =>
  elementsOf(LiveCoachMount(propsOf(over))).filter((e) => e.type === 'button')

describe('LiveCoachMount consent gate', () => {
  const gate = (over: Partial<LiveCoachMountProps> = {}): LiveCoachMountProps =>
    propsOf({ coach: coachOf({ status: 'on', ...withCue() }, false, true), ...over })

  it('shows only the question and two buttons while there is no answer, even with a cue waiting', () => {
    const out = renderToStaticMarkup(createElement(LiveCoachMount, gate()))
    expect(count(out, '<button')).toBe(2)
    expect(out).not.toContain(cue.say)
    expect(out).not.toContain('Pause cues')
    expect(out).not.toContain('Only you can see this.')
  })

  it('Accept and Refuse are the same element type with the same classes, and neither is primary', () => {
    const [accept, refuse] = elementsOf(CoachConsentGate({ onAccept: vi.fn(), onRefuse: vi.fn() })).filter(
      (e) => e.type === 'button'
    )
    expect(accept.type).toBe(refuse.type)
    expect(accept.props.className).toBe(refuse.props.className)
    expect(textOf(accept)).toBe('Accept')
    expect(textOf(refuse)).toBe('Refuse')
    expect(accept.props.className).not.toMatch(/primary|accent/)
  })

  it('accepting and refusing answer the coach', () => {
    const props = gate()
    const shown = LiveCoachMount(props) as unknown as El
    shown.props.onAccept()
    shown.props.onRefuse()
    expect(props.coach.answerConsent).toHaveBeenNthCalledWith(1, true)
    expect(props.coach.answerConsent).toHaveBeenNthCalledWith(2, false)
  })

  it('renders nothing when not listening, stopping or minimized, even while the answer is missing', () => {
    expect(renderToStaticMarkup(createElement(LiveCoachMount, gate({ listening: false })))).toBe('')
    expect(renderToStaticMarkup(createElement(LiveCoachMount, gate({ stopping: true })))).toBe('')
    expect(renderToStaticMarkup(createElement(LiveCoachMount, gate({ minimized: true })))).toBe('')
  })
})

describe('LiveCoachMount harness meeting', () => {
  const harnessCoach = (consentNeeded: boolean): LiveCoachApi => ({
    ...coachOf({ status: 'on', ...withCue() }, false, consentNeeded),
    harness: true
  })

  it('shows the consent gate for a harness meeting although nothing is listening', () => {
    const out = html({ listening: false, coach: harnessCoach(true) })
    expect(count(out, '<button')).toBe(2)
    expect(out).toContain('Accept')
  })

  it('shows the coach for an accepted harness meeting, and still nothing once stop starts', () => {
    expect(html({ listening: false, coach: harnessCoach(false) })).toContain(cue.say)
    expect(html({ listening: false, stopping: true, coach: harnessCoach(false) })).toBe('')
  })
})

describe('LiveCoachMount visibility', () => {
  it('renders nothing when not listening', () => {
    expect(html({ listening: false })).toBe('')
  })

  it('renders nothing as soon as stop starts, even while listening is still true', () => {
    expect(html({ listening: true, stopping: true })).toBe('')
    expect(html({ listening: true, stopping: true, placement: 'top' })).toBe('')
  })

  it('renders nothing when the coach is off', () => {
    expect(html({ coach: coachOf({ status: 'off' }) })).toBe('')
  })

  it('renders nothing while the overlay is minimized', () => {
    expect(html({ minimized: true })).toBe('')
  })
})

describe('LiveCoachMount cue and states', () => {
  it('shows exactly one cue card with the say line', () => {
    const out = html({ coach: coachOf(withCue()) })
    expect(count(out, 'data-cue-card')).toBe(1)
    expect(count(out, cue.say)).toBe(1)
  })

  it('wires the card buttons to the coach', () => {
    const coach = coachOf(withCue())
    const panel = elementsOf(LiveCoachMount(propsOf({ coach }))).find((e) => e.type === LiveCoachPanel)
    expect(panel).toBeDefined()
    expect(panel!.props.onDone).toBe(coach.done)
    expect(panel!.props.onNotUseful).toBe(coach.notUseful)
    panel!.props.onDone()
    panel!.props.onNotUseful()
    expect(coach.done).toHaveBeenCalledTimes(1)
    expect(coach.notUseful).toHaveBeenCalledTimes(1)
  })

  it('top: with a cue the card is not shown, and the say line is on the strip once', () => {
    const out = html({ coach: coachOf(withCue()), placement: 'top' })
    expect(out).not.toContain('data-cue-card')
    expect(count(out, cue.say)).toBe(1)
  })

  it('says the transcript is unavailable and shows no cue card even when a cue is set', () => {
    const out = html({ coach: coachOf({ ...withCue(), status: 'paused-transcript' }) })
    expect(out).toContain('Coach paused: transcript unavailable.')
    expect(out).not.toContain('data-cue-card')
    expect(out).not.toContain(cue.say)
  })

  it('says the transcript is unavailable once and does not claim to be listening', () => {
    for (const placement of ['right', 'top'] as const) {
      const out = html({ coach: coachOf({ status: 'paused-transcript' }), placement })
      expect(count(out, 'Coach paused: transcript unavailable.'), placement).toBe(1)
      expect(out, placement).not.toContain('I will speak up')
    }
  })

  it('does not claim to be listening while paused by the user or by quiet mode', () => {
    for (const status of ['paused-user', 'paused-quiet'] as const) {
      for (const placement of ['right', 'top'] as const) {
        expect(html({ coach: coachOf({ status }), placement }), `${status} ${placement}`).not.toContain(
          'I will speak up'
        )
      }
    }
  })

  it('says why cues are held in quiet mode', () => {
    const out = html({ coach: coachOf({ ...withCue(), status: 'paused-quiet' }) })
    expect(out).toContain('Cues are held while Quiet mode is on.')
    expect(out).not.toContain('data-cue-card')
  })

  it('shows Cues paused and a Resume button when the user paused', () => {
    const coach = coachOf({ status: 'paused-user' }, true)
    const out = html({ coach })
    expect(out).toContain('Cues paused.')
    expect(out).not.toContain('Pause cues')
    const resume = buttonsOf({ coach }).find((b) => textOf(b).trim() === 'Resume')
    expect(resume).toBeDefined()
    resume!.props.onClick()
    expect(coach.togglePause).toHaveBeenCalledTimes(1)
  })

  it('offers an obvious Pause cues button while the coach is on', () => {
    const coach = coachOf()
    const pause = buttonsOf({ coach }).find((b) => textOf(b).trim() === 'Pause cues')
    expect(pause).toBeDefined()
    pause!.props.onClick()
    expect(coach.togglePause).toHaveBeenCalledTimes(1)
  })

  it('shows the idle line when on with no cue', () => {
    expect(html()).toContain('Listening. I will speak up only when it helps.')
    expect(html({ placement: 'top' })).toContain('Listening. I will speak up only when it helps.')
  })
})

describe('LiveCoachMount placement', () => {
  it('top: one strip, no panel, collapsed', () => {
    const out = html({ placement: 'top' })
    expect(count(out, 'data-live-coach-strip')).toBe(1)
    expect(out).not.toContain('data-live-coach-panel')
    expect(out).toContain('aria-expanded="false"')
    expect(out).not.toContain('data-checklist-row')
  })

  it('right: one panel, no strip, and none of the instruments', () => {
    const captures: CaptureItem[] = [{ kind: 'commitment', text: 'send the deck', t: 1, by: 'you', source: 'local' }]
    const out = html({ coach: coachOf({ youShare: 0.4, captures }) })
    expect(count(out, 'data-live-coach-panel')).toBe(1)
    expect(out).not.toContain('data-live-coach-strip')
    expect(out).not.toContain('data-checklist-row')
    expect(out).not.toContain('40% you')
    expect(out).not.toContain('send the deck')
  })
})

describe('LiveCoachMount privacy line', () => {
  it('says only you can see it while content protection is on', () => {
    const out = html({ contentProtection: true })
    expect(out).toContain('Only you can see this.')
    expect(out).not.toContain('Hide it')
  })

  it('warns and offers Hide it when content protection is off', () => {
    const onOpenPrivacySettings = vi.fn()
    const over = { contentProtection: false, onOpenPrivacySettings }
    const out = html(over)
    expect(out).toContain('Others can see this if you share your screen.')
    expect(out).not.toContain('Only you can see this.')
    const hide = buttonsOf(over).find((b) => textOf(b).trim() === 'Hide it')
    expect(hide).toBeDefined()
    hide!.props.onClick()
    expect(onOpenPrivacySettings).toHaveBeenCalledTimes(1)
  })
})

describe('LiveCoachMount privacy and access rules', () => {
  const STATUSES = ['on', 'paused-transcript', 'paused-quiet', 'paused-user'] as const
  const STATUS_TEXT: Record<(typeof STATUSES)[number], string> = {
    on: LIVE_COACH_COPY.settings.title,
    'paused-transcript': LIVE_COACH_COPY.paused.transcript,
    'paused-quiet': LIVE_COACH_COPY.paused.quiet,
    'paused-user': LIVE_COACH_COPY.paused.user
  }
  const ICON_NAME: Record<(typeof STATUSES)[number], string> = {
    on: 'Listening',
    'paused-transcript': 'Transcript unavailable',
    'paused-quiet': 'Quiet mode',
    'paused-user': 'Paused'
  }

  it('renders the privacy row whenever the coach section renders, in every state and placement', () => {
    for (const status of STATUSES) {
      for (const placement of ['right', 'top'] as const) {
        for (const withCard of [false, true]) {
          const coach = coachOf({ status, ...(withCard ? withCue() : {}) })
          expect(html({ coach, placement }), `${status} ${placement}`).toContain(LIVE_COACH_COPY.lock)
          const open = html({ coach, placement, contentProtection: false })
          expect(open, `${status} ${placement} open`).toContain(LIVE_COACH_COPY.unprotected.text)
          expect(open).toContain(LIVE_COACH_COPY.unprotected.button)
        }
      }
    }
  })

  it('puts the coach in the overlay window, which hides from capture whenever the setting is on', () => {
    const overlay = NATIVE_WINDOW_MATRIX.find((w) => w.id === 'overlay')
    expect(overlay?.composited).toBe(true)
    expect(overlay?.contentProtection).toBe('follows-setting')
    expect(overlay?.appearsInCaptureWhenProtected).toBe(false)
  })

  it('actually draws the coach panel and strip, in the surfaces the overlay window hosts', () => {
    const panel = html({ coach: coachOf(), placement: 'right' })
    expect(count(panel, 'data-live-coach-panel')).toBe(1)
    const strip = html({ coach: coachOf(), placement: 'top' })
    expect(count(strip, 'data-live-coach-strip')).toBe(1)
    // The panel lives in the right-edge column and the strip on the bar: both are the overlay window's own.
    for (const [surface, drawn] of [
      ['right-edge-sidecar', panel],
      ['overlay-bar', strip]
    ] as const) {
      expect(drawn, surface).toContain(LIVE_COACH_COPY.lock)
      expect(UI_SURFACE_HOST[surface], surface).toBe('overlay')
      expect(surfacePolicy(surface), surface).toMatchObject({
        id: 'overlay',
        contentProtection: 'follows-setting',
        appearsInCaptureWhenProtected: false
      })
    }
  })

  it('gives every status an icon with a text name as well as words, so none is colour alone', () => {
    for (const status of STATUSES) {
      const out = html({ coach: coachOf({ status }) })
      expect(out, status).toMatch(new RegExp(`<svg[^>]*aria-label="${ICON_NAME[status]}"`))
      expect(out, status).toMatch(/<svg[^>]*role="img"/)
      expect(out, status).toContain(`>${STATUS_TEXT[status]}</span>`)
      expect(LIVE_COACH_COPY.statusIcon[status]).toBe(ICON_NAME[status])
    }
  })

  it('shows the listening indicator whenever the coach is on and capture runs', () => {
    for (const placement of ['right', 'top'] as const) {
      const out = html({ coach: coachOf({ status: 'on' }), placement, listening: true })
      expect(out, placement).toMatch(/<svg[^>]*aria-label="Listening"/)
    }
  })
})

describe('LiveCoachMount brief context in a call', () => {
  const fact = (text: string): BriefFact => ({ text, source: 'Acme kickoff', date: '2026-11-10' })
  const brief = composeBrief(
    {
      meetingKey: '1700000600000',
      company: 'Acme Corp',
      lastMeeting: fact('Acme kickoff'),
      commitments: [{ by: 'you', fact: fact('Send the pricing proposal') }],
      people: [{ name: 'Dana Reyes', role: 'VP Operations' }],
      objections: [fact('Worried the rollout will slow the support team')]
    },
    0
  )

  it('adds nothing beyond the cue, the next question and the follow-ups line', () => {
    const out = html({ coach: coachOf({ brief }) })
    expect(count(out, 'data-live-coach-panel')).toBe(1)
    expect(count(out, brief.questions[0])).toBe(1)
    for (const text of ['Acme Corp', 'Dana Reyes', 'VP Operations', 'rollout', 'Before the call', 'Questions to ask'])
      expect(out, text).not.toContain(text)
  })

  it('shows the context line only through the one cue card', () => {
    const context: CoachCue = {
      ...cue,
      id: 'context:0',
      key: 'context:0',
      chip: LIVE_COACH_COPY.context.chip,
      say: LIVE_COACH_COPY.context.you.say,
      why: 'Still open from last time: Send the pricing proposal'
    }
    const out = html({ coach: coachOf({ brief, arbiter: { ...initialCoachState().arbiter, visible: context } }) })
    expect(count(out, 'data-cue-card')).toBe(1)
    expect(count(out, context.say)).toBe(1)
    expect(count(out, 'Used it')).toBe(1)
    expect(count(out, 'Skip')).toBe(1)
  })
})

describe('LiveCoachMount model line', () => {
  const MODEL_OFF = 'AI checks are off right now. Pace and clarity cues still work.'

  it('says AI checks are off once a model check was tried and is not available', () => {
    expect(html({ coach: coachOf({ modelAttempted: true, modelAvailable: false }) })).toContain(MODEL_OFF)
  })

  it('says nothing before the first attempt', () => {
    expect(html({ coach: coachOf() })).not.toContain(MODEL_OFF)
  })

  it('says nothing while the model is available', () => {
    expect(html({ coach: coachOf({ modelAttempted: true, modelAvailable: true }) })).not.toContain(MODEL_OFF)
  })
})

describe('LiveCoachMount pre-call brief', () => {
  const idle = (over: Partial<LiveCoachMountProps> = {}, enabled = true): LiveCoachMountProps =>
    propsOf({ coach: { ...coachOf(), enabled }, listening: false, ...over })
  const hasBrief = (props: LiveCoachMountProps): boolean =>
    elementsOf(LiveCoachMount(props)).some((e) => e.type === CoachBriefCard)

  it('shows the brief card before a call, in the right-edge slot', () => {
    expect(hasBrief(idle())).toBe(true)
    expect(html(idle())).toContain('Pre-call brief')
  })

  it('never shows it while a call is live', () => {
    expect(hasBrief(idle({ listening: true }))).toBe(false)
    expect(html(idle({ listening: true }))).not.toContain('Pre-call brief')
  })

  it('never shows it during a QA harness call', () => {
    expect(hasBrief(idle({ coach: { ...coachOf(), enabled: true, harness: true } }))).toBe(false)
  })

  it('never shows it while a call is stopping', () => {
    expect(hasBrief(idle({ listening: true, stopping: true }))).toBe(false)
    expect(hasBrief(idle({ listening: false, stopping: true }))).toBe(false)
  })

  it('stays away when the coach is off, minimized, or docked at the top', () => {
    expect(hasBrief(idle({}, false))).toBe(false)
    expect(hasBrief(propsOf({ coach: coachOf(), listening: false }))).toBe(false)
    expect(hasBrief(idle({ minimized: true }))).toBe(false)
    expect(hasBrief(idle({ placement: 'top' }))).toBe(false)
  })

  it('does not change what a live call shows', () => {
    const live = html(propsOf({ coach: { ...coachOf({ status: 'on', ...withCue() }), enabled: true } }))
    expect(live).toContain(cue.say)
    expect(live).not.toContain('Pre-call brief')
  })
})

describe('LiveCoachMount paint', () => {
  it('puts the opaque coach surface on the section in both placements', () => {
    for (const placement of ['right', 'top'] as const) {
      const out = html({ placement, coach: coachOf(withCue()) })
      expect(out, placement).toMatch(/<section[^>]*class="[^"]*live-coach-surface/)
    }
  })

  it('puts the consent gate on the same opaque surface', () => {
    const out = html({ coach: coachOf({ status: 'on', ...withCue() }, false, true) })
    expect(out).toMatch(/<section[^>]*class="[^"]*live-coach-surface/)
  })

  it('keeps every ink the coach uses at AA contrast over both stops of the surface gradient', () => {
    // The stops are the --color-coach-surface-top and --color-coach-surface-bottom tokens; the inks are the
    // --color-ink, --color-ink-2 and --color-ink-3 tokens, for 11 to 14 px text at regular weight.
    const stops = [
      [0x15, 0x05, 0x2b],
      [0x0c, 0x03, 0x19]
    ] as const
    const inks = [
      [255, 255, 255, 1],
      [255, 255, 255, 0.86],
      [255, 255, 255, 0.74]
    ] as const
    const need = requiredContrast({ fontSizePx: 11, fontWeight: 400 })
    for (const stop of stops) for (const ink of inks) expect(textContrast(ink, [], stop)).toBeGreaterThanOrEqual(need)
    expect(textContrast([255, 255, 255, 1], [], stops[0])).toBeGreaterThanOrEqual(7)
  })

  it('has no translucent white fill on the panel or the strip', () => {
    for (const placement of ['right', 'top'] as const) {
      expect(html({ placement, coach: coachOf(withCue()) }), placement).not.toContain('bg-white/[0.04]')
    }
  })
})

describe('LiveCoachMount talk share', () => {
  const brief = composeBrief(
    { meetingKey: '1', company: 'Acme Corp', lastMeeting: null, commitments: [], people: [], objections: [] },
    0
  )
  const text = (out: string): string => out.replace(/<[^>]*>/g, ' ')

  it('says only the microphone is heard when the far side is not, as one short line', () => {
    const out = html({ coach: coachOf({ farSideHeard: false }) })
    expect(out).toContain(LIVE_COACH_COPY.micOnly)
    expect(LIVE_COACH_COPY.micOnly).toBe('Only your microphone is heard.')
    expect(count(out, 'Only your microphone is heard.')).toBe(1)
  })

  it('does not say it when the far side is heard', () => {
    expect(html({ coach: coachOf({ farSideHeard: true }) })).not.toContain('Only your microphone is heard.')
  })

  it('shows the same single line in the top strip as in the right-edge panel', () => {
    for (const placement of ['right', 'top'] as const) {
      const mic = html({ placement, coach: coachOf({ farSideHeard: false }) })
      expect(count(mic, 'Only your microphone is heard.'), placement).toBe(1)
      expect(html({ placement, coach: coachOf({ farSideHeard: true }) }), placement).not.toContain(
        'Only your microphone is heard.'
      )
      const none = html({ placement, coach: { ...coachOf(), aiReady: false } })
      expect(count(none, 'No AI connected yet. Pace tips only.'), placement).toBe(1)
      expect(html({ placement, coach: { ...coachOf(), aiReady: true } }), placement).not.toContain('No AI connected')
    }
  })

  it('says no AI is connected in one short line', () => {
    expect(LIVE_COACH_COPY.noAi).toBe('No AI connected yet. Pace tips only.')
  })

  it('shows no percent, meter or progress bar in any state', () => {
    const states: Array<Partial<CoachState>> = [
      { farSideHeard: false },
      { farSideHeard: true, youShare: 0.8 },
      { farSideHeard: true, youShare: 0.4, brief },
      { ...withCue(), youShare: 0.9 },
      { modelAttempted: true, modelAvailable: false }
    ]
    for (const over of states) {
      const out = html({ coach: coachOf(over) })
      expect(text(out), JSON.stringify(Object.keys(over))).not.toContain('%')
      expect(out).not.toContain('role="meter"')
      expect(out).not.toContain('role="progressbar"')
    }
  })

  it('tells the panel whether any AI is ready', () => {
    const none = html({ coach: { ...coachOf(), aiReady: false } })
    expect(none).toContain(LIVE_COACH_COPY.noAi)
    expect(html({ coach: { ...coachOf(), aiReady: true } })).not.toContain(LIVE_COACH_COPY.noAi)
  })
})

describe('LiveCoachMount focus', () => {
  it('never takes focus or goes modal on its own', () => {
    const out = html({ coach: coachOf(withCue()) })
    expect(out).not.toMatch(/autofocus|aria-modal|role="dialog"/i)
  })
})

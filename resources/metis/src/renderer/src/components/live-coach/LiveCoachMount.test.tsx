import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { initialCoachState, type CoachState } from '@shared/live-coach/engine'
import type { CaptureItem, CoachCue } from '@shared/live-coach/types'
import type { LiveCoachApi } from '../../lib/live-coach/use-live-coach'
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

describe('LiveCoachMount focus', () => {
  it('never takes focus or goes modal on its own', () => {
    const out = html({ coach: coachOf(withCue()) })
    expect(out).not.toMatch(/autofocus|aria-modal|role="dialog"/i)
  })
})

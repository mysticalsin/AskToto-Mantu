import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { initialCoachState, type CoachState } from '@shared/live-coach/engine'
import type { CaptureItem, CoachCue } from '@shared/live-coach/types'
import type { LiveCoachApi } from '../../lib/live-coach/use-live-coach'
import { elementsOf, textOf, type El } from '../../test-helpers/hook-runtime'
import { LiveCoachMount, type LiveCoachMountProps } from './LiveCoachMount'

const cue: CoachCue = {
  id: 'pace:share:1',
  type: 'pace',
  key: 'pace:share:1',
  text: 'You are doing most of the talking. Hand over with a question.',
  createdAtMs: 0,
  evidenceT: null,
  priority: 40
}

function coachOf(over: Partial<CoachState> = {}, userPaused = false): LiveCoachApi {
  return {
    state: { ...initialCoachState(), ...over },
    done: vi.fn(),
    notUseful: vi.fn(),
    togglePause: vi.fn(),
    userPaused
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
  it('shows exactly one cue card with the cue text', () => {
    const out = html({ coach: coachOf(withCue()) })
    expect(count(out, 'data-cue-card')).toBe(1)
    expect(count(out, cue.text)).toBe(1)
  })

  it('wires the card buttons to the coach', () => {
    const coach = coachOf(withCue())
    const card = elementsOf(LiveCoachMount(propsOf({ coach }))).find((e) => (e.props as { cue?: unknown }).cue === cue)
    expect(card).toBeDefined()
    card!.props.onDone()
    card!.props.onNotUseful()
    expect(coach.done).toHaveBeenCalledTimes(1)
    expect(coach.notUseful).toHaveBeenCalledTimes(1)
  })

  it('says the transcript is unavailable and shows no cue card even when a cue is set', () => {
    const out = html({ coach: coachOf({ ...withCue(), status: 'paused-transcript' }) })
    expect(out).toContain('Coach paused: transcript unavailable.')
    expect(out).not.toContain('data-cue-card')
    expect(out).not.toContain(cue.text)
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

  it('right: the panel with seven checklist rows and no strip', () => {
    const out = html()
    expect(count(out, 'data-live-coach-panel')).toBe(1)
    expect(out).not.toContain('data-live-coach-strip')
    expect(out.match(/<li[^>]*data-checklist-row/g)?.length).toBe(7)
  })

  it('right: checklist rows are honest, unknown items carry no check mark', () => {
    const coach = coachOf({
      checklist: { ...initialCoachState().checklist, impact: 'done' }
    })
    const rows = html({ coach }).match(/<li[^>]*data-checklist-row[\s\S]*?<\/li>/g) ?? []
    const row = (label: string): string => rows.find((r) => r.includes(`aria-label="${label}`)) ?? ''
    expect(row('Context')).toContain('aria-label="Context: not checked yet"')
    expect(row('Context')).not.toContain('lucide-check')
    expect(row('Impact')).toContain('aria-label="Impact: done"')
    expect(row('Impact')).toContain('lucide-check')
    expect(row('Timeline')).toContain('aria-label="Timeline: not done yet"')
    expect(row('Timeline')).not.toContain('lucide-check')
  })

  it('right: shows the talk bar and the captured list', () => {
    const captures: CaptureItem[] = [{ kind: 'commitment', text: 'send the deck', t: 1, by: 'you', source: 'local' }]
    const out = html({ coach: coachOf({ youShare: 0.4, captures }) })
    expect(out).toContain('40% you')
    expect(out).toContain('send the deck')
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

describe('LiveCoachMount focus', () => {
  it('never takes focus or goes modal on its own', () => {
    const out = html({ coach: coachOf(withCue()) })
    expect(out).not.toMatch(/autofocus|aria-modal|role="dialog"/i)
  })
})

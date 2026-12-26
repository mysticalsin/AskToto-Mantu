import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IntelBrief } from '@shared/live-coach/company-intel'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { SIMULATOR_BUYER_LINE } from '@shared/live-coach/simulator'
import { mountComponent, textOf, type El } from '../../test-helpers/hook-runtime'
import { CoachSimulatorView } from './CoachSimulatorView'
import { CueCard } from './CueCard'

vi.mock('react', async (original) =>
  (await import('../../test-helpers/hook-runtime')).installHookRuntime(await original<typeof import('react')>())
)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('CoachSimulatorView', () => {
  it('starts on beat 0 with the Live preview badge, buyer transcript, and instant pricing reflex pill', async () => {
    const mounted = mountComponent(CoachSimulatorView, {})
    await mounted.settle()

    const root = mounted.tree() as El
    expect(root.props['data-coach-simulator']).toBe(true)
    expect(root.props['data-sim-phase']).toBe('running')
    expect(root.props['data-sim-beat']).toBe('reflex')

    const badge = mounted.one((n) => n.props['data-sim-badge'] !== undefined, 'live preview badge')
    expect(textOf(badge)).toContain(LIVE_COACH_COPY.tryCoach.badge)

    const reflex = mounted.one((n) => n.props['data-coach-reflex'] !== undefined, 'reflex pill')
    expect(reflex.props['data-reflex-kind']).toBe('pricing')
    expect(textOf(reflex)).toContain('Pricing pushback detected, framing counter')
    expect(mounted.text()).toContain(SIMULATOR_BUYER_LINE)
    expect(mounted.all().some((n) => n.type === CueCard)).toBe(false)

    mounted.unmount()
  })

  it('auto-advances smoothly through all 3 beats to done across 10 seconds', async () => {
    const onPin = vi.fn()
    const onAskDeeper = vi.fn()
    const mounted = mountComponent(CoachSimulatorView, { onPin, onAskDeeper })
    await mounted.settle()

    // Beat 0 -> Beat 1 at 1600ms (urgent objection CueCard)
    await vi.advanceTimersByTimeAsync(1_600)
    await mounted.settle()
    expect((mounted.tree() as El).props['data-sim-beat']).toBe('objection-cue')
    const cue1 = mounted.one((n) => n.type === CueCard, 'objection CueCard')
    expect(cue1.props.cue.type).toBe('objection')
    expect(cue1.props.cue.chip).toBe('Counter')
    expect(cue1.props.onPin).toBe(onPin)
    expect(cue1.props.onAskDeeper).toBe(onAskDeeper)

    // Beat 1 -> Beat 2 at +3900ms (5500ms total: verified media intel CueCard)
    await vi.advanceTimersByTimeAsync(3_900)
    await mounted.settle()
    expect((mounted.tree() as El).props['data-sim-beat']).toBe('intel-cue')
    expect(mounted.all().some((n) => n.props['data-coach-intel-cue'] !== undefined)).toBe(true)
    const cue2 = mounted.one((n) => n.type === CueCard, 'intel CueCard')
    expect(cue2.props.cue.type).toBe('context')
    expect(cue2.props.cue.key).toBe('intel:preview')
    expect(cue2.props.cue.chip).toBe('Media Intel')

    // Beat 2 -> done at +4500ms (10000ms total)
    await vi.advanceTimersByTimeAsync(4_500)
    await mounted.settle()
    expect((mounted.tree() as El).props['data-sim-phase']).toBe('done')
    expect(mounted.all().some((n) => n.props['data-sim-done'] !== undefined)).toBe(true)

    mounted.unmount()
  })

  it('supports manual Next beat, CueCard Used it / Skip, Replay, Prep a company, and Close', async () => {
    const onPrepCompany = vi.fn()
    const onClose = vi.fn()
    const brief: IntelBrief = {
      company: 'Airbus',
      generatedAtMs: 1_700_000_000_000,
      bullets: [
        {
          text: 'Airbus expands Toulouse digital delivery team.',
          tip: 'Connect to European cloud timeline.',
          sourceId: 'gdelt-news',
          sourceName: 'BBC',
          date: '2026-12-08',
          url: 'https://www.bbc.com/news/airbus'
        }
      ]
    }

    const mounted = mountComponent(CoachSimulatorView, { intelBrief: brief, onPrepCompany, onClose })
    await mounted.settle()

    // Manual Next beat moves reflex -> objection-cue
    const nextBtn = mounted.one((n) => n.type === 'button' && n.props['data-sim-next'] !== undefined, 'Next beat')
    nextBtn.props.onClick()
    await mounted.settle()
    expect((mounted.tree() as El).props['data-sim-beat']).toBe('objection-cue')

    // Interactive CueCard Used it advances objection-cue -> intel-cue
    const cue1 = mounted.one((n) => n.type === CueCard, 'CueCard beat 1')
    cue1.props.onDone()
    await mounted.settle()
    expect((mounted.tree() as El).props['data-sim-beat']).toBe('intel-cue')
    const cue2 = mounted.one((n) => n.type === CueCard, 'CueCard beat 2')
    expect(cue2.props.cue.citation).toBe('BBC, 8 Dec')
    expect(cue2.props.cue.say).toBe('Airbus expands Toulouse digital delivery team.')

    // Interactive CueCard Skip finishes preview
    cue2.props.onNotUseful()
    await mounted.settle()
    expect((mounted.tree() as El).props['data-sim-phase']).toBe('done')

    // Replay restarts cleanly from beat 0
    const replayBtn = mounted.one((n) => n.type === 'button' && n.props['data-sim-replay'] !== undefined, 'Replay')
    replayBtn.props.onClick()
    await mounted.settle()
    expect((mounted.tree() as El).props['data-sim-phase']).toBe('running')
    expect((mounted.tree() as El).props['data-sim-beat']).toBe('reflex')

    // Optional Prep a company and Close buttons invoke callbacks
    const prepBtn = mounted.one((n) => n.type === 'button' && n.props['data-sim-prep'] !== undefined, 'Prep')
    prepBtn.props.onClick()
    expect(onPrepCompany).toHaveBeenCalledTimes(1)

    const closeBtn = mounted.one((n) => n.type === 'button' && n.props['data-sim-close'] !== undefined, 'Close')
    closeBtn.props.onClick()
    expect(onClose).toHaveBeenCalledTimes(1)

    mounted.unmount()
  })

  it('uses concise single-row footer labels when compact is true', async () => {
    const mounted = mountComponent(CoachSimulatorView, { compact: true, onPrepCompany: vi.fn() })
    await mounted.settle()

    const nextBtn = mounted.one((n) => n.type === 'button' && n.props['data-sim-next'] !== undefined, 'Next')
    const prepBtn = mounted.one((n) => n.type === 'button' && n.props['data-sim-prep'] !== undefined, 'Prep')
    expect(textOf(nextBtn).trim()).toBe('Next')
    expect(textOf(prepBtn).trim()).toBe('Prep')
    expect(mounted.all().some((n) => n.props['data-sim-close'] !== undefined)).toBe(false)

    mounted.unmount()
  })
})

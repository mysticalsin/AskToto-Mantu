import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { CoachConsentGate, GATE_BUTTON } from '../../components/live-coach/CoachConsentGate'
import { elementsOf, textOf, type El } from '../../test-helpers/hook-runtime'
import { ToggleRow } from '../../ui/Toggle'
import { LiveCoachSection } from './LiveCoachSection'

function inCallClass(): string {
  const buttons = elementsOf(CoachConsentGate({ onAccept: vi.fn(), onRefuse: vi.fn() })).filter(
    (entry) => entry.type === 'button'
  )
  expect(buttons).toHaveLength(2)
  const shared = String(buttons[0]?.props.className)
  expect(buttons[1]?.props.className).toBe(shared)
  expect(shared).toContain('cl-focus')
  expect(shared).toContain('min-w-24')
  expect(shared).toContain('px-4')
  expect(shared).toContain('py-1.5')
  expect(shared).toContain('text-[13px]')
  expect(shared).toContain('font-medium')
  expect(shared).not.toMatch(/primary|accent/)
  expect(shared).not.toMatch(/\btext-white\b/)
  expect(shared).not.toMatch(/\bborder\b/)
  expect(shared).not.toMatch(/animate-|transition|motion-safe|motion-reduce/)
  return shared
}

function setup(
  over: {
    liveCoach?: boolean
    asking?: boolean
    orgCoachingOff?: boolean
    managedKeys?: string[]
    omitLiveCoach?: boolean
  } = {}
) {
  const patch = vi.fn()
  const onAsk = vi.fn()
  const onAnswer = vi.fn()
  const settings = {
    liveCoachIntensity: 'standard',
    managedKeys: over.managedKeys ?? [],
    ...(over.omitLiveCoach ? {} : { liveCoach: over.liveCoach ?? false })
  } as unknown as PublicSettings
  const tree = LiveCoachSection({
    settings,
    patch,
    orgCoachingOff: over.orgCoachingOff ?? false,
    asking: over.asking ?? false,
    onAsk,
    onAnswer
  }) as unknown as El
  const buttons = elementsOf(tree).filter((entry) => entry.type === 'button')
  const toggle = elementsOf(tree).find((entry) => entry.type === ToggleRow)
  return { patch, onAsk, onAnswer, tree, buttons, toggle, settings }
}

function consentClassNames(html: string): string[] {
  const start = html.indexOf('data-coach-consent')
  expect(start).toBeGreaterThanOrEqual(0)
  return [...html.slice(start).matchAll(/<button\b[^>]*\bclass="([^"]*)"/g)].map((match) => match[1] ?? '')
}

describe('Live coach consent weight', () => {
  it('gives Accept and Refuse the same in-call class, and neither is primary', () => {
    const { buttons, toggle, onAnswer, patch } = setup({ asking: true })
    const shared = inCallClass()
    expect(toggle?.props.on).toBe(false)
    expect(buttons.map((button) => textOf(button))).toEqual([
      LIVE_COACH_COPY.consent.accept,
      LIVE_COACH_COPY.consent.refuse
    ])
    expect(buttons).toHaveLength(2)
    expect(buttons[0]?.props.className).toBe(shared)
    expect(buttons[1]?.props.className).toBe(shared)
    expect(shared).toBe(GATE_BUTTON)
    expect(buttons[0]?.props.disabled).toBeFalsy()
    expect(buttons[1]?.props.disabled).toBeFalsy()
    expect(buttons[0]?.props.type).toBe('button')
    expect(buttons[1]?.props.type).toBe('button')
    buttons[0]?.props.onClick()
    expect(onAnswer).toHaveBeenCalledWith(true)
    expect(patch).not.toHaveBeenCalled()
    expect(toggle?.props.on).toBe(false)
  })

  it('prints that one class on both buttons in the rendered Settings gate', () => {
    const { settings, patch, onAsk, onAnswer } = setup({ asking: true })
    const html = renderToStaticMarkup(
      createElement(LiveCoachSection, {
        settings,
        patch,
        orgCoachingOff: false,
        asking: true,
        onAsk,
        onAnswer
      })
    )
    expect(consentClassNames(html)).toEqual([inCallClass(), inCallClass()])
    expect(html).toContain('role="group"')
    expect(html).toContain(`aria-label="${LIVE_COACH_COPY.settings.title}"`)
    expect(html).toContain(LIVE_COACH_COPY.consent.settingsText)
  })

  it('keeps the one class when the coach flag is missing', () => {
    const { buttons } = setup({ asking: true, omitLiveCoach: true })
    const shared = inCallClass()
    expect(buttons).toHaveLength(2)
    expect(buttons[0]?.props.className).toBe(shared)
    expect(buttons[1]?.props.className).toBe(shared)
  })

  it('keeps the description behind the consent safety flag when the coach is off or on', () => {
    expect(setup({ liveCoach: false }).tree.props.notice).toBe('consent')
    expect(setup({ liveCoach: true }).tree.props.notice).toBe('consent')
    expect(setup({ liveCoach: false }).tree.props.desc).toBe(LIVE_COACH_COPY.settings.description)
    expect(setup({ liveCoach: true }).tree.props.desc).toBe(LIVE_COACH_COPY.settings.descriptionOn)
  })

  it('does not turn the coach on when Refuse is chosen', () => {
    const { buttons, onAnswer, patch, toggle } = setup({ asking: true })
    buttons[1]?.props.onClick()
    expect(onAnswer).toHaveBeenCalledWith(false)
    expect(onAnswer).not.toHaveBeenCalledWith(true)
    expect(patch).not.toHaveBeenCalled()
    expect(toggle?.props.on).toBe(false)
  })

  it('shows no consent actions when coaching is locked off', () => {
    expect(setup({ asking: true, orgCoachingOff: true }).buttons).toHaveLength(0)
    expect(setup({ asking: true, managedKeys: ['liveCoach'] }).buttons).toHaveLength(0)
    expect(setup({ asking: false }).buttons).toHaveLength(0)
    expect(setup({ asking: true, liveCoach: true }).buttons).toHaveLength(0)
  })
})

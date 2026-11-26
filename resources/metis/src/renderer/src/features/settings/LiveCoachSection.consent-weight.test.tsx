import { describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { elementsOf, textOf, type El } from '../../test-helpers/hook-runtime'
import { ToggleRow } from '../../ui/Toggle'
import { LiveCoachSection } from './LiveCoachSection'

function setup(over: { liveCoach?: boolean; asking?: boolean; orgCoachingOff?: boolean; managedKeys?: string[] } = {}) {
  const patch = vi.fn()
  const onAsk = vi.fn()
  const onAnswer = vi.fn()
  const settings = {
    liveCoach: over.liveCoach ?? false,
    liveCoachIntensity: 'standard',
    managedKeys: over.managedKeys ?? []
  } as unknown as PublicSettings
  const tree = LiveCoachSection({
    settings,
    patch,
    orgCoachingOff: over.orgCoachingOff ?? false,
    asking: over.asking ?? false,
    onAsk,
    onAnswer
  }) as unknown as El
  const buttons = elementsOf(tree).filter((e) => e.type === 'button')
  const toggle = elementsOf(tree).find((e) => e.type === ToggleRow)
  return { patch, onAsk, onAnswer, tree, buttons, toggle }
}

describe('Live coach consent weight', () => {
  it('gives Accept the primary style and Refuse the secondary style', () => {
    const { buttons, toggle, onAnswer, patch } = setup({ asking: true })
    expect(toggle?.props.on).toBe(false)
    expect(buttons.map((b) => textOf(b))).toEqual([
      LIVE_COACH_COPY.consent.accept,
      LIVE_COACH_COPY.consent.refuse
    ])
    const [accept, refuse] = buttons
    expect(accept!.props.className).toMatch(/bg-\[var\(--cl-primary\)\]/)
    expect(accept!.props.className).toMatch(/text-white/)
    expect(refuse!.props.className).toMatch(/border/)
    expect(refuse!.props.className).not.toMatch(/bg-\[var\(--cl-primary\)\]/)
    expect(accept!.props.className).not.toBe(refuse!.props.className)
    expect(accept!.props.disabled).toBeFalsy()
    expect(refuse!.props.disabled).toBeFalsy()
    expect(accept!.props.type).toBe('button')
    expect(refuse!.props.type).toBe('button')
    accept!.props.onClick()
    expect(onAnswer).toHaveBeenCalledWith(true)
    expect(patch).not.toHaveBeenCalled()
    expect(toggle?.props.on).toBe(false)
  })

  it('keeps the description behind the consent safety flag when the coach is off or on', () => {
    expect(setup({ liveCoach: false }).tree.props.notice).toBe('consent')
    expect(setup({ liveCoach: true }).tree.props.notice).toBe('consent')
    expect(setup({ liveCoach: false }).tree.props.desc).toBe(LIVE_COACH_COPY.settings.description)
    expect(setup({ liveCoach: true }).tree.props.desc).toBe(LIVE_COACH_COPY.settings.descriptionOn)
  })

  it('does not turn the coach on when Refuse is chosen', () => {
    const { buttons, onAnswer, patch, toggle } = setup({ asking: true })
    buttons[1]!.props.onClick()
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

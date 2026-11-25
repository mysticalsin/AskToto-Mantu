import { describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { elementsOf, textOf, type El } from '../../test-helpers/hook-runtime'
import { ToggleRow } from '../../ui/Toggle'
import { LiveCoachSection } from './LiveCoachSection'

function setup(
  opts: { managedKeys?: string[]; orgCoachingOff?: boolean; intensity?: string; liveCoach?: boolean } = {}
) {
  const patch = vi.fn()
  const settings = {
    liveCoach: opts.liveCoach ?? true,
    liveCoachIntensity: opts.intensity ?? 'standard',
    managedKeys: opts.managedKeys ?? []
  } as unknown as PublicSettings
  const tree = LiveCoachSection({ settings, patch, orgCoachingOff: opts.orgCoachingOff ?? false }) as unknown as El
  const all = elementsOf(tree)
  const toggle = all.find((e) => e.type === ToggleRow)
  const radios = all.filter((e) => e.type === 'input' && e.props.type === 'radio')
  const radio = (value: string): El => {
    const found = radios.find((r) => r.props.value === value)
    expect(found, `a ${value} option`).toBeDefined()
    return found as El
  }
  return { patch, tree, toggle, radios, radio }
}

describe('LiveCoachSection', () => {
  it('turns the coach off from the toggle', () => {
    const { toggle, patch } = setup()
    expect(toggle?.props.label).toBe('Live coach')
    expect(toggle?.props.on).toBe(true)
    toggle?.props.onChange(false)
    expect(patch).toHaveBeenCalledWith({ liveCoach: false })
  })

  it('offers three intensity options with the plain copy', () => {
    const { radios, tree } = setup()
    expect(radios.map((r) => r.props.value)).toEqual(['calm', 'standard', 'hard'])
    const text = textOf(tree)
    expect(text).toContain(LIVE_COACH_COPY.settings.calm)
    expect(text).toContain(LIVE_COACH_COPY.settings.standard)
    expect(text).toContain(LIVE_COACH_COPY.settings.hard)
    expect(text).toContain(LIVE_COACH_COPY.settings.intensityLabel)
  })

  it('reads the levels in plain words', () => {
    const text = textOf(setup().tree)
    expect(text).toContain('Gentle: a tip every 15 to 60 seconds')
    expect(text).toContain('Standard: a tip every 10 to 30 seconds')
    expect(text).toContain('Strict: a tip every 5 to 10 seconds')
    expect(text).not.toContain('Calm')
    expect(text).not.toContain('Coach me hard')
  })

  it('disables every frequency option while the coach is off, and keeps the toggle usable', () => {
    const { toggle, radios } = setup({ liveCoach: false })
    expect(toggle?.props.disabled).toBe(false)
    expect(radios).toHaveLength(3)
    expect(radios.every((r) => r.props.disabled === true)).toBe(true)
  })

  it('marks the saved intensity as chosen', () => {
    const { radio } = setup({ intensity: 'hard' })
    expect(radio('hard').props.checked).toBe(true)
    expect(radio('calm').props.checked).toBe(false)
  })

  it('saves the chosen intensity', () => {
    const { radio, patch } = setup()
    radio('calm').props.onChange()
    expect(patch).toHaveBeenCalledWith({ liveCoachIntensity: 'calm' })
  })

  it('locks the toggle when the setting is managed', () => {
    const { toggle, radios } = setup({ managedKeys: ['liveCoach'] })
    expect(toggle?.props.disabled).toBe(true)
    expect(radios.every((r) => r.props.disabled === false)).toBe(true)
  })

  it('says the organisation turned coaching off and disables both controls', () => {
    const { toggle, radios, tree } = setup({ orgCoachingOff: true })
    expect(textOf(tree)).toContain('Your organisation has turned coaching off.')
    expect(toggle?.props.disabled).toBe(true)
    expect(radios.every((r) => r.props.disabled === true)).toBe(true)
  })

  it('shows no organisation line when coaching is allowed', () => {
    expect(textOf(setup().tree)).not.toContain('Your organisation has turned coaching off.')
  })
})

import { describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { CoachConsentGate } from '../../components/live-coach/CoachConsentGate'
import { elementsOf, textOf, type El } from '../../test-helpers/hook-runtime'
import { ToggleRow } from '../../ui/Toggle'
import { LiveCoachSection } from './LiveCoachSection'

const consentOpen = (tree: El): boolean =>
  elementsOf(tree).some((e) => e.props['data-coach-consent'] !== undefined)

function setup(
  opts: {
    managedKeys?: string[]
    orgCoachingOff?: boolean
    intensity?: string
    liveCoach?: boolean
    asking?: boolean
  } = {}
) {
  const patch = vi.fn()
  const onAsk = vi.fn()
  const onAnswer = vi.fn()
  const settings = {
    liveCoach: opts.liveCoach ?? true,
    liveCoachIntensity: opts.intensity ?? 'standard',
    managedKeys: opts.managedKeys ?? []
  } as unknown as PublicSettings
  const tree = LiveCoachSection({
    settings,
    patch,
    orgCoachingOff: opts.orgCoachingOff ?? false,
    asking: opts.asking ?? false,
    onAsk,
    onAnswer
  }) as unknown as El
  const all = elementsOf(tree)
  const toggle = all.find((e) => e.type === ToggleRow)
  const radios = all.filter((e) => e.type === 'input' && e.props.type === 'radio')
  const radio = (value: string): El => {
    const found = radios.find((r) => r.props.value === value)
    expect(found, `a ${value} option`).toBeDefined()
    return found as El
  }
  return { patch, onAsk, onAnswer, tree, toggle, radios, radio }
}

describe('LiveCoachSection', () => {
  it('turns the coach off from the toggle', () => {
    const { toggle, patch } = setup()
    expect(toggle?.props.label).toBe('Live coach')
    expect(toggle?.props.on).toBe(true)
    toggle?.props.onChange(false)
    expect(patch).toHaveBeenCalledWith({ liveCoach: false })
  })

  it('asks before turning on: the switch opens the gate and saves nothing yet', () => {
    const { toggle, patch, onAsk } = setup({ liveCoach: false })
    toggle?.props.onChange(true)
    expect(onAsk).toHaveBeenCalledOnce()
    expect(patch).not.toHaveBeenCalled()
  })

  it('cancels the open question without saving when the switch goes off', () => {
    const { toggle, onAnswer, onAsk, patch } = setup({ liveCoach: false, asking: true })
    toggle?.props.onChange(false)
    expect(onAnswer).toHaveBeenCalledWith(false)
    expect(onAsk).not.toHaveBeenCalled()
    expect(patch).not.toHaveBeenCalled()
  })

  it('saves the coach off and cancels an ask when the switch goes off', () => {
    const { toggle, onAnswer, patch } = setup({ liveCoach: true })
    toggle?.props.onChange(false)
    expect(patch).toHaveBeenCalledWith({ liveCoach: false })
    expect(onAnswer).toHaveBeenCalledWith(false)
  })

  it('stays on the consent question when the switch is clicked again', () => {
    const { toggle, onAsk, onAnswer, patch, tree } = setup({ liveCoach: false, asking: true })
    toggle?.props.onChange(true)
    expect(onAsk).not.toHaveBeenCalled()
    expect(onAnswer).not.toHaveBeenCalled()
    expect(patch).not.toHaveBeenCalled()
    expect(consentOpen(tree)).toBe(true)
  })

  it('hides the consent question when the organisation turns coaching off', () => {
    const { tree, toggle } = setup({ liveCoach: false, asking: true, orgCoachingOff: true })
    expect(consentOpen(tree)).toBe(false)
    expect(elementsOf(tree).filter((e) => e.type === 'button')).toHaveLength(0)
    expect(toggle?.props.disabled).toBe(true)
  })

  it('hides the consent question when live coach is managed', () => {
    const { tree, toggle } = setup({ liveCoach: false, asking: true, managedKeys: ['liveCoach'] })
    expect(consentOpen(tree)).toBe(false)
    expect(toggle?.props.disabled).toBe(true)
  })

  it('keeps the switch OFF while the consent question is open, and on Accept only', () => {
    const { toggle, patch } = setup({ liveCoach: false, asking: true })
    expect(toggle?.props.on).toBe(false)
    expect(patch).not.toHaveBeenCalled()
  })

  it('uses one in-call class for Accept and Refuse, and runs nothing else', () => {
    const { tree, toggle, radios, onAnswer } = setup({ liveCoach: false, asking: true })
    expect(toggle?.props.on).toBe(false)
    expect(radios.every((r) => r.props.disabled === true)).toBe(true)
    const buttons = elementsOf(tree).filter((e) => e.type === 'button')
    const labels = buttons.map((b) => textOf(b))
    expect(labels).toEqual([LIVE_COACH_COPY.consent.accept, LIVE_COACH_COPY.consent.refuse])
    const gate = elementsOf(CoachConsentGate({ onAccept: vi.fn(), onRefuse: vi.fn() })).filter(
      (e) => e.type === 'button'
    )
    expect(gate[0].props.className).toBe(gate[1].props.className)
    expect(buttons[0].props.className).toBe(gate[0].props.className)
    expect(buttons[1].props.className).toBe(gate[0].props.className)
    expect(String(buttons[0].props.className)).not.toMatch(/primary|accent/)
    buttons[0].props.onClick()
    buttons[1].props.onClick()
    expect(onAnswer).toHaveBeenNthCalledWith(1, true)
    expect(onAnswer).toHaveBeenNthCalledWith(2, false)
    expect(textOf(tree)).toContain(LIVE_COACH_COPY.consent.settingsText)
  })

  it('shows no gate when not asking, and no gate once the coach is on', () => {
    expect(elementsOf(setup({ liveCoach: false }).tree).filter((e) => e.type === 'button')).toHaveLength(0)
    expect(elementsOf(setup({ liveCoach: true, asking: true }).tree).filter((e) => e.type === 'button')).toHaveLength(0)
  })

  it('keeps the pinned description and shows the on state as a status chip', () => {
    const on = setup({ liveCoach: true })
    const off = setup({ liveCoach: false })
    const asking = setup({ liveCoach: false, asking: true })
    const managed = setup({ liveCoach: true, managedKeys: ['liveCoach'] })
    const orgOff = setup({ liveCoach: true, orgCoachingOff: true })
    const pinned = LIVE_COACH_COPY.settings.description
    const chip = LIVE_COACH_COPY.settings.descriptionOn
    expect(String(on.tree.props.desc)).toBe(pinned)
    expect(String(off.tree.props.desc)).toBe(pinned)
    expect(String(asking.tree.props.desc)).toBe(pinned)
    expect(String(managed.tree.props.desc)).toBe(pinned)
    expect(String(orgOff.tree.props.desc)).toBe(pinned)
    expect(String(on.tree.props.desc)).toContain('Short private cues while you record a call, one at a time.')
    expect(String(on.tree.props.desc)).not.toContain(chip)
    expect(on.tree.props.chip).toBe(chip)
    expect(managed.tree.props.chip).toBe(chip)
    expect(orgOff.tree.props.chip).toBe(chip)
    expect(off.tree.props.chip).toBeUndefined()
    expect(asking.tree.props.chip).toBeUndefined()
    expect(on.tree.props.notice).toBe('consent')
    expect(off.tree.props.notice).toBe('consent')
    expect(chip).not.toMatch(/[.!?]/)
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
    expect(text).toContain('Gentle: only answers, objections and recaps')
    expect(text).toContain('Standard: also risks and next moves')
    expect(text).toContain('Strict: also less certain tips, spaced closer')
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

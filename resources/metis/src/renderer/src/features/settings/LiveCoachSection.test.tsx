import { describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { LIVE_COACH_COPY } from '@shared/live-coach/copy'
import { elementsOf, textOf, type El } from '../../test-helpers/hook-runtime'

const consentOpen = (tree: El): boolean =>
  elementsOf(tree).some((e) => e.props['data-coach-consent'] !== undefined)
import { ToggleRow } from '../../ui/Toggle'
import { LiveCoachSection } from './LiveCoachSection'

function setup(
  opts: {
    managedKeys?: string[]
    orgCoachingOff?: boolean
    intensity?: string
    liveCoach?: boolean
    asking?: boolean
    audioDevices?: { input: number; output: number } | null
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
    onAnswer,
    audioDevices: opts.audioDevices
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

  it('gives Accept the primary style and Refuse the secondary style, and runs nothing else', () => {
    const { tree, toggle, radios, onAnswer } = setup({ liveCoach: false, asking: true })
    expect(toggle?.props.on).toBe(false)
    expect(radios.every((r) => r.props.disabled === true)).toBe(true)
    const buttons = elementsOf(tree).filter((e) => e.type === 'button')
    const labels = buttons.map((b) => textOf(b))
    expect(labels).toEqual([LIVE_COACH_COPY.consent.accept, LIVE_COACH_COPY.consent.refuse])
    expect(buttons[0].props.className).toMatch(/bg-\[var\(--cl-primary\)\]/)
    expect(buttons[1].props.className).toMatch(/border/)
    expect(buttons[1].props.className).not.toMatch(/bg-\[var\(--cl-primary\)\]/)
    expect(buttons[0].props.className).not.toBe(buttons[1].props.className)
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

  it('updates the description when the coach is on', () => {
    expect(String(setup({ liveCoach: true }).tree.props.desc)).toBe(LIVE_COACH_COPY.settings.descriptionOn)
    expect(String(setup({ liveCoach: false }).tree.props.desc)).toBe(LIVE_COACH_COPY.settings.description)
    expect(LIVE_COACH_COPY.settings.descriptionOn).not.toBe(LIVE_COACH_COPY.settings.description)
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
    expect(text).toContain('Gentle: a tip every 15 to 60 seconds.')
    expect(text).toContain('Standard: a tip every 10 to 30 seconds.')
    expect(text).toContain('Strict: a tip every 5 to 10 seconds.')
    expect(text).not.toContain('and the tip stays private')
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

  it('does not promise a transcript when this computer has no microphone and no speaker (LISTEN-AC-20)', () => {
    const none = { input: 0, output: 0 }
    const saved = setup({ liveCoach: true, asking: true, audioDevices: none })
    const sentence = String(saved.tree.props.desc)
    expect(sentence).toBe(LIVE_COACH_COPY.settings.noAudio)
    expect(sentence.split(/[.!?]+/).filter((part) => part.trim())).toEqual([
      'No microphone or speaker was found, so no transcript is sent to your company AI'
    ])
    expect(sentence).not.toContain('Short parts of the transcript')
    expect(sentence).not.toContain('Managed by your organization')
    expect(textOf(saved.tree)).not.toContain('Short parts of the transcript')
    expect(saved.toggle?.props.on).toBe(false)
    expect(saved.toggle?.props.disabled).toBe(true)
    expect(saved.toggle?.props.managedChip).toBe(false)
    expect(saved.radios).toHaveLength(0)
    expect(textOf(saved.tree)).not.toContain('a tip every')
    saved.toggle?.props.onChange(false)
    saved.toggle?.props.onChange(true)
    expect(saved.patch).not.toHaveBeenCalled()
    expect(saved.onAsk).not.toHaveBeenCalled()

    const managed = setup({ liveCoach: true, audioDevices: none, managedKeys: ['liveCoach'] })
    expect(managed.toggle?.props.managedChip).toBe(true)
    expect(managed.toggle?.props.on).toBe(false)
    expect(managed.patch).not.toHaveBeenCalled()

    expect(String(setup({ liveCoach: true }).tree.props.desc)).toBe(LIVE_COACH_COPY.settings.descriptionOn)
    expect(String(setup({ liveCoach: true, audioDevices: { input: 1, output: 0 } }).tree.props.desc)).toContain(
      'Short parts of the transcript go to your company AI to check things off.'
    )
  })
})

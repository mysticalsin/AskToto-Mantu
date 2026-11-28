import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CHAT_OVERLAY_PLACEMENTS, OVERLAY_PLACEMENTS } from '@shared/overlay-placement'
import { resolveOverlayPresentation } from '@shared/overlay-presentation'

const picker = readFileSync(join(__dirname, './OverlayPlacementPicker.tsx'), 'utf8')
const settings = readFileSync(join(__dirname, '../features/settings/SettingsRoot.tsx'), 'utf8')
const onboarding = readFileSync(join(__dirname, './OnboardingAppearance.tsx'), 'utf8')
const experience = readFileSync(join(__dirname, './OnboardingExperience.tsx'), 'utf8')

describe('overlay physical placement controls', () => {
  it('keeps physical placement separate from chrome and exposes exactly the supported positions', () => {
    expect(OVERLAY_PLACEMENTS).toEqual(['top-center', 'right-edge'])
    expect(CHAT_OVERLAY_PLACEMENTS).toEqual(['top-center'])
    expect(picker).toMatch(/aria-label="Overlay position"/)
    expect(picker).toMatch(/OVERLAY_PLACEMENTS\.map/)
    expect(picker).toMatch(/title: 'Coach'/)
    expect(picker).not.toMatch(/Right edge/)
    expect(picker).toMatch(/parseOverlayPlacement/)
    expect(picker).toMatch(/overlay-placement-diagram--\$\{id\}/)
    expect(picker).not.toMatch(/Drag it up or down/)
    expect(picker).not.toMatch(/overlayLayout/)
    expect(resolveOverlayPresentation({ placement: 'top-center', layout: 'bar' }).layout).toBe('bar')
    expect(resolveOverlayPresentation({ placement: 'right-edge', layout: 'bar' }).layout).toBe('island')
  })

  it('offers the coach dock as the right-edge position and keeps onboarding on the bar', () => {
    expect(CHAT_OVERLAY_PLACEMENTS).toEqual(['top-center'])
    expect(settings).toMatch(/<OverlayPlacementPicker/)
    expect(settings).toMatch(/overlayPlacementSettingsPatch/)
    expect(settings).not.toMatch(/persistOverlayPlacement/)
    expect(onboarding).not.toMatch(/<OverlayPlacementPicker/)
    expect(onboarding).not.toMatch(/Where should Métis sit\?/)
    expect(experience).not.toMatch(/<OverlayPlacementPicker/)
    expect(experience).not.toMatch(/seedOnboardingPlacement/)
    expect(experience).not.toMatch(/persistOverlayPlacement\(id, appearance, patch\)/)
    expect(experience).toMatch(/overlayPlacement: 'top-center'/)
  })
})

// Ledger refs: MQA-341
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readAppCss } from '../../../../scripts/lib/read-app-css.mjs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { PublicSettings } from '@shared/ipc'
import { OnboardingAppearance } from '../components/OnboardingAppearance'
import { persistOverlayPlacement } from './overlay-placement-save'
import {
  appearancePreviewEdgeState,
  appearancePreviewInitialPhase,
  appearancePreviewStateKey,
  appearancePreviewRestKind,
  appearancePreviewShowsBar,
  appearancePreviewShowsHint,
  appearancePreviewShowsIsland,
  appearanceSettingsPatch,
  onboardingAppearanceCopy,
  ONBOARDING_APPEARANCE_COPY,
  ONBOARDING_APPEARANCE_HEADING,
  placementSettingsPatch,
  reduceAppearancePreview,
  resolveOnboardingPlacementSync,
  saveOnboardingAppearanceChoice,
  seedOnboardingAppearance,
  seedOnboardingMode,
  seedOnboardingPlacement
} from './onboarding-appearance'
import { shouldMountKineticGrid, KINETIC_GRID_SCENES } from './onboarding-kinetic-grid'
import { shouldMountStarfield } from './onboarding-starfield-spec'
import {
  sceneAfterAppearance,
  sceneAfterCoach,
  sceneAfterLicense,
  sceneAfterPersonalize,
  sceneAfterReveal,
  sceneAfterSetup
} from './onboarding-flow'

const appearanceLib = readFileSync(join(__dirname, './onboarding-appearance.ts'), 'utf8')
const experience = readFileSync(join(__dirname, '../components/OnboardingExperience.tsx'), 'utf8')
const component = readFileSync(join(__dirname, '../components/OnboardingAppearance.tsx'), 'utf8')
const css = readAppCss()
const design = readFileSync(join(__dirname, '../../../../DESIGN.md'), 'utf8')
const geometry = readFileSync(join(__dirname, '../../../main/island/geometry.ts'), 'utf8')
const indexMain = readFileSync(join(__dirname, '../../../main/index.ts'), 'utf8')
const e2eSmoke = [
  readFileSync(join(__dirname, '../../../../scripts/e2e-smoke.mjs'), 'utf8'),
  readFileSync(join(__dirname, '../../../../scripts/qa/golden-flows/onboarding-flows.mjs'), 'utf8')
].join('\n')

describe('onboarding appearance — persist existing overlay', () => {
  it('seeds Hidden on a fresh install and keeps a saved island or bar', () => {
    expect(seedOnboardingAppearance(undefined)).toBe('hide')
    expect(seedOnboardingAppearance({})).toBe('hide')
    expect(seedOnboardingAppearance({ overlayLayout: 'island' })).toBe('island')
    expect(seedOnboardingAppearance({ overlayLayout: 'bar' })).toBe('bar')
    expect(seedOnboardingAppearance({ overlayLayout: 'hide' })).toBe('hide')
  })

  it('patches overlayLayout immediately and pins the top, and does not invent other settings', () => {
    expect(appearanceSettingsPatch('hide')).toEqual({
      overlayLayout: 'hide',
      overlayPlacement: 'top-center',
      autoHideOverlay: true
    })
    expect(appearanceSettingsPatch('island')).toEqual({
      overlayLayout: 'island',
      overlayPlacement: 'top-center',
      autoHideOverlay: true
    })
    expect(appearanceSettingsPatch('bar')).toEqual({
      overlayLayout: 'bar',
      overlayPlacement: 'top-center',
      autoHideOverlay: false
    })
  })

  it('keeps physical placement independent and defaults it to top-center', () => {
    expect(seedOnboardingPlacement(undefined)).toBe('top-center')
    expect(seedOnboardingPlacement({})).toBe('top-center')
    expect(seedOnboardingPlacement({ overlayPlacement: 'right-edge' })).toBe('right-edge')
    expect(placementSettingsPatch('right-edge', 'bar')).toEqual({
      overlayPlacement: 'right-edge',
      overlayLayout: 'island',
      autoHideOverlay: true
    })
    expect(placementSettingsPatch('top-center', 'island')).toEqual({
      overlayPlacement: 'top-center',
      overlayLayout: 'island',
      autoHideOverlay: true
    })
  })

  it('atomically saves right-edge with Island and auto-hide', async () => {
    const saveSettings = vi.fn(async (next: Partial<PublicSettings>) => ({
      overlayPlacement: next.overlayPlacement ?? 'top-center',
      overlayLayout: next.overlayLayout ?? 'hide',
      autoHideOverlay: next.autoHideOverlay ?? true
    }))

    await expect(persistOverlayPlacement('right-edge', 'bar', saveSettings)).resolves.toBe(true)
    expect(saveSettings).toHaveBeenCalledWith({
      overlayPlacement: 'right-edge',
      overlayLayout: 'island',
      autoHideOverlay: true
    })
  })

  it('adopts real or managed settings after boot without overwriting an in-flow choice', () => {
    expect(
      resolveOnboardingPlacementSync({
        current: 'top-center',
        incoming: 'right-edge',
        userSelected: false,
        managed: false
      })
    ).toBe('right-edge')
    expect(
      resolveOnboardingPlacementSync({
        current: 'top-center',
        incoming: 'right-edge',
        userSelected: true,
        managed: false
      })
    ).toBeNull()
    expect(
      resolveOnboardingPlacementSync({
        current: 'top-center',
        incoming: 'right-edge',
        userSelected: true,
        managed: true
      })
    ).toBe('right-edge')
  })

  it('commits an appearance only when the trusted settings response confirms it', async () => {
    await expect(
      saveOnboardingAppearanceChoice(
        async () => ({ overlayLayout: 'hide', overlayPlacement: 'top-center' }),
        (saved) => saved.overlayPlacement === 'right-edge'
      )
    ).resolves.toBe(false)
    await expect(
      saveOnboardingAppearanceChoice(
        async () => {
          throw new Error('keychain unavailable')
        },
        (saved) => saved.overlayLayout === 'bar'
      )
    ).resolves.toBe(false)
    await expect(
      saveOnboardingAppearanceChoice(
        async () => ({ overlayLayout: 'bar', overlayPlacement: 'right-edge' }),
        (saved) => saved.overlayLayout === 'bar'
      )
    ).resolves.toBe(true)
  })

  it('finish / onDone never writes overlayLayout', () => {
    expect(experience).toMatch(
      /\.\.\.\(mode \? \{ mode \} : \{\}\),\s*recordingConsent,\s*onboardingDone: true,\s*onboardingDoneAt: Date\.now\(\)/
    )
    expect(experience).not.toMatch(/onDone\(\{[\s\S]*overlayLayout/)
    expect(experience).toMatch(/appearanceSettingsPatch\(id\)/)
    expect(experience).not.toMatch(/persistOverlayPlacement\(id, appearance, patch\)/)
    expect(experience).not.toMatch(/<OverlayPlacementPicker/)
    expect(experience).toMatch(/saveOnboardingAppearanceChoice/)
    expect(experience).toMatch(/overlayPlacement: 'top-center'/)
    expect(experience).not.toMatch(/Where should Métis sit\?/)
  })
})

describe('onboarding appearance — Tony copy', () => {
  it('asks Hidden vs Pill vs Bar at the top, with click-to-open Hidden and no em dash', () => {
    expect(ONBOARDING_APPEARANCE_COPY.hide.title).toBe('Hidden')
    expect(ONBOARDING_APPEARANCE_COPY.hide.desc).toBe('Move to the top, then click to open.')
    expect(ONBOARDING_APPEARANCE_COPY.island.title).toBe('Pill')
    expect(ONBOARDING_APPEARANCE_COPY.island.desc).toBe('A small pill stays at the top. Hover opens it.')
    expect(ONBOARDING_APPEARANCE_COPY.bar.title).toBe('Bar')
    expect(ONBOARDING_APPEARANCE_COPY.bar.desc).toBe('The bar stays on screen.')
    expect(ONBOARDING_APPEARANCE_HEADING).toBe('How should Métis look?')
    const all = `${ONBOARDING_APPEARANCE_HEADING} ${Object.values(ONBOARDING_APPEARANCE_COPY)
      .map((c) => `${c.title} ${c.desc}`)
      .join(' ')}`
    expect(all).not.toMatch(/\u2014/)
    expect(all).not.toMatch(/Vibe Island/)
    expect(appearanceLib).not.toMatch(/\u2014/)
    expect(all).not.toContain('Choose a resting shape')
    expect(all).not.toContain('sits at the top')
  })

  it('does not render the resting-shape sentence or the sits-at-the-top sentence', () => {
    expect(appearanceLib).not.toContain('Choose a resting shape')
    expect(appearanceLib).not.toContain('This is how it rests.')
    expect(component).not.toContain('ONBOARDING_APPEARANCE_LEAD')
    expect(component).not.toContain('ONBOARDING_APPEARANCE_CAPTION')
    const layouts = ['hide', 'island', 'bar'] as const
    for (const layout of layouts) {
      for (const compact of [false, true]) {
        for (const saving of [false, true]) {
          for (const error of [null, 'Could not save appearance.'] as const) {
            const markup = renderToStaticMarkup(
              createElement(OnboardingAppearance, {
                value: layout,
                locked: saving,
                compact,
                saving,
                error,
                onChange: () => undefined
              })
            )
            expect(markup).not.toContain('Choose a resting shape')
            expect(markup).not.toContain('sits at the top')
            expect(markup).toContain('How should Métis look?')
            expect(markup).toContain(ONBOARDING_APPEARANCE_COPY[layout].title)
            expect(markup).toContain(ONBOARDING_APPEARANCE_COPY[layout].desc)
            expect(markup.match(/role="alert"/g) ?? []).toHaveLength(error ? 1 : 0)
            if (error) expect(markup).toContain(error)
            if (saving) expect(markup).toContain('Saving your appearance')
            if (layout === 'hide' && !compact && !saving && !error) {
              expect(markup).toContain('Click the top to open Hidden')
            }
          }
        }
      }
    }
  })
})

describe('onboarding appearance — live preview, no lag', () => {
  it('opens on the three top chrome choices and never asks where Métis should sit', () => {
    const markup = renderToStaticMarkup(
      createElement(OnboardingAppearance, {
        value: 'hide',
        locked: false,
        onChange: vi.fn()
      })
    )
    expect(markup).toContain('data-onboard-appearance-step="appearance"')
    expect(markup).toContain('data-onboard-chrome="top-center"')
    expect(markup).toContain('data-placement-preview="top-center"')
    expect(markup).toContain('data-appearance-preview="hide"')
    expect(markup).toContain('Pill')
    expect(markup).toContain('Hidden')
    expect(markup).toContain('Bar')
    expect(markup).not.toContain('Where should Métis sit?')
    expect(markup).not.toContain('Right edge')
    expect(markup).not.toContain('Top center')
    expect(markup).not.toContain('Continue to appearance')
    expect(markup).not.toContain('Back to position')
    expect(markup).not.toContain('data-onboard-appearance-step="position"')
  })

  it('describes right-edge hover behavior instead of instructing a top-edge click', () => {
    expect(onboardingAppearanceCopy('top-center').hide.desc).toBe(ONBOARDING_APPEARANCE_COPY.hide.desc)
    expect(onboardingAppearanceCopy('right-edge').hide.desc).toMatch(/right edge/i)
    expect(onboardingAppearanceCopy('right-edge').hide.desc).toMatch(/hover/i)
    expect(onboardingAppearanceCopy('right-edge').hide.desc).not.toMatch(/top/i)
    expect(onboardingAppearanceCopy('right-edge').island.desc).toMatch(/right edge/i)
    expect(component).toMatch(/copy=\{ONBOARDING_APPEARANCE_COPY\}/)
    expect(component).toMatch(/placement=\{ONBOARDING_CHROME_PLACEMENT\}/)
    expect(component).not.toMatch(/OverlayPlacementPicker/)
    expect(component).not.toMatch(/Where should Métis sit\?/)
  })

  it('keeps right-edge Hidden invisible and gives Island the visible rail', () => {
    expect(appearancePreviewEdgeState('hide', 'rest')).toEqual({
      showRail: false,
      showDrawer: false,
      showEdgeGlow: true
    })
    expect(appearancePreviewEdgeState('hide', 'in')).toEqual({ showRail: false, showDrawer: true, showEdgeGlow: false })
    expect(appearancePreviewEdgeState('island', 'rest')).toEqual({
      showRail: true,
      showDrawer: false,
      showEdgeGlow: false
    })
    expect(appearancePreviewEdgeState('island', 'in')).toEqual({
      showRail: true,
      showDrawer: true,
      showEdgeGlow: false
    })
    expect(appearancePreviewEdgeState('island', 'settled')).toEqual({
      showRail: true,
      showDrawer: true,
      showEdgeGlow: false
    })
    expect(appearancePreviewEdgeState('island', 'out')).toEqual({
      showRail: true,
      showDrawer: true,
      showEdgeGlow: false
    })
    expect(appearancePreviewEdgeState('bar', 'settled')).toEqual({
      showRail: false,
      showDrawer: false,
      showEdgeGlow: false
    })
  })

  it('matches the right-edge sidecar by revealing Hidden from its rail hover', () => {
    expect(reduceAppearancePreview('hide', 'rest', 'hover-enter')).toBe('rest')
    expect(reduceAppearancePreview('hide', 'rest', 'hover-enter', 'right-edge')).toBe('in')
    expect(reduceAppearancePreview('hide', 'in', 'spring-in-end', 'right-edge')).toBe('settled')
    expect(reduceAppearancePreview('hide', 'settled', 'hover-leave', 'right-edge')).toBe('out')
  })

  it('resets an Island preview when its presentation moves from the top to the right edge', () => {
    expect(appearancePreviewStateKey('island', false)).not.toBe(appearancePreviewStateKey('island', true))
    expect(appearancePreviewStateKey('island', true)).toBe('right-edge:island')
    expect(appearancePreviewStateKey('bar', false)).toBe('top-center:bar')
  })

  it('renders a compact edge rail instead of embedding a wide preview slab', () => {
    expect(component).toMatch(/appearancePreviewEdgeState/)
    expect(component).toMatch(/onboard-appearance-preview__edge-rail/)
    expect(component).toMatch(/onboard-appearance-preview__edge-glow/)
    expect(component).toMatch(/edgeState\.showEdgeGlow/)
    expect(component).toMatch(/edgeState\.showDrawer/)
    expect(component).toMatch(/useLayoutEffect/)
    expect(component).toMatch(/\[presentationLayout, previewStateKey\]/)
    expect(component).toMatch(/onFocus=\{\(\) => send\('hover-enter'\)\}/)
    expect(component).toMatch(/onBlur=\{\(\) => send\('hover-leave'\)\}/)
    expect(component).not.toMatch(/w-2\/3/)
    expect(component).not.toMatch(/<AppearanceLivePreview key=/)
    expect(css).toMatch(/\.onboard-appearance-preview__edge-rail/)
    expect(css).toMatch(/\.onboard-appearance-preview__edge-glow/)
    expect(css).toMatch(/\.onboard-appearance-preview__edge-drawer/)
    expect(css).toMatch(/width:\s*10px/)
    expect(css).toMatch(/@media \(max-height: 720px\)[\s\S]*onboard-appearance-preview__edge-drawer/)
  })

  it('keeps right-edge preview drawer animation durations inside the DESIGN motion budget', () => {
    expect(design).toContain('320–380ms in / 280–340ms out')
    const match = (className: string, animationName: string): RegExpMatchArray => {
      const result = css.match(
        new RegExp(`\\.${className} \\{\\s*animation:\\s*${animationName} (\\d+)ms var\\(--ease-spring\\) both;\\s*\\}`)
      )
      expect(result, `missing ${animationName} duration`).not.toBeNull()
      return result as RegExpMatchArray
    }

    const previewInMs = Number(match('onboard-appearance-preview__edge-drawer--in', 'onboard-edge-preview-in')[1])
    const previewOutMs = Number(match('onboard-appearance-preview__edge-drawer--out', 'onboard-edge-preview-out')[1])

    expect(previewInMs).toBeGreaterThanOrEqual(320)
    expect(previewInMs).toBeLessThanOrEqual(380)
    expect(previewOutMs).toBeGreaterThanOrEqual(280)
    expect(previewOutMs).toBeLessThanOrEqual(340)
  })

  it('requires a fresh onboarding build before accepting right-edge E2E evidence', () => {
    expect(e2eSmoke).toMatch(/OnboardingExperience\.tsx/)
    expect(e2eSmoke).toMatch(/OnboardingAppearance\.tsx/)
    expect(e2eSmoke).toMatch(/onboarding-appearance\.ts/)
    expect(e2eSmoke).toMatch(/OverlayChromePicker\.tsx/)
    expect(e2eSmoke).toMatch(/OverlayPlacementPicker\.tsx/)
    expect(e2eSmoke).toMatch(/shared', 'overlay-presentation\.ts/)
    expect(e2eSmoke).toMatch(/shared', 'overlay-chrome\.ts/)
    expect(e2eSmoke).toMatch(/shared', 'overlay-placement\.ts/)
  })

  it('drives Hidden, Pill, and Bar on the chrome screen and does not offer a sit choice', () => {
    expect(e2eSmoke).toMatch(/How should Métis look\?/)
    expect(e2eSmoke).toMatch(/Onboarding still asks where Métis should sit/)
    expect(e2eSmoke).toMatch(/Onboarding still offers a where-to-sit choice/)
    expect(e2eSmoke).toMatch(/visibleOnboardingRadio\('Hidden'\)/)
    expect(e2eSmoke).toMatch(/visibleOnboardingRadio\('Pill'\)/)
    expect(e2eSmoke).toMatch(/visibleOnboardingRadio\('Bar'\)/)
    expect(e2eSmoke).toMatch(/Chrome choices are not centered/)
    expect(e2eSmoke).not.toMatch(/selectAppearanceAndRightEdge/)
    expect(e2eSmoke).not.toMatch(/verifyRightEdgeOnboardingPreview/)
  })

  it('keeps a single centered chrome step and the scene entrance', () => {
    expect(component).toMatch(/data-onboard-appearance-step="appearance"/)
    expect(component).toMatch(/onboard-chrome-choices/)
    expect(component).not.toMatch(/useState<'position' \| 'appearance'>/)
    expect(component).not.toMatch(/Continue to appearance/)
    expect(component).not.toMatch(/Back to position/)
    expect(component).not.toMatch(/OverlayPlacementPicker/)
    expect(experience).toMatch(/scene-enter onboard-appearance-scroll/)
    expect(css).toMatch(/\.onboard-appearance \{[^}]*margin-inline:\s*auto/)
    const barSlot = css.match(/\.onboard-appearance-preview__bar-slot \{[^}]*\}/)?.[0] ?? ''
    expect(barSlot).toMatch(/left:\s*0/)
    expect(barSlot).toMatch(/right:\s*0/)
    expect(barSlot).toMatch(/margin-inline:\s*auto/)
    expect(barSlot).not.toMatch(/translateX/)
    expect(css).toMatch(/\.overlay-placement-diagram--top-center \.overlay-placement-diagram__mark \{[^}]*margin-inline:\s*auto/)
    expect(css).toMatch(/\.onboard-appearance \.onboard-chrome-choices \{\s*width:\s*100%;/)
    expect(css).toMatch(/\.onboard-appearance \.overlay-chrome-card \{[\s\S]*text-align:\s*center/)
    expect(css).toMatch(/\.onboard-appearance \.overlay-chrome-diagram \{[\s\S]*align-self:\s*stretch/)
    expect(css).toMatch(/\.onboard-appearance \.overlay-chrome-diagram \{[\s\S]*width:\s*100%/)
    expect(css).toMatch(/\.onboard-appearance \.overlay-chrome-card__title,\s*\.onboard-appearance \.overlay-chrome-card__desc \{[\s\S]*text-align:\s*center/)
    expect(e2eSmoke).toMatch(/How should Métis look\?/)
    expect(e2eSmoke).toMatch(/Hidden, Pill, and Bar/)
    expect(e2eSmoke).not.toMatch(/Continue to appearance/)
    expect(e2eSmoke).not.toMatch(/Back to position/)
    expect(e2eSmoke).toMatch(/Onboarding still asks where Métis should sit/)
  })

  it('keeps Continue available while a locked chrome choice cannot be changed', () => {
    const markup = renderToStaticMarkup(
      createElement(OnboardingAppearance, {
        value: 'hide',
        locked: true,
        saving: false,
        onChange: vi.fn(),
        onContinue: vi.fn()
      })
    )
    const chromeOptions = [...markup.matchAll(/<button[^>]*role="radio"[^>]*>/g)].map((match) => match[0])
    const continueButton = markup.match(/<button[^>]*class="onboard-cta[^"]*"[^>]*>/)?.[0]
    expect(chromeOptions).toHaveLength(3)
    expect(chromeOptions.every((option) => /\sdisabled(?:=|\s|>)/.test(option))).toBe(true)
    expect(markup).toContain('Pill')
    expect(markup).toContain('Bar')
    expect(markup).toContain('Hidden')
    expect(continueButton).toBeDefined()
    expect(continueButton).not.toMatch(/\sdisabled(?:=|\s|>)/)
  })

  it('guards the chrome screen against a transparent or masked window frame', () => {
    expect(e2eSmoke).toMatch(/assertOpaqueOnboardingStage/)
    expect(e2eSmoke).toMatch(/before the chrome choices/)
    expect(e2eSmoke).toMatch(/on the chrome choices/)
    expect(e2eSmoke).toMatch(/after the next compositor frame/)
    expect(e2eSmoke).toMatch(/Onboarding stage background is not opaque/)
    expect(e2eSmoke).toMatch(/Onboarding stage still has a mask/)
    expect(e2eSmoke).toMatch(/Onboarding stage is still animating/)
  })

  it('Hidden rests empty until a top click; hover does not reveal', () => {
    expect(appearancePreviewRestKind('hide')).toBe('empty')
    expect(appearancePreviewInitialPhase('hide')).toBe('rest')
    expect(appearancePreviewShowsHint('hide', 'rest')).toBe(true)
    expect(reduceAppearancePreview('hide', 'rest', 'hover-enter')).toBe('rest')
    expect(reduceAppearancePreview('hide', 'rest', 'click-top')).toBe('in')
    expect(appearancePreviewShowsBar('in')).toBe(true)
    expect(reduceAppearancePreview('hide', 'in', 'spring-in-end')).toBe('settled')
    expect(reduceAppearancePreview('hide', 'settled', 'hover-leave')).toBe('out')
    expect(reduceAppearancePreview('hide', 'out', 'spring-out-end')).toBe('rest')
  })

  it('Island rest is the camera/notch square; hover expands, leave returns', () => {
    expect(appearancePreviewRestKind('island')).toBe('island')
    expect(appearancePreviewShowsIsland('island', 'rest')).toBe(true)
    expect(reduceAppearancePreview('island', 'rest', 'hover-enter')).toBe('in')
    expect(reduceAppearancePreview('island', 'settled', 'hover-leave')).toBe('out')
    expect(reduceAppearancePreview('island', 'rest', 'click-top')).toBe('in')
  })

  it('Bar stays the mock bar', () => {
    expect(appearancePreviewRestKind('bar')).toBe('bar')
    expect(appearancePreviewInitialPhase('bar')).toBe('settled')
    expect(reduceAppearancePreview('bar', 'settled', 'hover-leave')).toBe('settled')
    expect(reduceAppearancePreview('bar', 'settled', 'click-top')).toBe('settled')
  })

  it('preview is CSS-only: no setBounds, Bar, Listen, orb, WebGL, or rAF', () => {
    expect(component).toMatch(/onboard-appearance-preview/)
    expect(component).toMatch(/resolveOverlayPresentation/)
    expect(component).toMatch(/data-edge-tab="true"/)
    expect(component).toMatch(/data-edge-drawer="true"/)
    expect(component).toMatch(/data-edge-glow="true"/)
    expect(component).toMatch(/<OverlayChromePicker/)
    expect(component).toMatch(/overlay-spring/)
    expect(component).not.toMatch(/setBounds/)
    expect(component).not.toMatch(/from '\.\/Bar'/)
    expect(component).not.toMatch(/Listen/)
    expect(component).not.toMatch(/requestAnimationFrame/)
    expect(component).not.toMatch(/WebGL/)
    expect(component).not.toMatch(/from 'three'/)
    expect(css).toMatch(/\.onboard-appearance-preview__island/)
    expect(css).toMatch(/\.onboard-appearance-preview__bar/)
    expect(css).not.toMatch(/\.onboard-appearance-preview[^{]*\{[^}]*backdrop-filter/)
  })
})

describe('onboarding appearance — scene hop sits after the demo', () => {
  it('sits after the demo and before Your setup; KineticGrid is the bed, not skip', () => {
    expect(sceneAfterReveal()).toBe('coach')
    expect(sceneAfterCoach()).toBe('appearance')
    expect(sceneAfterAppearance()).toBe('setup')
    expect(sceneAfterSetup()).toBe('personalize')
    expect(sceneAfterPersonalize(false)).toBe('ready')
    expect(sceneAfterPersonalize(true)).toBe('license')
    expect(sceneAfterLicense()).toBe('ready')
    expect(KINETIC_GRID_SCENES).toContain('appearance')
    expect(KINETIC_GRID_SCENES.indexOf('appearance')).toBeLessThan(KINETIC_GRID_SCENES.indexOf('setup'))
    expect(shouldMountKineticGrid('appearance')).toBe(true)
    expect(shouldMountStarfield('appearance')).toBe(false)
    expect(shouldMountStarfield('hero')).toBe(false)
    expect(shouldMountStarfield('reveal')).toBe(false)
    expect(experience).toMatch(
      /GUIDED_SCENES: Scene\[\] = \['problem', 'reveal', 'coach', 'appearance', 'setup', 'personalize', 'interview'\]/
    )
    expect(experience).toMatch(/setScene\(sceneAfterReveal\(\)\)/)
    expect(experience).toMatch(/scene === 'appearance'/)
    expect(experience).toMatch(/<OnboardingAppearance/)
    expect(experience).not.toMatch(/scene === 'skip'/)
  })
})

describe('onboarding appearance — overlay park and Island hover stay out', () => {
  it('does not edit Hide 8x2, Island peek, or overlay park leftover', () => {
    expect(geometry).toMatch(/export const OVERLAY_HIDE_PARK = \{ width: 8, height: 2 \}/)
    expect(geometry).toMatch(/export const OVERLAY_ISLAND_PEEK = \{ width: 216, height: 34 \}/)
    expect(design).toMatch(/Onboarding appearance \(Tony ask\)/)
    expect(appearanceLib).not.toMatch(/restoreParkAfterShow|OVERLAY_HIDE_PARK|hoverWatchRestRect/)
    expect(component).not.toMatch(/src\/main\/island/)
    expect(indexMain).not.toMatch(/from '\.\/onboarding-appearance'/)
  })
})

describe('Q09 D1-3: replay keeps the saved persona', () => {
  it('replay seeds the saved persona', () => {
    expect(seedOnboardingMode({ mode: 'interview' })).toBe('interview')
    expect(seedOnboardingMode({ mode: 'sales' })).toBe('sales')
  })

  it('falls back to general for a first run, a missing value or a custom mode the cards cannot show', () => {
    expect(seedOnboardingMode(undefined)).toBe('general')
    expect(seedOnboardingMode(null)).toBe('general')
    expect(seedOnboardingMode({})).toBe('general')
    expect(seedOnboardingMode({ mode: '' })).toBe('general')
    expect(seedOnboardingMode({ mode: 'my-custom-mode' })).toBe('general')
  })

  it('only writes the persona when the user picked a card', () => {
    const source = experience
    expect(source).toMatch(/useState<ConversationMode>\(\(\) => seedOnboardingMode\(settings\)\)/)
    expect(source).toMatch(/modeTouchedRef/)
    expect(source).toMatch(/mode: modeTouchedRef\.current \? mode : undefined/)
    expect(source).toMatch(/\.\.\.\(mode \? \{ mode \} : \{\}\)/)
  })
})

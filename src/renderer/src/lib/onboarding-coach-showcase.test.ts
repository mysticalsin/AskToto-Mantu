import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { readModuleSource } from '../../../test-helpers/module-source'
import { OnboardingCoachShowcase } from '../components/onboarding/OnboardingCoachShowcase'
import {
  COACH_SHOWCASE_CUE_MS,
  COACH_SHOWCASE_DISC_MS,
  COACH_SHOWCASE_SLIDE_IN_MS,
  ONBOARDING_COACH_CAPTION,
  ONBOARDING_COACH_CUE,
  ONBOARDING_COACH_CUE_LATE,
  ONBOARDING_COACH_HEADING,
  ONBOARDING_COACH_LEAD,
  coachShowcaseAfterSlide,
  coachShowcaseInitialPhase
} from './onboarding-coach-showcase'

const css = readFileSync(join(__dirname, '../styles/onboarding-coach-showcase.css'), 'utf8')
const experience = readModuleSource(__dirname, '../components/OnboardingExperience').text

describe('onboarding coach showcase, presented on the coach step', () => {
  const restoreWindow: Array<() => void> = []
  afterEach(() => {
    while (restoreWindow.length) restoreWindow.pop()?.()
  })

  it('names the coach as a right-edge slide and never as a setting to pick', () => {
    expect(ONBOARDING_COACH_HEADING).toBe('You have a coach')
    expect(ONBOARDING_COACH_LEAD).toMatch(/lives on the right/i)
    // The same screen says the coach is off until turned on, so the lead must not deny it is a choice.
    expect(ONBOARDING_COACH_LEAD).not.toMatch(/not a setting/i)
    expect(ONBOARDING_COACH_LEAD).not.toMatch(/choose the top/i)
    expect(ONBOARDING_COACH_CAPTION).toMatch(/slides in from the right/i)
    expect(ONBOARDING_COACH_CUE).toBe('Who they are, and what came up before.')
    expect(ONBOARDING_COACH_CUE).not.toMatch(/what to say/i)
    expect(ONBOARDING_COACH_LEAD).toMatch(/customer context/i)
    expect(ONBOARDING_COACH_CUE_LATE).toMatch(/transcript/i)
    expect(ONBOARDING_COACH_CUE_LATE).toMatch(/questions/i)
    const copy = [
      ONBOARDING_COACH_HEADING,
      ONBOARDING_COACH_LEAD,
      ONBOARDING_COACH_CAPTION,
      ONBOARDING_COACH_CUE,
      ONBOARDING_COACH_CUE_LATE
    ].join(' ')
    expect(copy).not.toMatch(/\u2014/)
  })

  it('slides in on its own and settles immediately when motion is reduced', () => {
    expect(COACH_SHOWCASE_SLIDE_IN_MS).toBeGreaterThanOrEqual(320)
    expect(COACH_SHOWCASE_SLIDE_IN_MS).toBeLessThanOrEqual(380)
    expect(COACH_SHOWCASE_DISC_MS).toBeGreaterThanOrEqual(320)
    expect(COACH_SHOWCASE_DISC_MS).toBeLessThanOrEqual(380)
    expect(COACH_SHOWCASE_CUE_MS).toBe(180)
    expect(coachShowcaseInitialPhase(false)).toBe('in')
    expect(coachShowcaseInitialPhase(true)).toBe('settled')
    expect(coachShowcaseAfterSlide('in')).toBe('settled')
    expect(coachShowcaseAfterSlide('settled')).toBe('settled')
  })

  it('renders the coach drawer on the right with no placement control', () => {
    const markup = renderToStaticMarkup(createElement(OnboardingCoachShowcase))
    expect(markup).toContain('You have a coach')
    expect(markup).toContain('data-coach-showcase="right"')
    expect(markup).toContain('data-coaching-section="showcase"')
    expect(markup).toContain('data-coach-drawer="true"')
    expect(markup).toContain('data-edge-drawer="true"')
    expect(markup).toContain('data-mid-disc="right"')
    expect(markup).toContain('data-top-bar-preview="transcript"')
    expect(markup).toContain('data-coach-caption="right"')
    expect(markup).toContain('data-appearance-phase="in"')
    expect(markup).toContain('onboard-coach-showcase__drawer--in')
    expect(markup).toContain('Who they are, and what came up before.')
    expect(markup).not.toMatch(/what to say/i)
    expect(markup).not.toContain('role="radio"')
    expect(markup).not.toContain('<button')
    expect(markup).not.toContain('Where should Métis sit?')
    expect(markup).not.toContain('Overlay position')
  })

  it('settles the drawer on first paint when the person prefers reduced motion', () => {
    const previous = (globalThis as { window?: unknown }).window
    ;(globalThis as { window?: { matchMedia: (query: string) => { matches: boolean } } }).window = {
      matchMedia: (query: string) => ({ matches: query.includes('reduce') })
    }
    restoreWindow.push(() => {
      if (previous === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = previous
    })
    const markup = renderToStaticMarkup(createElement(OnboardingCoachShowcase))
    expect(markup).toContain('data-appearance-phase="settled"')
    expect(markup).toContain('onboard-coach-showcase__drawer--settled')
    expect(markup).not.toContain('onboard-coach-showcase__drawer--in')
  })

  it('animates the drawer in from off the right edge and respects reduced motion', () => {
    expect(css).toMatch(/translateX\(110%\)/)
    expect(css).toMatch(/onboard-coach-slide-in 360ms var\(--ease-spring\) both/)
    expect(css).toMatch(/onboard-coach-disc-in 360ms var\(--ease-spring\)/)
    expect(css).toMatch(/onboard-coach-cue-in 180ms var\(--ease-spring\)/)
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/)
    expect(css).toMatch(/pointer-events:\s*none/)
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
  })

  it('mounts the slide on the coach step, after the off-by-default coach scene', () => {
    const coachAt = experience.indexOf("scene === 'coach'")
    const scene = experience.slice(coachAt)
    const choiceAt = scene.indexOf('<OnboardingCoachScene')
    const slideAt = scene.indexOf('<OnboardingCoachShowcase')
    expect(coachAt).toBeGreaterThan(-1)
    expect(choiceAt).toBeGreaterThan(-1)
    expect(slideAt).toBeGreaterThan(choiceAt)
    expect(experience).toMatch(/scene === 'coach' \? ' onboard-root--coach'/)
    expect(experience).not.toMatch(/OnboardingSkip|Skip setup/)
  })
})

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readAppCss } from '../../../../scripts/lib/read-app-css.mjs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { HeroWelcome } from '../components/OnboardingWelcomeScene'
import { readModuleSource } from '../../../test-helpers/module-source'
import {
  ONBOARDING_BAR_LAND_GAIN,
  ONBOARDING_PORTAL_CLOSE_GAIN,
  ONBOARDING_PORTAL_OPEN_GAIN
} from './onboarding-portal'
import { ONBOARDING_MUSIC_ENVELOPE_FLOOR, ONBOARDING_MUSIC_GAIN, onboardingMusicLoopEnvelope } from './onboarding-music'

const experience = readFileSync(join(__dirname, '../components/OnboardingExperience.tsx'), 'utf8')
const demo = readFileSync(join(__dirname, '../components/OnboardingDemoScene.tsx'), 'utf8')
const footer = readModuleSource(__dirname, '../components/OnboardingDemoFooter').text
const footerLib = readModuleSource(__dirname, './onboarding-demo-footer').text
const css = readAppCss()

function actSlice(src: string, start: string, end: string): string {
  const a = src.indexOf(start)
  const b = src.indexOf(end, a + 1)
  return src.slice(a, b > a ? b : undefined)
}

describe('Apple-grade quality bar — PR 66 re-pass', () => {
  it('Aria is audible under portal OPEN; mute still zeros; portal does not pause the bed', () => {
    const first = onboardingMusicLoopEnvelope(0, 300) * ONBOARDING_MUSIC_GAIN
    expect(ONBOARDING_MUSIC_ENVELOPE_FLOOR).toBeCloseTo(0.48, 8)
    expect(first).toBeGreaterThan(0.12)
    expect(first).toBeLessThan(ONBOARDING_PORTAL_OPEN_GAIN)
    expect(experience).toMatch(/music\.start\(\)\s*playPortalOpen\(music\.muted\)\s*music\.start\(\)/)
    expect(experience).toMatch(/onboard-mute/)
  })

  it('springs are Vibe Island, not toy CSS; bar-land quieter than OPEN/CLOSE', () => {
    const mark = css.slice(css.indexOf('@keyframes onboard-mark-land'), css.indexOf('.onboard-mark-land {'))
    expect(mark).toMatch(/scale\(0\.9\)/)
    expect(mark).toMatch(/scale\(1\.03\)/)
    expect(mark).not.toMatch(/scale\(0\.72\)/)
    expect(mark).not.toMatch(/scale\(1\.08\)/)
    expect(css).toMatch(/\.onboard-mark-land \{\s*animation: onboard-mark-land 520ms/)
    const pop = css.slice(css.indexOf('@keyframes onboard-pop-in'), css.indexOf('.onboard-pop-in {'))
    expect(pop).toMatch(/translateY\(8px\)/)
    expect(pop).not.toMatch(/scale\(/)
    expect(css).toMatch(/\.onboard-persona:hover \{[\s\S]*?scale\(1\.02\)/)
    expect(css).not.toMatch(/\.onboard-persona:hover \{[\s\S]*?scale\(1\.03\)/)
    const landStart = css.indexOf('@keyframes metis-bar-land')
    const land = css.slice(landStart, css.indexOf('html.metis-bar-land .aw-widget', landStart))
    expect(land).toMatch(/scale\(0\.92\) translateY\(-8px\)/)
    expect(land).not.toMatch(/clip-path/)
    expect(ONBOARDING_BAR_LAND_GAIN).toBeLessThan(ONBOARDING_PORTAL_CLOSE_GAIN)
    expect(ONBOARDING_BAR_LAND_GAIN).toBeLessThan(ONBOARDING_PORTAL_OPEN_GAIN)
  })

  it('Continue / Next / Set me up sit outside scene-enter on first paint of that act', () => {
    const hero = renderToStaticMarkup(createElement(HeroWelcome, { onBegin: () => {} }))
    const nextAt = hero.indexOf('class="onboard-cta')
    const heroCta = hero.slice(nextAt, hero.indexOf('</button>', nextAt))
    expect(heroCta).toMatch(/\bNext\b/)
    expect(heroCta).not.toMatch(/fade-up/)
    expect(heroCta).not.toMatch(/onboard-glass/)
    expect(heroCta).not.toMatch(/animationDelay/)
    expect(hero.indexOf('class="scene-enter')).toBeLessThan(nextAt)
    expect(hero.lastIndexOf('</div>', nextAt)).toBeGreaterThan(hero.indexOf('class="scene-enter'))

    // FITO-185-P keep-alive: slice problem scene block, not the video ternary.
    const problem = actSlice(experience, "scene === 'problem' && (", "scene === 'reveal' && (")
    expect(problem).toMatch(/scene-enter/)
    expect(problem.search(/>\s*Continue\s*</)).toBeGreaterThan(problem.lastIndexOf('scene-enter'))

    const footerAt = demo.indexOf('<OnboardingDemoFooter')
    expect(demo).toMatch(/scene-enter/)
    expect(footerAt).toBeGreaterThan(demo.lastIndexOf('scene-enter'))
    expect(footer).not.toMatch(/scene-enter/)
    expect(footerLib).toContain("'Replay the step'")
    expect(footerLib).toContain("'Next'")
    expect(demo).not.toMatch(/>\s*Set me up\s*</)
    expect(demo).toMatch(/demoNextLeavesTour\(beat\)/)
    expect(demo).not.toMatch(/\{hasNext && \(/)
  })

  it('hero video is hero-only; KineticGrid stays after Next', () => {
    expect(experience).toMatch(/scene === 'hero' && <OnboardingHeroVideo/)
    expect(experience).not.toMatch(/scene === 'hero' \|\| scene === 'problem' \|\| scene === 'reveal'/)
    expect(css).toMatch(/\.onboard-cta \{[\s\S]*?opacity:\s*1/)
    expect(css).toMatch(/\.onboard-cta \{[\s\S]*?pointer-events:\s*auto/)
  })
})

describe('G56 interview quality bar', () => {
  const sources = ['../components/OnboardingInterviewScene', '../../../shared/onboarding-interview']
  const texts = sources.map((specifier) => readModuleSource(__dirname, specifier).text)

  it('collapses interview motion under prefers-reduced-motion', () => {
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.onboard-interview \* \{\s*animation: none;\s*transition: none;/
    )
  })

  it('animates the new scenes with transform and opacity only', () => {
    const start = css.indexOf('/* G56 role interview')
    const block = css.slice(start, css.indexOf('@media (prefers-reduced-motion: reduce)', start))
    expect(block.length).toBeGreaterThan(100)
    expect(block).not.toMatch(/filter:|blur\(|scale\(|infinite/)
  })

  it('has no em dash in the new copy', () => {
    for (const text of texts) expect(text).not.toContain('—')
  })

  it('creates the default assistants without a team slide', () => {
    const scene = texts[0]
    expect(scene).toContain('createDefaultAssistants')
    expect(scene).toContain('startedRef.current = false')
    expect(scene).not.toContain('Not now')
    expect(scene).not.toMatch(/Here[’']s your team/)
  })
})

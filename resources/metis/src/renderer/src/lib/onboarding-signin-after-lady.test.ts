/**
 * Lady (coach) stays the first screen. Next is what reaches Sign-to-Metis.
 * That login screen has no Skip and no finish-without-sign-in path.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { AuthStatus, SignInResult } from '@shared/ipc'
import { OnboardingSignInScene } from '../components/OnboardingSignInScene'
import { readModuleSource } from '../../../test-helpers/module-source'
import { ONBOARDING_SCENES, screenAfterLadyNext } from './onboarding-flow'

vi.mock('../components/MantuLogo', () => ({ MantuLogo: () => null }))
vi.mock('../components/AgentStatus', () => ({ AgentStatus: () => null, InlineOrb: () => null }))

const signInStatus: AuthStatus = {
  configured: true,
  signedIn: false,
  enforced: true,
  domain: 'example.invalid'
}
const onSignIn = vi.fn(async (): Promise<SignInResult> => ({ ok: true, configured: true }))

function readAppSurface(): string {
  const parts = ['AppGates', 'useOverlayChrome', 'useGlobalHotkeys', 'BarContainer']
  return parts
    .map((name) => readModuleSource(__dirname, `../features/bar/${name}`).text)
    .concat(readModuleSource(__dirname, '../App').text)
    .join('\n')
    .replace(/\r\n/g, '\n')
}

const renderer = join(__dirname, '..')
const src = (rel: string): string => readFileSync(join(renderer, rel), 'utf8')

describe('order stays lady, Next, then Sign-to-Metis', () => {
  it('hero is still the fresh scene and Next still advances toward the problem scene', () => {
    const experience = src('components/OnboardingExperience.tsx')
    const welcome = src('components/OnboardingWelcomeScene.tsx')
    expect(experience).toMatch(/useState<Scene>\(\(\) => \(resumeSetupAtLoad\(\) \? 'setup' : 'hero'\)\)/)
    expect(welcome).toMatch(/>\s*Next\s*</)
    expect(experience).toMatch(/setScene\('problem'\)/)
    expect(experience).not.toMatch(/setScene\('sign-in'\)/)
  })

  it('shows Sign-to-Metis only after the lady, and only while Microsoft sign-in is required', () => {
    const experience = src('components/OnboardingExperience.tsx')
    const gate = experience.slice(
      experience.indexOf('screenAfterLadyNext(signInRequired)'),
      experience.indexOf('<OnboardingHeroVideo')
    )
    expect(gate).toMatch(/screenAfterLadyNext\(signInRequired\) === 'sign-in'/)
    expect(gate).toMatch(/scene !== 'hero'/)
    expect(gate).toMatch(/<OnboardingSignInScene/)
    expect(gate).not.toMatch(/onSkip/)
    expect(gate).not.toMatch(/Skip for now/)
    expect(gate).not.toMatch(/Set up later/)
    expect(gate).not.toMatch(/<OnboardingSkip/)
    expect(gate).not.toMatch(/onDismiss/)
    expect(gate).not.toMatch(/Close onboarding/)
    expect(readModuleSource(__dirname, '../components/OnboardingSignInScene').text).toContain('<SignInWall')
    const html = renderToStaticMarkup(createElement(OnboardingSignInScene, { authStatus: signInStatus, onSignIn }))
    expect(screenAfterLadyNext(true)).toBe('sign-in')
    for (const scene of ONBOARDING_SCENES) {
      if (scene === 'hero') continue
      expect(gate, scene).not.toMatch(new RegExp(`scene === '${scene}'`))
      expect(html, scene).toContain('Sign in to Métis')
      expect(html, scene).toContain('Sign in with Microsoft')
      expect(html, scene).not.toMatch(/Skip/)
      expect(html, scene).not.toMatch(/Close/)
      expect(html, scene).not.toMatch(/onboard-close/)
    }
  })
})

describe('Skip is gone from Sign-to-Metis', () => {
  it('the ship wall has no Skip control and no finish-without-sign-in callback', () => {
    const wall = src('components/SignInWall.tsx')
    const app = readAppSurface()
    expect(wall).toContain('Sign in to Métis')
    expect(wall).toContain('Sign in with Microsoft')
    expect(wall).not.toMatch(/Skip for now/)
    expect(wall).not.toMatch(/onSkip/)
    expect(wall).not.toMatch(/skipMicrosoftSignIn/)
    expect(app).not.toMatch(/skipMicrosoftSignIn/)
    expect(app).not.toMatch(/onSkip=/)
    expect(app).toMatch(
      /if \(signInRequired && auth\.status && DEMO == null && !onboardingBoot\) return signInGate\(auth\.status\)/
    )
  })

  it('first-run onboarding has no Skip anywhere (owner decision 2026-11-24, supersedes D-27/G56)', () => {
    const experience = src('components/OnboardingExperience.tsx')
    expect(experience).not.toMatch(/OnboardingSkip/)
    expect(experience).not.toMatch(/Skip setup/)
    expect(experience).not.toMatch(/canSkipOnboarding/)
    expect(experience).not.toMatch(/onboarding-skip/)
  })
})

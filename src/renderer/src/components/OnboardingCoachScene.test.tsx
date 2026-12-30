import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  coachSettingsPatch,
  sceneAfterAppearance,
  sceneAfterCoach,
  sceneAfterInterview,
  sceneAfterLicense,
  sceneAfterPersonalize,
  sceneAfterReveal,
  sceneAfterSetup,
  type OnboardingScene
} from '../lib/onboarding-flow'
import { COACH_SCENE_LINES, COACH_SCENE_TITLE, OnboardingCoachScene } from './OnboardingCoachScene'

const SRC = readFileSync(join(__dirname, 'OnboardingExperience.tsx'), 'utf8')
const html = renderToStaticMarkup(<OnboardingCoachScene onContinue={() => {}} />)

describe('onboarding Coach scene', () => {
  it('is mounted in the tour and reachable right after the demo', () => {
    expect(SRC).toMatch(/scene === 'coach' && \(\s*<OnboardingCoachScene/)
    expect(sceneAfterReveal()).toBe('coach')
    expect(sceneAfterCoach()).toBe('appearance')
  })

  it('names the coach and says it is off, consent-gated and right-edge', () => {
    expect(html).toContain(COACH_SCENE_TITLE)
    expect(COACH_SCENE_TITLE).toMatch(/right edge/)
    expect(html).toMatch(/off until you turn it on/)
    expect(html).toMatch(/meeting audio after you consent/)
    expect(html).toMatch(/who the customer is/i)
    expect(html).toMatch(/earlier meetings/i)
    expect(html).toMatch(/only when you switch those sources on/i)
    expect(html).not.toMatch(/what to say|ask the coach|success stor/i)
    expect(COACH_SCENE_LINES).toHaveLength(2)
    expect(html).not.toContain('suggests the next line')
    expect(html).not.toContain('follow-ups while you talk')
    expect(html).not.toContain('question to ask')
    expect(html).toContain('data-testid="coach-edge-preview"')
    expect(html).not.toMatch(/[—–]/)
  })

  it('offers one choice with identical button styles, later preselected, and the usual Continue', () => {
    const buttons = [...html.matchAll(/<button[^>]*>/g)].map((m) => m[0])
    expect(buttons).toHaveLength(3)
    const [later, now, next] = buttons
    const cls = (b: string) => /class="([^"]*)"/.exec(b)?.[1]
    expect(cls(later)).toBe(cls(now))
    expect(later).toContain('aria-pressed="true"')
    expect(now).toContain('aria-pressed="false"')
    expect(cls(next)).toBe('onboard-cta no-drag focus-ring')
    expect(html).toMatch(/Turn on later<\/button><button[^>]*>(<svg.*?<\/svg>)?Turn on now<\/button>/)
  })

  it('shows the choice equally: no accent fill on one button, a check only on the chosen one', () => {
    const [later, now] = [...html.matchAll(/<button[^>]*>.*?<\/button>/g)].map((m) => m[0])
    const cls = (b: string) => /class="([^"]*)"/.exec(b)?.[1] ?? ''
    expect(cls(later)).not.toMatch(/aria-pressed:/)
    expect(cls(now)).not.toMatch(/aria-pressed:/)
    expect(later).toContain('data-chosen="true"')
    expect(now).toContain('data-chosen="false"')
    // Same box in both: the check's room is reserved, so the two buttons are the same size.
    expect(later).toMatch(/<svg/)
    expect(now).toMatch(/<svg/)
    expect(now).toMatch(/opacity-0/)
    expect(later).not.toMatch(/opacity-0/)
  })

  it('tells the window controls when sign-in is missing, on every step', () => {
    expect(SRC.match(/<OnboardingWindowControls signedOut=\{signInRequired\} \/>/g)).toHaveLength(2)
  })

  it('has no Skip control', () => {
    expect(html).not.toMatch(/skip/i)
  })

  it('keeps the coach off by default and on only for "Turn on now"', () => {
    expect(coachSettingsPatch('later')).toBeNull()
    expect(coachSettingsPatch('now')).toEqual({ liveCoach: true })
  })

  it('shows a coach that is already on as on, and "Turn on later" switches it off', () => {
    const on = renderToStaticMarkup(<OnboardingCoachScene liveCoach onContinue={() => {}} />)
    const [later, now] = [...on.matchAll(/<button[^>]*>/g)].map((m) => m[0])
    expect(now).toContain('aria-pressed="true"')
    expect(later).toContain('aria-pressed="false"')
    expect(on).not.toContain('off until you turn it on')
    expect(on).toContain('It is on')
    expect(coachSettingsPatch('later', true)).toEqual({ liveCoach: false })
    expect(SRC).toContain('liveCoach: settings?.liveCoach')
  })

  it('shows a coach the company locked as it is, offers no change and says who decided', () => {
    for (const on of [true, false]) {
      const locked = renderToStaticMarkup(
        <OnboardingCoachScene liveCoach={on} managedKeys={['liveCoach']} onContinue={() => {}} />
      )
      const [later, now, next] = [...locked.matchAll(/<button[^>]*>/g)].map((m) => m[0])
      expect(later).toContain('disabled=""')
      expect(now).toContain('disabled=""')
      expect(next).not.toContain('disabled=""')
      expect(locked).toContain('Managed by your organization')
      expect(locked).not.toContain('until you turn it on')
      expect(locked).toContain(on ? 'It is on.' : 'It is off.')
    }
    expect(SRC).toContain('managedKeys: settings?.managedKeys')
  })

  it('keeps the other scenes in their order: the Coach is the only insertion', () => {
    const walk: OnboardingScene[] = ['reveal']
    for (const next of [sceneAfterReveal, sceneAfterCoach, sceneAfterAppearance, sceneAfterSetup]) {
      walk.push(next())
    }
    walk.push(sceneAfterPersonalize(true, true), sceneAfterInterview(true), sceneAfterLicense())
    expect(walk).toEqual(['reveal', 'coach', 'appearance', 'setup', 'personalize', 'interview', 'license', 'ready'])
    expect(walk.filter((s) => s !== 'coach')).toEqual([
      'reveal',
      'appearance',
      'setup',
      'personalize',
      'interview',
      'license',
      'ready'
    ])
    expect(sceneAfterPersonalize(false, false)).toBe('ready')
  })
})

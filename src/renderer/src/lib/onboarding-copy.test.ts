import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

const files = [
  join(__dirname, '../components/OnboardingExperience.tsx'),
  join(__dirname, './onboarding-demo.ts'),
  join(__dirname, './persona-vibe.ts'),
  join(__dirname, './onboarding-tell-the-room.ts'),
  join(__dirname, './onboarding-portal.ts'),
  join(__dirname, './onboarding-appearance.ts'),
  join(__dirname, '../components/OnboardingAppearance.tsx')
]

describe('onboarding user-facing copy — no em dash (U+2014)', () => {
  it('strips U+2014 from OnboardingExperience, onboarding-demo, and helper pins', () => {
    for (const path of files) {
      const body = stripComments(readFileSync(path, 'utf8'))
      expect(body, path).not.toMatch(/\u2014/)
    }
    const helpers = readFileSync(join(__dirname, '../components/Onboarding.helpers.test.ts'), 'utf8')
    expect(helpers).toMatch(/Ready: Claude · Anthropic configured/)
    expect(helpers).not.toMatch(/Ready —/)
  })

  it('does not render the personalize one-pick lead', () => {
    const source = stripComments(readFileSync(files[0], 'utf8'))
    expect(source).toContain('How should Métis show up?')
    expect(source).not.toContain('One pick shapes how it listens')
    expect(source).not.toContain('what it says next')
    expect(source).not.toContain('Change it anytime in Settings.')
  })

  it('keeps sign-in and coach chrome and drops only the personalize lead', () => {
    const source = readFileSync(files[0], 'utf8')
    expect(source.match(/<OnboardingWindowControls \/>/g)).toHaveLength(2)
    expect(source).toContain('<OnboardingCoachShowcase />')
    expect(source).toContain("scene === 'coach' ? ' onboard-root--coach'")
    expect(source).toContain('onBack={() => setScene(sceneBeforeReveal())}')
    expect(source).toContain('speech pack bridge missing')
    expect(source).toMatch(/Promise\.resolve\(\)\s*\.then/)
    expect(source).toContain('window.toto?.speechPackState')
    expect(source).toContain("typeof read !== 'function'")
    expect(source).not.toMatch(/window\.toto\s*\.speechPackState\s*\(/)
    expect(source).not.toContain('One pick shapes')
    const joined =
      'className="onboard-root relative z-10 flex h-full w-full select-none flex-col ' +
      'items-center overflow-hidden px-10 text-center"'
    expect(joined.length).toBeGreaterThan(120)
    expect(source).not.toContain(joined)
  })

  it('MQA-304 — directs a licence-only first run to the working Identity activation', () => {
    const source = stripComments(readFileSync(files[0], 'utf8'))
    expect(source).toContain('Settings → Account')
    expect(source).not.toContain('Settings → Identity')
    expect(source).toContain('automatic summaries and answers')
    expect(source).not.toContain("Métis's built-in Cloudflare, no key needed")
  })
})

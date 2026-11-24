import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CHAT_OVERLAY_PLACEMENTS, OVERLAY_PLACEMENTS } from '@shared/overlay-placement'

const root = join(__dirname, '..')
const read = (rel: string, kind = 'tsx'): string => readFileSync(join(root, `${rel}.${kind}`), 'utf8')

const demo = read('components/OnboardingDemoScene')
const code = read('components/OnboardingCodeSection')
const experience = read('components/OnboardingExperience')
const picker = read('components/OverlayPlacementPicker')
const settings = read('features/settings/SettingsRoot')
const dock = read('components/WalkthroughCoachDock')
const sidecar = read('components/RightEdgeSidecar')
const app = read('App')

describe('HAM-MET-001 OB-FOOT shared footer', () => {
  const strip = demo.slice(demo.indexOf('OB-FOOT shared by all four parts'))

  it('OB-FOOT-1 every part offers Previous, Replay the step, and Next', () => {
    expect(demo).not.toContain('beat === 0 ?')
    expect(demo).not.toContain('OB-FOOT later beats')
    expect(strip).toContain('Previous')
    expect(strip).toContain('Replay the step')
    expect(strip).toMatch(/>\s*Next\s*</)
  })

  it('OB-FOOT-2 the strip has no Pause demo, Set me up, or second control group', () => {
    expect(strip).not.toContain('Pause demo')
    expect(strip).not.toContain('Resume demo')
    expect(strip).not.toContain('Set me up')
    expect(strip).not.toContain('Continue onboarding')
    expect(strip).not.toContain('CoachingSection')
  })

  it('OB-FOOT-3 last-part Next still leaves the tour', () => {
    expect(strip).toContain('demoNextLeavesTour(beat)')
    expect(strip).toContain('onContinue()')
  })
})

describe('HAM-MET-003 OB-CODE restored Code section', () => {
  it('OB-CODE-1 mounts the Code section on the setup scene', () => {
    expect(experience).toContain('<OnboardingCodeSection')
    expect(experience).toMatch(/scene === 'setup'/)
    expect(code).toContain('aria-label="Code"')
    expect(code).toContain('>Code<')
  })

  it('OB-CODE-2 keeps the connect copy and the No key needed badge', () => {
    expect(code).toContain('No key needed')
    expect(code).toContain('Already use Claude Code or Codex in your terminal? Connect it.')
    expect(code).toContain('Nothing extra to pay, nothing to paste.')
  })

  it('OB-CODE-3 shows a Terminal visual', () => {
    expect(code).toContain('<Terminal')
  })

  it('OB-CODE-4 drives the real CLI detect, install, and test flow', () => {
    expect(code).toContain('createCliCardFlow')
    expect(code).toContain('flow.startSetup')
    expect(code).toContain('flow.runInstall')
    expect(code).toContain('flow.connect')
    expect(code).toContain('cliDetect')
    expect(read('features/settings/cli-card-flow', 'ts')).toContain('cliTest')
  })

  it('OB-CODE-5 locks through providerTileDisabledReason and proves Connected with canShowConnected', () => {
    expect(code).toContain('providerTileDisabledReason')
    expect(code).toContain('canShowConnected')
    expect(code).not.toMatch(/cliConnected\[id\][\s\S]{0,80}Connected/)
  })
})

describe('chat overlay, Coaching, and the post-sign-in kinetic bed', () => {
  it('keeps right-edge for the coach and removes it from the chat position picker', () => {
    expect(OVERLAY_PLACEMENTS).toEqual(['top-center', 'right-edge'])
    expect(CHAT_OVERLAY_PLACEMENTS).toEqual(['top-center'])
    expect(picker).toContain('CHAT_OVERLAY_PLACEMENTS.map')
    expect(picker).not.toContain('Right edge')
    expect(picker).not.toContain('Drag it up or down')
  })

  it('keeps the coach as a right-edge showcase, not a settings option', () => {
    expect(settings).not.toContain('CoachingSection')
    expect(settings).not.toContain("'Coaching'")
    expect(dock).toContain('data-coach-dock="right"')
    expect(dock).toContain('<WalkthroughCoachHost />')
    expect(sidecar).not.toContain('<WalkthroughCoachHost />')
    const boot = app.indexOf('if (onboardingBoot && DEMO == null)')
    const dockAt = app.indexOf('<WalkthroughCoachDock')
    expect(boot).toBeGreaterThan(-1)
    expect(dockAt).toBeGreaterThan(boot)
  })

  it('mounts KineticGrid after the lady beat and keeps the hero video on hero only', () => {
    expect(experience).toContain("scene === 'hero' && <OnboardingHeroVideo")
    expect(experience).not.toMatch(/scene === 'hero' \|\| scene === 'problem' \|\| scene === 'reveal'/)
    expect(experience).toContain('shouldMountKineticGrid(scene) && <KineticGrid')
    expect(experience).not.toContain('<OnboardingStarfield')
  })
})

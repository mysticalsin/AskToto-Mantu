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
const coaching = read('features/settings/CoachingSection')
const dock = read('components/WalkthroughCoachDock')
const sidecar = read('components/RightEdgeSidecar')
const app = read('App')

function between(source: string, start: string, end: string): string {
  const at = source.indexOf(start)
  const stop = source.indexOf(end, at + start.length)
  expect(at).toBeGreaterThan(-1)
  expect(stop).toBeGreaterThan(at)
  return source.slice(at, stop)
}

describe('HAM-MET-001 OB-FOOT first-page footer', () => {
  const first = between(demo, 'OB-FOOT first page', 'OB-FOOT later beats')

  it('OB-FOOT-1 first page offers Previous, Replay the step, and Next', () => {
    expect(demo).toContain('beat === 0')
    expect(first).toContain('Previous')
    expect(first).toContain('Replay the step')
    expect(first).toMatch(/>\s*Next\s*</)
  })

  it('OB-FOOT-2 first page has no Pause demo, Set me up, or second control group', () => {
    expect(first).not.toContain('Pause demo')
    expect(first).not.toContain('Resume demo')
    expect(first).not.toContain('Set me up')
    expect(first).not.toContain('Continue onboarding')
  })

  it('OB-FOOT-3 later beats still expose Set me up and Pause demo', () => {
    const later = demo.slice(demo.indexOf('OB-FOOT later beats'))
    expect(later).toContain('Pause demo')
    expect(later).toContain('Set me up')
    expect(later).toContain('Replay this step')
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

  it('exposes Coaching under Mode & display and docks the coach on the right', () => {
    expect(settings).toContain('<CoachingSection />')
    expect(settings).toContain("'Coaching'")
    expect(coaching).toContain('title="Coaching"')
    expect(coaching).toContain('right edge')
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

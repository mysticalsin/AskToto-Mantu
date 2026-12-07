import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CHAT_OVERLAY_PLACEMENTS, OVERLAY_PLACEMENTS } from '@shared/overlay-placement'
import { readModuleSource } from '../../../test-helpers/module-source'

const root = join(__dirname, '..')
const read = (rel: string, kind = 'tsx'): string => readFileSync(join(root, `${rel}.${kind}`), 'utf8')

const demo = read('components/OnboardingDemoScene')
const footerLib = read('lib/onboarding-demo-footer', 'ts')
const experience = read('components/OnboardingExperience')
const picker = read('components/OverlayPlacementPicker')
const settings = read('features/settings/SettingsRoot')
const dock = read('components/WalkthroughCoachDock')
const sidecar = read('components/RightEdgeSidecar')
const parts = ['AppGates', 'useOverlayChrome', 'useGlobalHotkeys', 'BarContainer']
const app = parts
  .map((name) => readModuleSource(__dirname, `../features/bar/${name}`).text)
  .concat(readModuleSource(__dirname, '../App').text)
  .join('\n')

describe('HAM-MET-001 OB-FOOT shared footer', () => {
  const strip = demo.slice(demo.indexOf('OB-FOOT shared by all four parts'))

  it('OB-FOOT-1 every part offers Previous, Replay the step, and Next', () => {
    expect(demo).not.toContain('beat === 0 ?')
    expect(demo).not.toContain('OB-FOOT later beats')
    expect(strip).toContain('<OnboardingDemoFooter')
    expect(footerLib).toContain("'Previous'")
    expect(footerLib).toContain("'Replay the step'")
    expect(footerLib).toContain("'Next'")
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

describe('HAM-MET-003 OB-CODE one Connect CLI row', () => {
  const card = read('components/AiConnectCard')
  it('OB-CODE-1 the setup scene hosts the one AI card and no separate Code section', () => {
    expect(experience).toContain('<AiConnectCard')
    expect(experience).not.toContain('OnboardingCodeSection')
    expect(experience).toMatch(/scene === 'setup'/)
  })

  it('OB-CODE-2 one button, no separate Claude Code / Codex connect buttons', () => {
    expect(card).toContain('Connect CLI')
    expect(card).not.toMatch(/Connect (Claude Code|Codex)/)
    expect(experience).not.toMatch(/Connect (Claude Code|Codex)/)
  })

  it('OB-CODE-3 detects read-only, never installs: How to install only', () => {
    expect(card).toContain('aiClisDetect')
    expect(card).toContain('aiClisConnect')
    expect(card).toContain('How to install')
    expect(card).not.toMatch(/cliInstall|installCli|runInstall/)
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

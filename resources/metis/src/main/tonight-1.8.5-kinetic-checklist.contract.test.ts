/**
 * Release gate: every Métis release must retain the KineticGrid integration.
 * Pre-Kinetic tips (615e5fa / 13092a3 without 92e9d0d) fail this file.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readAppCss } from '../../scripts/lib/read-app-css.mjs'
import { describe, expect, it } from 'vitest'
import { AI_CLI_TOOLS, isUsableAiCli } from '@shared/ai-clis'
import { readModuleSource } from '../test-helpers/module-source'

function readAppSurface(): string {
  const parts = ['AppGates', 'useOverlayChrome', 'useGlobalHotkeys', 'BarContainer']
  return parts
    .map((name) => readModuleSource(__dirname, `../renderer/src/features/bar/${name}`).text)
    .concat(readModuleSource(__dirname, '../renderer/src/App').text)
    .join('\n')
    .replace(/\r\n/g, '\n')
}

const root = join(__dirname, '../..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
  version: string
  scripts: Record<string, string>
}
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as {
  version: string
  packages: Record<string, { version: string }>
}
const experience = readFileSync(join(root, 'src/renderer/src/components/OnboardingExperience.tsx'), 'utf8')
const app = readAppSurface()
const index = readFileSync(join(root, 'src/main/index.ts'), 'utf8')
// Settings is being split (M2-0071): connected-state and AI provider proofs live in moved settings sections.
const settings = [
  'features/settings/SettingsRoot.tsx',
  'features/settings/DustSetup.tsx',
  'features/settings/AiSection.tsx',
  'features/settings/IntelligenceTab.tsx'
]
  .map((file) => readFileSync(join(root, 'src/renderer/src', file), 'utf8'))
  .join('\n')
const intel = readFileSync(join(root, 'src/main/intelligence.ts'), 'utf8')
const intelButton = readFileSync(join(root, 'intelligence/src/components/IntelligenceUpdateButton.tsx'), 'utf8')
const orb = readFileSync(join(root, 'src/shared/overlay-orb.ts'), 'utf8')
const chrome = readFileSync(join(root, 'src/shared/overlay-chrome.ts'), 'utf8')
const geometry = readFileSync(join(root, 'src/main/island/geometry.ts'), 'utf8')
const jarvis = readFileSync(join(root, 'src/renderer/src/lib/jarvis-orb.ts'), 'utf8')
const flow = readFileSync(join(root, 'src/renderer/src/lib/onboarding-flow.ts'), 'utf8')
const kinetic = readFileSync(join(root, 'src/renderer/src/lib/onboarding-kinetic-grid.ts'), 'utf8')
const css = readAppCss()

describe('KineticGrid release checklist', () => {
  it('1 KineticGrid after lady, no Skip, Ready-only done, no rotating stripe wash', () => {
    expect(existsSync(join(root, 'src/renderer/src/components/onboarding/KineticGrid.tsx'))).toBe(true)
    expect(kinetic).toMatch(/shouldMountKineticGrid/)
    // 18fc957ef derives the bed from every scene after hero. 'problem' stays in the scene list.
    expect(kinetic).toMatch(/ONBOARDING_SCENES\.filter\(/)
    expect(kinetic).toMatch(/scene !== 'hero'/)
    expect(kinetic).toMatch(/\(KINETIC_GRID_SCENES as readonly string\[\]\)\.includes\(scene\)/)
    expect(flow).toMatch(/export const ONBOARDING_SCENES = \[[\s\S]*?'problem'/)
    expect(experience).toMatch(/shouldMountKineticGrid\(scene\) && <KineticGrid/)
    expect(experience).toMatch(/scene === 'hero' && <OnboardingHeroVideo/)
    expect(experience).not.toMatch(/scene === 'hero' \|\| scene === 'problem' \|\| scene === 'reveal'/)
    expect(experience).not.toMatch(/Skip the tour/)
    // ASR recovery is available from Settings, so a Ready screen with consent must not freeze onboarding.
    expect(flow).toMatch(/input\.scene === 'ready' && input\.consent/)
    expect(flow).not.toMatch(/input\.scene === 'ready' && input\.asrReady/)
    expect(app).not.toMatch(/onboard-stripes/)
    expect(css).not.toMatch(/onboard-stripes/)
    expect(css).not.toMatch(/onboard-stripe-spin/)
    expect(geometry).toMatch(/isForbiddenHideParkHairline/)
    expect(index).toMatch(/hideParkWindowOpacity/)
    expect(index).toMatch(/app\.setName\('Métis'\)/)
    expect(index).not.toMatch(/Metis Tip|Métis Tip/)
    expect(geometry).toMatch(/EXCLUSIVE_ONBOARDING_BACKGROUND = '#05010A'/)
    expect(geometry).not.toMatch(/EXCLUSIVE_ONBOARDING_BACKGROUND = '#3A0B6B'/)
    expect(experience).toMatch(/lockOnboardingAudio\(\)/)
    // The fail-open latch is part of the same setup gate: polling must not re-disable Continue after
    // the bounded recovery path has made it actionable.
    expect(experience).toMatch(/setupAsrBlocksContinue\(rows, asrStatus, setupAccessFailOpen\)/)
    expect(experience).toMatch(/summarizeSetupRows\(rows\)\.allReady/)
    expect(app).toMatch(/if \(settings\?\.onboardingDone\) lockOnboardingAudio\(\)/)
  })

  it('2 exclusive onboarding cannot be dragged off-screen', () => {
    const gateStart = app.indexOf('onboardingBoot && DEMO == null')
    const gate = app.slice(gateStart, app.indexOf('Post-onboarding only:', gateStart))
    expect(gate).toMatch(/onboard-stage(?:\s+onboard-stage--portal-open)?\s+onboard-exclusive-lock/)
    expect(gate).not.toMatch(/windowDrag/)
    expect(index).toMatch(/movable: !onboardingLive/)
    expect(index).toMatch(/function moveBy[\s\S]{0,200}if \(onboardingExclusiveLive\(\)\) return/)
  })

  it('3 Hide top-edge Ask 880×120, leave parks 8×2, re-hover keeps Ask', () => {
    expect(chrome).toMatch(/ASK_REVEAL_MIN_HEIGHT_PX = 120/)
    expect(geometry).toMatch(/OVERLAY_HIDE_PARK = \{ width: 8, height: 2 \}/)
    expect(app).toMatch(/reveal-now/)
    expect(app).toMatch(/parkAfterHide/)
    const parkFx = app.slice(app.indexOf('shouldForceParkOnBecameIdle'), app.indexOf('const revealOverlay'))
    expect(parkFx).toMatch(/parkAfterHide/)
    expect(parkFx).not.toMatch(/ask\.clear/)
  })

  it('4 Settings closed does not keep a gray slab under Bar/Circle', () => {
    expect(chrome).toMatch(/export function overlayShowsSettingsSheet/)
    expect(chrome).toMatch(/return view === 'settings' && !minimized/)
    expect(index).toMatch(/function healHideGhostSlab/)
    expect(app).toMatch(/overlayShowsSettingsSheet\(view, minimized\)/)
  })

  it('5 Circle is Jakub default; Jarvis is option 2 with intense 800 pill cloud', () => {
    expect(orb).toMatch(/DEFAULT_OVERLAY_ORB_STYLE: OverlayOrbStyle = 'jakub'/)
    expect(orb).toMatch(/title: 'Circle'/)
    expect(orb).toMatch(/title: 'Sparkle'/)
    expect(jarvis).toMatch(/JARVIS_PILL_PARTICLE_COUNT = 800/)
    expect(jarvis).toMatch(/createJarvisPointSprite/)
    expect(jarvis).not.toMatch(/JARVIS_PILL_PARTICLE_COUNT = 2000/)
  })

  it('6 lockfile release versions agree exactly with package.json', () => {
    expect(lock.version).toBe(pkg.version)
    expect(lock.packages[''].version).toBe(pkg.version)
  })

  it('7 Intelligence bundle is ensured; UI says Mantu Intelligence', () => {
    expect(pkg.scripts.prebuild).toMatch(/ensure-intelligence-bundle/)
    expect(pkg.scripts.dev).toMatch(/ensure-intelligence-bundle/)
    expect(intel).toMatch(/Intelligence dashboard bundle not found/)
    expect(intelButton).toMatch(/ReactElement/)
    expect(intelButton).not.toMatch(/JSX\.Element/)
    expect(settings).toMatch(/title="Mantu Intelligence"/)
  })

  it('8 Cloudflare tile opens Operator OAuth', () => {
    expect(settings).toMatch(/connectCloudflare/)
    // 5bc3c5093f moved window.toto.cloudflareConnect into useCloudflareConnect.
    expect(settings).toMatch(/useCloudflareConnect/)
    expect(settings).toMatch(/data-cf-aig-connect/)
    expect(settings).toMatch(/Log in to Cloudflare/)
    expect(settings).toMatch(/Nothing to paste/)
    expect(settings).not.toMatch(/value=\{settings\.cloudflareBaseUrl\}/)
    expect(settings).not.toMatch(/Paste the Worker/)
    expect(settings).not.toMatch(/Connect with browser/)
    expect(settings).not.toMatch(/Sign in with Cloudflare/)
    expect(settings).not.toMatch(/cloudflareOAuth/)
  })

  it('9 PR148 Security is on this tip, not parked on a side branch', () => {
    expect(existsSync(join(root, 'docs/NETWORK-EGRESS.md'))).toBe(true)
    expect(existsSync(join(root, 'src/main/net/egress-policy.ts'))).toBe(true)
    expect(existsSync(join(root, 'src/main/net/egress-guard.ts'))).toBe(true)
    expect(existsSync(join(root, 'src/shared/question-type.ts'))).toBe(true)
    expect(index).toMatch(/installEgressGuard\(getEgressAllowlist\(\)\)/)
    expect(index).toMatch(/ProviderIdSchema\.safeParse/)
    expect(index).toMatch(/classifyQuestionType/)
    expect(index).toMatch(/new BoundedSet/)
    // e68cd8a28 replaced canShowConnected({ binaryPresent, testOk }) with a signed-in CLI.
    expect(settings).not.toMatch(/canShowConnected/)
    const tool = AI_CLI_TOOLS.find((item) => item.key === 'claude-cli')
    expect(tool?.askProvider).toBeTruthy()
    const cli = {
      key: 'claude-cli' as const,
      label: tool?.label ?? '',
      installed: true,
      signedIn: true as boolean | null,
      askProvider: tool?.askProvider ?? null,
      installHow: tool?.installHow ?? ''
    }
    expect(isUsableAiCli(cli)).toBe(true)
    expect(isUsableAiCli({ ...cli, signedIn: false })).toBe(false)
    expect(isUsableAiCli({ ...cli, signedIn: null })).toBe(false)
    expect(isUsableAiCli({ ...cli, installed: false })).toBe(false)
    expect(isUsableAiCli({ ...cli, askProvider: null })).toBe(false)
    expect(isUsableAiCli(cli, [cli.askProvider ?? ''])).toBe(true)
    expect(isUsableAiCli(cli, [])).toBe(false)
    expect(isUsableAiCli(cli, ['codex-cli'])).toBe(false)
    expect(settings).toMatch(/listProved = !!agents && agents\.length > 0 && !err/)
  })
})

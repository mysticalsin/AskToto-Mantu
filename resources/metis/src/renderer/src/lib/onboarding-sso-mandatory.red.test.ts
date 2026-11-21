/**
 * Phase 1 red tests for mandatory SSO onboarding (Tony t825u, t826u, t827u).
 * These assertions describe the release contract. They fail on the current tree.
 * The release-blocker test must run. Do not skip, xfail, or todo it.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { asrAssetsRowStatus } from './onboarding-setup-rows'
import { LEAN_BACKUP_NOTE } from './product-speech-onboarding'
import { parakeetOptionLabel } from '../features/settings/speech-backup-copy'

const ROOT = join(__dirname, '../../../..')
const src = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

function sliceBetween(text: string, start: string, end: string): string {
  const from = text.indexOf(start)
  const to = end ? text.indexOf(end, from + start.length) : -1
  return text.slice(from, to === -1 ? undefined : to)
}

/** TEMPORARY per Tony t826u, must be removed before release. Absent or true means the skip is still on. */
function temporarySsoSkipOn(tree: string): boolean {
  const flag = tree.match(/export const ALLOW_TEMP_SSO_SKIP\s*=\s*(true|false)/)
  if (!flag) return true
  return flag[1] === 'true'
}

describe('RELEASE BLOCKER t826u: no unauthenticated path reaches the app', () => {
  it('RELEASE BLOCKER: signed-out people cannot reach the app', () => {
    const wall = src('src/renderer/src/components/SignInWall.tsx')
    const app = src('src/renderer/src/App.tsx')
    const main = src('src/main/index.ts')
    const enforcement = src('src/main/auth-enforcement.ts')
    const tree = [wall, app, main, enforcement].join('\n')
    const open: string[] = []

    if (temporarySsoSkipOn(tree) && wall.includes('Skip for now')) {
      open.push(
        'SignInWall.tsx:184 Skip for now is compiled on (ALLOW_TEMP_SSO_SKIP is absent or true). Tony t826u: remove this before release.'
      )
    }
    if (temporarySsoSkipOn(tree) && app.includes("settings?.microsoftAuth === 'skipped'")) {
      open.push('App.tsx:3898 microsoftAuth skipped drops the sign-in gate.')
    }
    if (temporarySsoSkipOn(tree) && main.includes("microsoftAuth: 'skipped'")) {
      open.push('index.ts:6943 IPC authSkip writes microsoftAuth skipped and a typed name.')
    }
    const noSso = sliceBetween(enforcement, 'export function noSsoAccessAllowed', 'export function')
    const envAt = noSso.indexOf('ASKTOTO_ALLOW_NO_SSO')
    const packagedAt = noSso.indexOf('!app.isPackaged')
    if (envAt !== -1 && packagedAt !== -1 && envAt < packagedAt) {
      open.push(
        'auth-enforcement.ts:39 ASKTOTO_ALLOW_NO_SSO returns true before the packaged check, so a production build can skip SSO.'
      )
    }
    if (/aria-label="Close/.test(wall) && /onSkip/.test(wall)) {
      open.push('SignInWall exposes a close control on the sign-in step.')
    }

    expect(
      open,
      [
        'RELEASE BLOCKER (Tony t826u). This test runs on purpose.',
        'It is expected to fail while ALLOW_TEMP_SSO_SKIP is on.',
        'Do not skip, xfail, or todo it. Remove the temporary skip before release.',
        ...open
      ].join('\n')
    ).toEqual([])
  })
})

describe('SSO name and title prefill', () => {
  it('writes the signed-in name and job title into the editable profile', () => {
    const auth = src('src/main/auth.ts')
    const session = src('src/main/auth-session-policy.ts')
    const main = src('src/main/index.ts')
    const signIn = sliceBetween(main, 'ipcMain.handle(IPC.authSignIn', 'ipcMain.handle(IPC.authSignOut')
    const onboarding = src('src/renderer/src/components/OnboardingExperience.tsx')
    const gaps: string[] = []

    if (!/jobTitle/.test(session)) gaps.push('AuthSession stores name only (auth-session-policy.ts:3). No job title.')
    if (!/jobTitle/.test(auth)) gaps.push('sign-in persists result.account.name (auth.ts:840) and never reads jobTitle.')
    if (!/profile\??\.(name|role)/.test(signIn) && !/jobTitle/.test(signIn)) {
      gaps.push('IPC authSignIn sets microsoftAuth signedIn (index.ts:6913) and does not prefill profile.name or profile.role.')
    }
    if (!/aria-label="Your name"|aria-label="Job title"|aria-label="Title"/.test(onboarding)) {
      gaps.push('Onboarding has no editable name and title fields for the signed-in person to confirm.')
    }

    expect(gaps, gaps.join('\n')).toEqual([])
  })

  it('keeps a confirmed name mandatory for local microphone labels', () => {
    const ready = asrAssetsRowStatus({ ready: true, status: 'ready', progress: 1, label: 'ready' })
    expect(ready.detail.length).toBeGreaterThan(0)
    const speakers = src('src/shared/speaker-names.ts')
    expect(speakers).toMatch(/function micSpeakerLabel/)
    const onboarding = src('src/renderer/src/components/OnboardingExperience.tsx')
    expect(
      /profile\.name\.trim\(\)|confirmedName/.test(onboarding),
      'SSO should prefill profile.name, and finish should still require a non-empty confirmed name.'
    ).toBe(true)
  })
})

describe('onboarding controls', () => {
  it('post-sign-in navigation is only Back, Next, Set me up, and the top-left close', () => {
    const files = [
      'src/renderer/src/components/OnboardingDemoScene.tsx',
      'src/renderer/src/components/OnboardingSkip.tsx',
      'src/renderer/src/components/OnboardingInterviewScene.tsx',
      'src/renderer/src/components/OnboardingAppearance.tsx',
      'src/renderer/src/components/OnboardingExperience.tsx',
      'src/renderer/src/components/OnboardingLicenseScene.tsx',
      'src/renderer/src/lib/onboarding-setup-rows.ts'
    ]
    const forbidden = [
      'Skip setup',
      'Skip the demo',
      'Previous',
      'Pause demo',
      'Resume demo',
      'Replay this step',
      'Not now',
      'Get started',
      'Continue anyway',
      'Continue to appearance',
      'Back to position',
      'Start over'
    ]
    const found: string[] = []
    for (const file of files) {
      const text = src(file)
      for (const label of forbidden) {
        if (text.includes(label)) found.push(`${file}: ${label}`)
      }
    }
    expect(found, 'Tour chrome should be Back, Next, and Set me up, plus the top-left close.').toEqual([])
  })

  it('the top-left close ends onboarding after sign-in and never dismisses sign-in', () => {
    const experience = src('src/renderer/src/components/OnboardingExperience.tsx')
    const wall = src('src/renderer/src/components/SignInWall.tsx')
    const gaps: string[] = []
    if (!/aria-label="Close onboarding"/.test(experience)) {
      gaps.push('OnboardingExperience has no top-left Close onboarding control.')
    }
    if (/aria-label="Close/.test(wall)) gaps.push('SignInWall has a close control. The X must not bypass sign-in.')
    if (/skipMicrosoftSignIn/.test(experience)) {
      gaps.push('Onboarding close must not call skipMicrosoftSignIn.')
    }
    expect(gaps, gaps.join('\n')).toEqual([])
  })

  it('Set me up explains the step and selects the recommended options', () => {
    const demo = src('src/renderer/src/components/OnboardingDemoScene.tsx')
    const experience = src('src/renderer/src/components/OnboardingExperience.tsx')
    const button = sliceBetween(demo, 'Set me up', 'button>')
    const gaps: string[] = []
    if (!/recommendedOnboarding|applyRecommended/.test(demo + experience)) {
      gaps.push(
        'Set me up calls onContinue and jumps to the next scene (OnboardingDemoScene.tsx:494). It does not walk the steps or select general, top of the screen, and Hidden.'
      )
    }
    if (/onClick=\{onContinue\}/.test(button) || demo.includes('onClick={onContinue}')) {
      gaps.push('The Set me up button is a jump, not a guided selection.')
    }
    expect(gaps, gaps.join('\n')).toEqual([])
  })
})

/**
 * Tony t827u: the model name and install or download wording may appear only on a surface
 * that actually shows speech-model progress. Download still happens by default.
 */
const PROGRESS_SURFACES = new Set([
  'src/renderer/src/features/settings/SpeechPackSection.tsx',
  'src/renderer/src/features/settings/SpeechBackupStatus.tsx',
  'src/renderer/src/features/settings/CoreAsrAssetsRow.tsx',
  'src/renderer/src/lib/onboarding-setup-rows.ts',
  'src/renderer/src/features/settings/speech-backup-copy.ts',
  'src/renderer/src/components/ImportQueue.tsx'
])

function blankComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      if (name === 'node_modules' || name === 'dist') continue
      walk(path, out)
      continue
    }
    if (!/\.tsx?$/.test(name) || /\.test\.|\.spec\./.test(name)) continue
    out.push(path)
  }
}

function modelCopyHits(): string[] {
  const files: string[] = []
  walk(join(ROOT, 'src/renderer/src'), files)
  files.push(join(ROOT, 'src/main/features/components/speech-pack/optional-component-descriptors.ts'))
  const hits: string[] = []
  for (const file of files) {
    const rel = relative(ROOT, file).replaceAll('\\', '/')
    const lines = blankComments(readFileSync(file, 'utf8')).split('\n')
    lines.forEach((line, index) => {
      const namesModel = /\bParakeet\b/.test(line)
      const tellsInstall =
        /(download|install|loading|restarting the speech model|still finishing)/i.test(line) &&
        /(speech model|transcription file|on-device backup|\bParakeet\b)/i.test(line)
      if (!namesModel && !tellsInstall) return
      const onProgress = PROGRESS_SURFACES.has(rel)
      if (onProgress && !namesModel) return
      if (onProgress && rel.endsWith('SpeechPackSection.tsx')) return
      if (onProgress && rel.endsWith('onboarding-setup-rows.ts') && !namesModel) return
      hits.push(`${rel}:${index + 1}`)
    })
  }
  return hits
}

describe('welcome step with the lady (t831u)', () => {
  it('does not show Parakeet or a model install message over the woman illustration', () => {
    const welcome = src('src/renderer/src/components/OnboardingWelcomeScene.tsx')
    const experience = src('src/renderer/src/components/OnboardingExperience.tsx')
    const boot = src('src/renderer/index.html')
    const hero = sliceBetween(experience, "{scene === 'hero'", "{scene === 'problem'")
    const problem = sliceBetween(experience, "{scene === 'problem'", "{scene === 'reveal'")
    const reveal = sliceBetween(experience, "{scene === 'reveal'", "{scene === 'setup'")
    const lady = [welcome, hero, problem, reveal, sliceBetween(boot, 'id="act1-boot-chrome"', '</div>')].join('\n')
    const hits = lady
      .split('\n')
      .map((line, index) => ({ line, index }))
      .filter(
        ({ line }) =>
          /\bParakeet\b/i.test(line) ||
          /(download|install|loading).{0,40}(speech model|transcription file|on-device backup)/i.test(line) ||
          /(speech model|transcription file|on-device backup).{0,40}(download|install|loading)/i.test(line)
      )
      .map(({ line }) => line.trim())
    expect(
      hits,
      'The lady stays on the welcome, problem, and example steps (OnboardingExperience.tsx:1091). None of those steps may name Parakeet or a model install.'
    ).toEqual([])
  })
})

describe('speech model copy stays on the download screen (t827u)', () => {
  it('does not render Parakeet or model-install copy outside the progress surface', () => {
    const hits = modelCopyHits()
    expect(
      hits,
      'Parakeet and speech-model install or download copy may render only where the progress bar is shown.'
    ).toEqual([])
  })

  it('does not call the default speech download optional', () => {
    const pack = src('src/renderer/src/features/settings/SpeechPackSection.tsx')
    expect(/Download is optional/.test(pack), 'SpeechPackSection.tsx:270 says the speech download is optional.').toBe(
      false
    )
    expect(/optional install/.test(pack), 'SpeechPackSection.tsx:373 calls the speech install optional.').toBe(false)
    expect(LEAN_BACKUP_NOTE).not.toMatch(/optional/i)
  })

  it('does not put the model name on the engine picker or the ready setup row', () => {
    expect(parakeetOptionLabel(false, undefined)).not.toMatch(/Parakeet/)
    expect(parakeetOptionLabel(true, undefined)).not.toMatch(/Parakeet/)
    const ready = asrAssetsRowStatus(
      { ready: true, status: 'ready', progress: 1, label: 'Transcription files ready' },
      'parakeet'
    )
    expect(ready.detail).not.toMatch(/Parakeet/)
  })
})

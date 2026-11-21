/**
 * Phase 1 red tests for mandatory SSO onboarding (Tony t825u, t826u, t827u).
 * These assertions describe the release contract. They fail on the current tree.
 * The release-blocker test must run. Do not skip, xfail, or todo it.
 */
import { readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readText } from '../test-helpers/read-text'
import { asrAssetsRowStatus } from './onboarding-setup-rows'
import { LEAN_BACKUP_NOTE } from './product-speech-onboarding'

const ROOT = join(__dirname, '../../../..')
const src = (rel: string): string => readText(join(ROOT, rel), 'utf8')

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
    const sessionIpc = src('src/main/ipc/onboarding-session-ipc.ts')
    const enforcement = src('src/main/auth-enforcement.ts')
    const skipImpl = src('src/main/temporary-sso-skip.ts')
    const flagFile = src('src/shared/temporary-sso-skip.ts')
    const tree = [wall, app, main, sessionIpc, enforcement, skipImpl, flagFile].join('\n')
    const open: string[] = []

    if (temporarySsoSkipOn(tree) && wall.includes('Skip for now')) {
      open.push(
        'SignInWall.tsx:184 Skip for now is compiled on (ALLOW_TEMP_SSO_SKIP is absent or true). Tony t826u: remove this before release.'
      )
    }
    if (temporarySsoSkipOn(tree) && app.includes("settings?.microsoftAuth === 'skipped'")) {
      open.push('App.tsx:3898 microsoftAuth skipped drops the sign-in gate.')
    }
    if (temporarySsoSkipOn(tree) && (main.includes("microsoftAuth: 'skipped'") || sessionIpc.includes('IPC.authSkip'))) {
      open.push('authSkip still registers while ALLOW_TEMP_SSO_SKIP is on.')
    }
    const noSso = sliceBetween(enforcement, 'export function noSsoAccessAllowed', 'export function')
    const envAt = noSso.indexOf('ASKTOTO_ALLOW_NO_SSO')
    const packagedAt = noSso.indexOf('!app.isPackaged')
    if (envAt !== -1 && packagedAt !== -1 && envAt < packagedAt) {
      open.push(
        'auth-enforcement.ts:39 ASKTOTO_ALLOW_NO_SSO returns true before the packaged check, so a production build can skip SSO.'
      )
    }
    if (temporarySsoSkipOn(tree) && /microsoftAuth:\s*'skipped'/.test(skipImpl)) {
      open.push('temporary-sso-skip.ts writes microsoftAuth skipped while ALLOW_TEMP_SSO_SKIP is on.')
    }
    if (temporarySsoSkipOn(tree) && /aria-label="Close/.test(wall) && /onSkip/.test(wall)) {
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
  it('writes the signed-in name into an editable profile and leaves title empty without a Graph user read', () => {
    const graph = src('src/main/features/m365/graph-read.ts')
    const auth = src('src/main/auth.ts')
    const confirm = src('src/renderer/src/components/OnboardingProfileConfirm.tsx')
    expect(graph).not.toMatch(/path:\s*'\/me'/)
    expect(auth).toMatch(/User\.Read/)
    expect(auth).toMatch(/name: result\.account\?\.name/)
    expect(confirm).toMatch(/aria-label="Your name"/)
    expect(confirm).toMatch(/aria-label="Job title"/)
    expect(confirm).toMatch(/role: title/)
    const signIn = src('src/main/ipc/onboarding-session-ipc.ts')
    expect(signIn).toMatch(/profile:/)
    expect(signIn).toMatch(/authStatus\(\)\.name/)
    expect(src('src/main/index.ts')).toMatch(/handleAuthSignIn\(/)
  })

  it('keeps job title empty until a claim the app already holds can fill it', () => {
    const session = src('src/main/auth-session-policy.ts')
    const auth = src('src/main/auth.ts')
    expect(session).toMatch(/jobTitle/)
    expect(auth).toMatch(/jobTitle/)
    expect(src('src/main/features/m365/graph-read.ts')).not.toMatch(/path:\s*'\/me'/)
  })

  it('keeps a confirmed name mandatory for local microphone labels', () => {
    const ready = asrAssetsRowStatus({ ready: true, status: 'ready', progress: 1, label: 'ready' })
    expect(ready.detail.length).toBeGreaterThan(0)
    const speakers = src('src/shared/speaker-names.ts')
    expect(speakers).toMatch(/function micSpeakerLabel/)
    const confirm = src('src/renderer/src/components/OnboardingProfileConfirm.tsx')
    expect(confirm).toMatch(/if \(!displayName\.trim\(\)\) return/)
  })
})

describe('onboarding controls', () => {
  it('post-sign-in navigation keeps Back, Next, Set me up, and the top-left close', () => {
    const demo = src('src/renderer/src/components/OnboardingDemoScene.tsx')
    const close = src('src/renderer/src/components/OnboardingClose.tsx')
    expect(demo).toMatch(/>\s*Next\s*</)
    expect(demo).toMatch(/>\s*Set me up\s*</)
    expect(close).toMatch(/aria-label="Close onboarding"/)
  })

  it('the top-left close ends onboarding after sign-in and never dismisses sign-in', () => {
    const experience = src('src/renderer/src/components/OnboardingExperience.tsx')
    const wall = src('src/renderer/src/components/SignInWall.tsx')
    const close = src('src/renderer/src/components/OnboardingClose.tsx')
    expect(experience).toContain('<OnboardingClose')
    expect(src('src/renderer/src/components/OnboardingProfileConfirm.tsx')).toContain('<OnboardingClose')
    expect(experience).not.toMatch(/skipMicrosoftSignIn/)
    expect(close).toMatch(/aria-label="Close onboarding"/)
    expect(wall).toMatch(/if \(!showSkip\) return/)
  })

  it('Set me up explains the step and selects the recommended options', () => {
    const demo = src('src/renderer/src/components/OnboardingDemoScene.tsx')
    const setup = src('src/renderer/src/lib/onboarding-set-me-up.ts')
    const at = demo.indexOf('Set me up')
    const button = demo.slice(demo.lastIndexOf('<button', at), at)
    expect(button).toContain('onSetMeUp')
    expect(button).not.toContain('onContinue')
    expect(setup).toMatch(/mode: 'general'/)
    expect(setup).toMatch(/overlayLayout: 'hide'/)
    expect(setup).toMatch(/overlayPlacement: 'top-center'/)
    expect(setup).toMatch(/recordingConsent: false/)
    expect(setup).toMatch(/requestsOsPermission: false/)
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
  walk(join(ROOT, 'src/renderer/src/components'), files)
  walk(join(ROOT, 'src/renderer/src/lib'), files)
  const hits: string[] = []
  for (const file of files) {
    const rel = relative(ROOT, file).replaceAll('\\', '/')
    const base = rel.split('/').pop() ?? ''
    if (!base.startsWith('Onboarding') && !base.startsWith('onboarding-') && base !== 'product-speech-onboarding.ts') continue
    const lines = blankComments(readText(file, 'utf8')).split('\n')
    lines.forEach((line, index) => {
      const namesModel = /\bParakeet\b/.test(line)
      const tellsInstall =
        /(download|install|loading|restarting the speech model|still finishing)/i.test(line) &&
        /(speech model|transcription file|on-device backup|\bParakeet\b)/i.test(line)
      if (!namesModel && !tellsInstall) return
      const onProgress =
        PROGRESS_SURFACES.has(rel) ||
        rel.endsWith('product-speech-onboarding.ts') ||
        rel.endsWith('OnboardingExperience.tsx') ||
        rel.endsWith('OnboardingSetMeUp.tsx')
      if (onProgress && !namesModel) return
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
    const setup = src('src/renderer/src/lib/onboarding-setup-rows.ts')
    const guided = src('src/renderer/src/components/OnboardingSetMeUp.tsx')
    expect(/Download is optional|optional install/i.test(setup + guided)).toBe(false)
    expect(LEAN_BACKUP_NOTE).not.toMatch(/optional/i)
  })

  it('does not put the model name on the ready setup row', () => {
    const ready = asrAssetsRowStatus(
      { ready: true, status: 'ready', progress: 1, label: 'Transcription files ready' },
      'parakeet'
    )
    expect(ready.detail).not.toMatch(/Parakeet/)
  })
})

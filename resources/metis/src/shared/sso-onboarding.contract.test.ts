/**
 * Exclusive SSO fills the viewport, the post-tour wall has no Close and no Skip, and the
 * exclusive window is the main window. A stored skipped seat loads as signed out.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BaseSettingsSchema, DEFAULT_SETTINGS, PublicSettingsSchema, SettingsSchema } from './ipc'
import { SIGN_IN_TO_ENABLE, bindExclusiveMainWindow, signInWallRequired } from './sso-onboarding'
import { readModuleSource } from '../test-helpers/module-source'

const DISMISS_FLAG = ['sso', 'Dismissed'].join('')

function readAppSurface(): string {
  const parts = ['AppGates', 'useOverlayChrome', 'useGlobalHotkeys', 'BarContainer']
  return parts
    .map((name) => readModuleSource(__dirname, `../renderer/src/features/bar/${name}`).text)
    .concat(readModuleSource(__dirname, '../renderer/src/App').text)
    .join('\n')
    .replace(/\r\n/g, '\n')
}

const ROOT = join(__dirname, '../..')
const src = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

/**
 * Factory identity for the exclusive stage. A query string on any other top frame is not this app's
 * renderer, so it must not be adopted as the main window while onboarding is unfinished.
 */
function exclusiveRendererUrl(senderUrl: string): boolean {
  let url: URL
  try {
    url = new URL(senderUrl)
  } catch {
    return false
  }
  if (url.searchParams.get('exclusiveOnboarding') !== '1') return false
  const path = url.pathname
  if (url.protocol === 'file:') return path.endsWith('/renderer/index.html')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1'
  if ((url.protocol === 'http:' || url.protocol === 'https:') && loopback) {
    return path === '/' || path === '/index.html' || path.endsWith('/renderer/index.html')
  }
  return false
}

describe('exclusive sign-in layout', () => {
  it('fills the viewport like welcome, with no short card and no empty root band', () => {
    const wall = src('src/renderer/src/components/SignInWall.tsx')
    const app = readAppSurface()
    const css = src('src/renderer/src/styles/onboarding-stage.css')
    const gateStart = app.indexOf('const signInGate')
    const gate = app.slice(gateStart, app.indexOf('if (signInRequired', gateStart))
    expect(gate).toContain('onboard-stage onboard-stage--portal-open onboard-exclusive-lock')
    expect(wall).toContain('signin-exclusive-fill')
    expect(wall).not.toMatch(/min-h-\[360px\]/)
    expect(wall).not.toMatch(/rounded-2xl/)
    expect(wall).not.toContain('className="signin-exclusive-fill cl-root fade-up relative')
    expect(css).toMatch(/\.signin-exclusive-fill\s*\{[^}]*position:\s*fixed/)
    expect(css).toMatch(/\.signin-exclusive-fill\s*\{[^}]*height:\s*100vh/)
    expect(css).toMatch(/\.signin-exclusive-fill\s*\{[^}]*min-height:\s*100vh/)
    expect(css).toMatch(/\.signin-exclusive-fill\s*\{[^}]*width:\s*100vw/)
  })
})

describe('strict sign-in wall', () => {
  it('never gives SignInWall a dismiss control from the post-tour gate', () => {
    const wall = readModuleSource(__dirname, '../renderer/src/components/SignInWall').text
    const gates = readModuleSource(__dirname, '../renderer/src/features/bar/AppGates').text
    const app = readModuleSource(__dirname, '../renderer/src/App').text
    const hotkeys = readModuleSource(__dirname, '../renderer/src/features/bar/useGlobalHotkeys').text
    expect(wall).not.toMatch(/onDismiss/)
    expect(wall).not.toContain('Close onboarding')
    expect(wall).not.toContain('onboard-close')
    expect(gates).not.toMatch(/onDismiss/)
    expect(gates).not.toContain(DISMISS_FLAG)
    expect(gates).not.toContain("microsoftAuth !== 'skipped'")
    expect(app).not.toContain(DISMISS_FLAG)
    expect(hotkeys).not.toContain(DISMISS_FLAG)
    expect(hotkeys).not.toContain("microsoftAuth !== 'skipped'")
    expect(readAppSurface()).not.toContain(DISMISS_FLAG)
  })

  it('keeps the wall up for a signed-out seat, including a stored skip or a dismiss flag', () => {
    expect(signInWallRequired({ configured: true, signedIn: false, microsoftAuth: 'skipped' })).toBe(true)
    expect(
      signInWallRequired({
        configured: true,
        signedIn: false,
        microsoftAuth: 'skipped',
        dismissed: true
      })
    ).toBe(true)
    expect(
      signInWallRequired({ configured: true, enforced: false, signedIn: false, microsoftAuth: 'signedIn' })
    ).toBe(true)
    expect(signInWallRequired({ enforced: true, signedIn: false, microsoftAuth: 'skipped' })).toBe(true)
    expect(signInWallRequired({ configured: true, signedIn: true, microsoftAuth: 'skipped' })).toBe(false)
    expect(signInWallRequired({ configured: true, signedIn: true, microsoftAuth: 'signedOut', dismissed: true })).toBe(
      false
    )
    expect(
      signInWallRequired({ configured: false, enforced: false, signedIn: false, microsoftAuth: 'skipped' })
    ).toBe(false)
    expect(signInWallRequired({})).toBe(false)
    expect(signInWallRequired({ configured: true })).toBe(true)
    expect(signInWallRequired({ enforced: true })).toBe(true)
    expect(signInWallRequired({ configured: true, signedIn: false })).toBe(true)
  })

  it('does not export a skip, a close, or a skipped-seat settings patch', async () => {
    const mod = await import('./sso-onboarding')
    expect('signInSkipAction' in mod).toBe(false)
    expect('signInCloseAction' in mod).toBe(false)
    expect('skippedAuthSettingsPatch' in mod).toBe(false)
    expect('skippedSeatOnboardingCompletionPatch' in mod).toBe(false)
    expect('SKIPPED_ONBOARDING_COMPLETION_KEYS' in mod).toBe(false)
    const onboarding = src('src/shared/sso-onboarding.ts')
    expect(onboarding).not.toMatch(/function signInSkipAction/)
    expect(onboarding).not.toMatch(/function signInCloseAction/)
    expect(onboarding).not.toMatch(/function skippedAuthSettingsPatch/)
    expect(onboarding).not.toMatch(/function skippedSeatOnboardingCompletionPatch/)
    const index = src('src/main/index.ts')
    expect(index).not.toMatch(/skippedSeatOnboardingCompletionPatch/)
    expect(index).not.toMatch(/skipped_onboarding_completion/)
    expect(index).not.toMatch(/registerSsoSkipIpc/)
    const wall = src('src/renderer/src/components/SignInWall.tsx')
    expect(wall).not.toContain('Skip for now')
    expect(wall).not.toContain('onSkip')
    expect(wall).not.toContain('skipMicrosoftSignIn')
    expect(readAppSurface()).not.toMatch(/skipMicrosoftSignIn/)
    expect(readAppSurface()).not.toMatch(/onSkip=/)
    expect(src('src/preload/index.ts')).not.toMatch(/skipMicrosoftSignIn/)
    expect(src('src/preload/index.ts')).not.toMatch(/authSkip/)
    expect(src('src/shared/ipc.ts')).not.toMatch(/authSkip/)
  })

  it('loads a stored skipped seat as signedOut and rejects malformed auth values', () => {
    const field = BaseSettingsSchema.shape.microsoftAuth
    expect(field.parse('skipped')).toBe('signedOut')
    expect(field.parse('signedOut')).toBe('signedOut')
    expect(field.parse('signedIn')).toBe('signedIn')
    expect(field.parse(undefined)).toBe('signedOut')
    expect(SettingsSchema.parse({ ...DEFAULT_SETTINGS, microsoftAuth: 'skipped' }).microsoftAuth).toBe('signedOut')
    expect(
      PublicSettingsSchema.parse({
        ...DEFAULT_SETTINGS,
        microsoftAuth: 'skipped',
        hasApiKey: false,
        providerReady: false,
        visionReady: false,
        hasKeys: {},
        hasEncryption: false,
        resolvedMeetingsFolder: ''
      }).microsoftAuth
    ).toBe('signedOut')
    for (const bad of ['SKIPPED', ' skipped ', '', 'skip', null, 0, false, {}, []]) {
      expect(field.safeParse(bad).success, String(bad)).toBe(false)
    }
  })

  it('uses an obviously fake tenant id in the auth suite', () => {
    const authTest = readModuleSource(__dirname, '../main/auth.test').text
    expect(authTest).toMatch(/tenantMatches\('00000000-0000-4000-8000-000000000001', TENANT_GUID\)\)\.toBe\(false\)/)
  })
})

describe('signed-out wall and account surfaces', () => {
  it('does not leave Skip on the ship Sign-to-Metis screen', () => {
    const wall = src('src/renderer/src/components/SignInWall.tsx')
    expect(wall).not.toContain('Skip for now')
    expect(wall).not.toContain('onSkip')
    expect(wall).not.toContain('skipMicrosoftSignIn')
    expect(signInWallRequired({ configured: true, signedIn: false, microsoftAuth: 'signedOut' })).toBe(true)
    expect(signInWallRequired({ configured: true, signedIn: true, microsoftAuth: 'signedIn' })).toBe(false)
  })

  it('shows Sign in to enable on account surfaces and does not call Microsoft', () => {
    expect(SIGN_IN_TO_ENABLE).toBe('Sign in to enable')
    for (const rel of [
      'src/renderer/src/components/AgendaView.tsx',
      'src/renderer/src/components/UpcomingSection.tsx',
      'src/renderer/src/components/Review.tsx'
    ]) {
      const text = src(rel)
      const gatesSkip =
        text.includes("microsoftAuth === 'skipped'") || text.includes('accountSurfaceForMicrosoftAuth(')
      expect(gatesSkip, rel).toBe(true)
      expect(text, rel).toContain('SIGN_IN_TO_ENABLE')
    }
    const index = src('src/main/index.ts')
    const calendar = index.slice(index.indexOf('IPC.calendarToday'), index.indexOf('IPC.calendarToday') + 500)
    expect(calendar).toContain("microsoftAuth === 'skipped'")
    expect(calendar.indexOf("microsoftAuth === 'skipped'")).toBeLessThan(calendar.indexOf('return calendarToday'))
  })

  it('a skipped label still blocks Microsoft connect on Calendar', async () => {
    const mod = await import('./sso-onboarding')
    const surfaceFor = mod.accountSurfaceForMicrosoftAuth
    expect(typeof surfaceFor).toBe('function')
    expect(surfaceFor('skipped')).toEqual({
      label: 'Sign in to enable',
      offerConnect: false,
      callM365Connect: false
    })
    expect(surfaceFor('signedOut')).toBeNull()
    expect(surfaceFor('signedIn')).toBeNull()
    expect(surfaceFor(undefined)).toBeNull()

    const calendar = src('src/renderer/src/features/settings/CalendarTab.tsx')
    const labelAt = calendar.indexOf('Connect Microsoft account')
    expect(labelAt).toBeGreaterThan(-1)
    const calGate = calendar.indexOf('accountSurfaceForMicrosoftAuth(')
    expect(calGate).toBeGreaterThan(-1)
    expect(calGate).toBeLessThan(labelAt)
    const calBlocked = calendar.slice(calGate, labelAt)
    expect(calBlocked).toMatch(/accountSurface\s*\?/)
    expect(calBlocked).toContain('SIGN_IN_TO_ENABLE')
    expect(calBlocked).not.toContain('Connect Microsoft account')
  })
})

describe('exclusive window is the main window', () => {
  it('adopts the exclusive onboarding sender before the identity denial', () => {
    const index = src('src/main/index.ts')
    const body = index.slice(index.indexOf('function assertMainWindow'), index.indexOf('function isMainWindowSender'))
    expect(body.indexOf('rebindExclusiveMainWindow(event)')).toBeGreaterThan(-1)
    expect(body.indexOf('rebindExclusiveMainWindow(event)')).toBeLessThan(body.indexOf('sender is not the main window'))
    expect(body).toMatch(/event\.sender\.id !== contents\.id/)
    const oneWay = index.slice(
      index.indexOf('function isMainWindowSender'),
      index.indexOf('function showMessageBoxOnOverlay')
    )
    expect(oneWay).toContain('rebindExclusiveMainWindow(event)')
  })
})

describe('sign-in state boundaries', () => {
  const auths = ['signedOut', 'skipped', 'signedIn'] as const
  const flags = [false, true]

  it('property: a signed-out seat keeps the wall whenever sign-in is configured or enforced', () => {
    for (const microsoftAuth of auths) {
      for (const configured of flags) {
        for (const enforced of flags) {
          for (const signedIn of flags) {
            for (const dismissed of flags) {
              const wall = signInWallRequired({ configured, enforced, signedIn, microsoftAuth, dismissed })
              const required = (configured || enforced) && signedIn !== true
              expect(wall, JSON.stringify({ configured, enforced, signedIn, microsoftAuth, dismissed })).toBe(required)
            }
          }
        }
      }
    }
  })

  it('does not adopt an arbitrary top frame that only copies exclusiveOnboarding=1', () => {
    const facts = {
      exclusiveLive: true,
      topFrame: true,
      senderContentsId: 4,
      hostWindowId: 7,
      registeredWindowId: null,
      registeredContentsId: null
    }
    const hostile = [
      'https://evil.example/renderer/index.html?exclusiveOnboarding=1',
      'http://169.254.169.254/?exclusiveOnboarding=1',
      'file:///tmp/other.html?exclusiveOnboarding=1',
      'file:///renderer/index.html?exclusiveOnboarding=10',
      'file:///renderer/index.html?exclusiveOnboarding=1evil',
      'file:///renderer/index.html#exclusiveOnboarding=1',
      'file:///renderer/decoder.html?exclusiveOnboarding=1',
      'http://localhost:5173/decoder.html?exclusiveOnboarding=1'
    ]
    for (const senderUrl of hostile) {
      expect(bindExclusiveMainWindow({ ...facts, senderUrl }), senderUrl).toBe('keep')
    }
    const own = [
      'file:///renderer/index.html?exclusiveOnboarding=1',
      'file:///Applications/Metis.app/Contents/Resources/renderer/index.html?exclusiveOnboarding=1',
      'http://localhost:5173/?exclusiveOnboarding=1',
      'http://127.0.0.1:5173/index.html?exclusiveOnboarding=1',
      'https://localhost:5173/?exclusiveOnboarding=1&demo=1',
      'https://[::1]:5173/?exclusiveOnboarding=1'
    ]
    for (const senderUrl of own) {
      expect(bindExclusiveMainWindow({ ...facts, senderUrl }), senderUrl).toBe('adopt')
      expect(exclusiveRendererUrl(senderUrl), senderUrl).toBe(true)
    }
  })

  it('property: exclusive top-frame senders are adopted until they are already the registered window', () => {
    const urls = [
      'https://evil.example/renderer/index.html?exclusiveOnboarding=1',
      'file:///renderer/index.html?exclusiveOnboarding=10',
      'file:///renderer/index.html?exclusiveOnboarding=1',
      'file:///Applications/Metis.app/Contents/Resources/renderer/index.html?exclusiveOnboarding=1',
      'http://localhost:5173/?exclusiveOnboarding=1',
      'http://127.0.0.1:5173/index.html?exclusiveOnboarding=1',
      'https://[::1]:5173/?exclusiveOnboarding=1',
      'http://localhost:5173/decoder.html?exclusiveOnboarding=1',
      'file:///renderer/index.html',
      'not a url'
    ]
    for (const senderUrl of urls) {
      for (const exclusiveLive of flags) {
        for (const topFrame of flags) {
          for (const hostWindowId of [null, 7]) {
            for (const registeredWindowId of [null, 7, 9]) {
              for (const sameContents of flags) {
                const decision = bindExclusiveMainWindow({
                  exclusiveLive,
                  senderUrl,
                  topFrame,
                  senderContentsId: 4,
                  hostWindowId,
                  registeredWindowId,
                  registeredContentsId: sameContents ? 4 : 8
                })
                const exclusive =
                  exclusiveLive && topFrame && exclusiveRendererUrl(senderUrl) && hostWindowId !== null
                const already = exclusive && registeredWindowId === hostWindowId && sameContents
                expect(decision, senderUrl).toBe(!exclusive ? 'keep' : already ? 'keep' : 'adopt')
              }
            }
          }
        }
      }
    }
  })
})

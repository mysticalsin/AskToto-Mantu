/**
 * t1147u / t1148u: exclusive SSO onboarding must fill the viewport, Close must leave the
 * post-tour screen, and the exclusive window must be the main window. The ship Sign-to-Metis
 * screen has no Skip.
 * These assertions fail on the pre-fix tree.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  SIGN_IN_TO_ENABLE,
  bindExclusiveMainWindow,
  signInCloseAction,
  signInSkipAction,
  signInWallRequired
} from './sso-onboarding'
import { readModuleSource } from '../test-helpers/module-source'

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

describe('Close on exclusive SSO', () => {
  it('always leaves the wall and never no-ops on a skip flag', () => {
    const wall = src('src/renderer/src/components/SignInWall.tsx')
    const closeAt = wall.indexOf('aria-label="Close onboarding"')
    expect(closeAt).toBeGreaterThan(-1)
    const button = wall.slice(wall.lastIndexOf('<button', closeAt), wall.indexOf('</button>', closeAt))
    expect(button).not.toMatch(/showSkip/)
    expect(button).toMatch(/onDismiss\?\.\(\)/)
    expect(signInCloseAction()).toEqual({ leaveWall: true, microsoftAuth: 'signedOut' })
    const app = readAppSurface()
    expect(app).toMatch(/onDismiss=\{\(\) => setSsoDismissed\(true\)\}/)
    expect(app).toMatch(/!ssoDismissed/)
  })
})

describe('Skip on exclusive SSO', () => {
  it('does not leave Skip on the ship Sign-to-Metis screen', () => {
    expect(signInSkipAction('')).toMatchObject({ ok: false, leaveWall: false })
    expect(signInSkipAction('   ')).toMatchObject({ ok: false, leaveWall: false })
    expect(signInSkipAction('Tony QA')).toEqual({
      ok: true,
      leaveWall: true,
      microsoftAuth: 'skipped',
      name: 'Tony QA'
    })
    const wall = src('src/renderer/src/components/SignInWall.tsx')
    expect(wall).not.toContain('Skip for now')
    expect(wall).not.toContain('onSkip')
    expect(wall).not.toContain('skipMicrosoftSignIn')
    expect(readAppSurface()).not.toMatch(/skipMicrosoftSignIn/)
    expect(readAppSurface()).not.toMatch(/onSkip=/)
    expect(src('src/preload/index.ts')).not.toMatch(/skipMicrosoftSignIn/)
    expect(src('src/preload/index.ts')).not.toMatch(/authSkip/)
    expect(src('src/main/index.ts')).not.toMatch(/registerSsoSkipIpc/)
    expect(src('src/shared/ipc.ts')).not.toMatch(/authSkip/)
    expect(src('src/shared/sso-onboarding.ts')).toMatch(/microsoftAuth: 'skipped'/)
    expect(signInWallRequired({ configured: true, enforced: true, signedIn: false, microsoftAuth: 'skipped' })).toBe(
      false
    )
    expect(signInWallRequired({ configured: true, signedIn: false, microsoftAuth: 'signedOut' })).toBe(true)
    expect(signInWallRequired({ configured: true, signedIn: true, microsoftAuth: 'signedIn' })).toBe(false)
    expect(signInWallRequired({ configured: true, signedIn: false, microsoftAuth: 'signedOut', dismissed: true })).toBe(
      false
    )
  })

  it('shows Sign in to enable on account surfaces and does not call Microsoft', () => {
    expect(SIGN_IN_TO_ENABLE).toBe('Sign in to enable')
    for (const rel of [
      'src/renderer/src/components/AgendaView.tsx',
      'src/renderer/src/components/UpcomingSection.tsx',
      'src/renderer/src/components/Review.tsx',
      'src/renderer/src/features/settings/M365ConnectSection.tsx'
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

  it('after Skip, M365 and Settings account surfaces show Sign in to enable and do not offer Connect', async () => {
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

    const m365 = src('src/renderer/src/features/settings/M365ConnectSection.tsx')
    const connectAt = m365.indexOf('window.toto.m365.connect')
    expect(connectAt).toBeGreaterThan(-1)
    const gate = m365.indexOf('accountSurfaceForMicrosoftAuth(')
    expect(gate).toBeGreaterThan(-1)
    expect(gate).toBeLessThan(connectAt)
    const blocked = m365.slice(gate, connectAt)
    expect(blocked).toMatch(/if\s*\([^)]*accountSurface[^)]*\)\s*\{/)
    expect(blocked).toContain('return')
    expect(blocked).toContain('SIGN_IN_TO_ENABLE')
    expect(blocked).not.toContain('window.toto.m365.connect')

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
    const oneWay = index.slice(index.indexOf('function isMainWindowSender'), index.indexOf('function showMessageBoxOnOverlay'))
    expect(oneWay).toContain('rebindExclusiveMainWindow(event)')
  })
})

describe('sign-in state boundaries', () => {
  const auths = ['signedOut', 'skipped', 'signedIn'] as const
  const flags = [false, true]

  it('property: skipped or dismissed or signed-in never keeps the wall; signed-out keeps it only when required', () => {
    for (const microsoftAuth of auths) {
      for (const configured of flags) {
        for (const enforced of flags) {
          for (const signedIn of flags) {
            for (const dismissed of flags) {
              const wall = signInWallRequired({ configured, enforced, signedIn, microsoftAuth, dismissed })
              const required = (configured || enforced) && !signedIn && microsoftAuth === 'signedOut' && !dismissed
              expect(wall).toBe(required)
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

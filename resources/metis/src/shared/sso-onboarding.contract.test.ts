/**
 * t1147u / t1148u: exclusive SSO onboarding must fill the viewport, Close must leave the
 * screen, Skip must leave it after a name, and the exclusive window must be the main window.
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

const ROOT = join(__dirname, '../..')
const src = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')

describe('exclusive sign-in layout', () => {
  it('fills the viewport like welcome, with no short card and no empty root band', () => {
    const wall = src('src/renderer/src/components/SignInWall.tsx')
    const app = src('src/renderer/src/App.tsx')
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
    expect(button).toMatch(/onDismiss\(\)/)
    expect(signInCloseAction()).toEqual({ leaveWall: true, microsoftAuth: 'signedOut' })
    const app = src('src/renderer/src/App.tsx')
    expect(app).toMatch(/onDismiss=\{\(\) => setSsoDismissed\(true\)\}/)
    expect(app).toMatch(/!ssoDismissed/)
  })
})

describe('Skip on exclusive SSO', () => {
  it('leaves the wall once a name is given and records skipped', () => {
    expect(signInSkipAction('')).toMatchObject({ ok: false, leaveWall: false })
    expect(signInSkipAction('   ')).toMatchObject({ ok: false, leaveWall: false })
    expect(signInSkipAction('Tony QA')).toEqual({
      ok: true,
      leaveWall: true,
      microsoftAuth: 'skipped',
      name: 'Tony QA'
    })
    const wall = src('src/renderer/src/components/SignInWall.tsx')
    expect(wall).toContain('aria-label="Skip for now"')
    expect(wall).toContain('onSkip')
    const main = src('src/main/ipc/sso-onboarding-ipc.ts')
    expect(main).toMatch(/microsoftAuth: 'skipped'/)
    expect(src('src/renderer/src/App.tsx')).toMatch(/skipMicrosoftSignIn/)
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
      expect(text, rel).toContain("microsoftAuth === 'skipped'")
      expect(text, rel).toContain('SIGN_IN_TO_ENABLE')
    }
    const index = src('src/main/index.ts')
    const calendar = index.slice(index.indexOf('IPC.calendarToday'), index.indexOf('IPC.calendarToday') + 500)
    expect(calendar).toContain("microsoftAuth === 'skipped'")
    expect(calendar.indexOf("microsoftAuth === 'skipped'")).toBeLessThan(calendar.indexOf('return calendarToday'))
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

  it('property: exclusive top-frame senders are adopted until they are already the registered window', () => {
    const urls = ['file:///renderer/index.html?exclusiveOnboarding=1', 'file:///renderer/index.html', 'not a url']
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
                  exclusiveLive && topFrame && senderUrl.includes('exclusiveOnboarding=1') && hostWindowId !== null
                const already =
                  exclusive && registeredWindowId === hostWindowId && sameContents
                expect(decision).toBe(!exclusive ? 'keep' : already ? 'keep' : 'adopt')
              }
            }
          }
        }
      }
    }
  })
})

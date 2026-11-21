/**
 * The sign-in step must use the same exclusive window and the same full-bleed surface as the
 * welcome step. Welcome owns the display (exclusiveOnboardingBounds) and paints `.onboard-stage`
 * edge to edge. Sign-in must do both: the window stays on that rect, and the wall fills the
 * viewport with an opaque surface and no dim layer over the rest.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, describe, expect, it } from 'vitest'
import type { Browser } from 'playwright'
import { exclusiveOnboardingBounds, type Rect } from '../../../main/island/geometry'
import { readAppCss } from '../../../../scripts/lib/read-app-css.mjs'
import { SignInWall } from './SignInWall'

const appSrc = readFileSync(join(__dirname, '../App.tsx'), 'utf8')
const wallSrc = readFileSync(join(__dirname, 'SignInWall.tsx'), 'utf8')
const indexSrc = readFileSync(join(__dirname, '../../../main/index.ts'), 'utf8')
const css = readAppCss()

const WELCOME_SURFACE = 'onboard-stage onboard-stage--portal-open onboard-exclusive-lock'

const MAC: { bounds: Rect; workArea: Rect; viewport: { width: number; height: number } } = {
  bounds: { x: 0, y: 0, width: 1440, height: 900 },
  workArea: { x: 0, y: 25, width: 1440, height: 875 },
  viewport: { width: 1440, height: 900 }
}
// 1920x1080 at 1.25 device scale is a 1536x864 CSS viewport. Bounds and work area match on this fixture.
const WIN32: { bounds: Rect; workArea: Rect; viewport: { width: number; height: number }; scale: number } = {
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 0, width: 1920, height: 1080 },
  viewport: { width: 1536, height: 864 },
  scale: 1.25
}

function signInShell(source: string): { outer: string; inner: string | null } {
  const gateStart = source.indexOf('const signInGate')
  const gateEnd = source.indexOf('if (signInRequired', gateStart)
  const gate = source.slice(gateStart, gateEnd)
  const ret = gate.slice(gate.lastIndexOf('return ('))
  const classes = [...ret.matchAll(/className="([^"]+)"/g)].map((match) => match[1])
  return { outer: classes[0] ?? '', inner: classes[1] ?? null }
}

function wallMarkup(): string {
  return renderToStaticMarkup(
    createElement(SignInWall, {
      status: { configured: true, signedIn: false, enforced: true, domain: 'mantu.com' },
      onSignIn: async () => ({ ok: false, error: 'blocked' }),
      onSkip: () => undefined
    })
  )
}

function signInDocument(shell: { outer: string; inner: string | null }, wall: string): string {
  const body = shell.inner
    ? `<div class="${shell.outer}"><div class="${shell.inner}">${wall}</div></div>`
    : `<div class="${shell.outer}">${wall}</div>`
  return `<!doctype html><html><head><style>${css}</style></head><body style="margin:0;background:#8a8a8a">${body}</body></html>`
}

type SurfaceBox = { width: number; height: number; top: number; left: number; background: string; opacity: string }

function sliceBetween(source: string, start: string, end: string): string {
  const from = source.indexOf(start)
  const to = source.indexOf(end, from + start.length)
  return source.slice(from, to)
}

describe('sign-in uses the welcome window', () => {
  it('keeps the exclusive display rect instead of shrinking to the card', () => {
    const resize = sliceBetween(indexSrc, 'function resizeTo(height: number): void {', 'function setMinimizedWidth')
    const exclusive = resize.indexOf('if (onboardingExclusiveLive())')
    const contentSized = resize.indexOf('win.setBounds({ x, y, width: currentWidth, height: h }, false)')
    expect(exclusive).toBeGreaterThan(-1)
    expect(contentSized).toBeGreaterThan(exclusive)
    expect(resize.slice(exclusive, exclusive + 220)).toMatch(/applyExclusiveOnboardingStage\(win\)\s*return/)

    const stage = exclusiveOnboardingBounds(MAC.bounds, MAC.workArea)
    expect(stage).toEqual({ x: 0, y: 0, width: 1440, height: 900 })
    expect(stage.width).toBeGreaterThanOrEqual(MAC.workArea.width)
    expect(stage.height).toBeGreaterThanOrEqual(MAC.workArea.height)

    const windows = exclusiveOnboardingBounds(WIN32.bounds, WIN32.workArea)
    expect(windows).toEqual(WIN32.workArea)
  })
})

describe('sign-in fills the same surface as welcome', () => {
  let browser: Browser | null = null

  afterAll(async () => {
    await browser?.close()
  })

  async function measure(viewport: { width: number; height: number }, scale = 1) {
    const { chromium } = await import('playwright')
    browser ??= await chromium.launch({ headless: true })
    const page = await browser.newPage({ viewport, deviceScaleFactor: scale })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const shell = signInShell(appSrc)
    await page.setContent(signInDocument(shell, wallMarkup()), { waitUntil: 'load' })
    return page.evaluate(() => {
      const alphaOf = (color: string): number => {
        if (color === 'transparent') return 0
        const match = color.match(/rgba?\(([^)]+)\)/)
        if (!match) return 1
        const parts = match[1].split(',').map((part) => part.trim())
        return parts.length >= 4 ? Number(parts[3]) : 1
      }
      const boxOf = (el: Element | null): SurfaceBox | null => {
        if (!el) return null
        const rect = el.getBoundingClientRect()
        const style = getComputedStyle(el)
        return {
          width: rect.width,
          height: rect.height,
          top: rect.top,
          left: rect.left,
          background: style.backgroundColor,
          opacity: style.opacity
        }
      }
      const vw = window.innerWidth
      const vh = window.innerHeight
      const dims: string[] = []
      for (const el of document.querySelectorAll('body *')) {
        const style = getComputedStyle(el)
        const rect = el.getBoundingClientRect()
        const covers = rect.width >= vw - 1 && rect.height >= vh * 0.7
        const opacity = Number(style.opacity)
        const alpha = alphaOf(style.backgroundColor)
        const translucent = opacity < 0.98 || (alpha > 0.02 && alpha < 0.98)
        if (covers && translucent) dims.push(String((el as HTMLElement).className))
      }
      return {
        vw,
        vh,
        stage: boxOf(document.querySelector('.onboard-stage')),
        fill: boxOf(document.querySelector('.signin-exclusive-fill')),
        close: document.querySelector('[data-win-close]') != null,
        dims
      }
    })
  }

  it('covers the Mac and Windows viewports with the welcome stage and no dim overlay', async () => {
    expect(appSrc).toContain(`className="${WELCOME_SURFACE}"`)
    expect(wallSrc).toContain('signin-exclusive-fill')
    expect(css).toMatch(/\.signin-exclusive-fill\s*\{[^}]*min-height:\s*100%/)
    const shell = signInShell(appSrc)
    expect(shell.outer).toBe(WELCOME_SURFACE)

    for (const viewport of [
      { ...MAC.viewport, scale: 1 },
      { ...WIN32.viewport, scale: WIN32.scale }
    ]) {
      const measured = await measure(viewport, viewport.scale)
      expect(measured.close).toBe(false)
      expect(measured.dims).toEqual([])
      expect(measured.stage).not.toBeNull()
      expect(measured.fill).not.toBeNull()
      expect(measured.stage!.left).toBeLessThanOrEqual(1)
      expect(measured.stage!.top).toBeLessThanOrEqual(1)
      expect(measured.stage!.width).toBeGreaterThanOrEqual(measured.vw - 1)
      expect(measured.stage!.height).toBeGreaterThanOrEqual(measured.vh - 1)
      expect(measured.stage!.opacity).toBe('1')
      expect(measured.stage!.background).toBe('rgb(5, 1, 10)')
      expect(measured.fill!.left).toBeLessThanOrEqual(1)
      expect(measured.fill!.top).toBeLessThanOrEqual(1)
      expect(measured.fill!.width).toBeGreaterThanOrEqual(measured.vw - 1)
      expect(measured.fill!.height).toBeGreaterThanOrEqual(measured.vh - 1)
      expect(Number(measured.fill!.opacity)).toBeGreaterThanOrEqual(0.98)
    }
  })
})

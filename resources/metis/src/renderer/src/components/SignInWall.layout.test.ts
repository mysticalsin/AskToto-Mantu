import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Browser, Page } from 'playwright'
import { SignInWall } from './SignInWall'

/**
 * Microsoft sign-in button on the first-run wall.
 * Guidance: https://learn.microsoft.com/en-us/entra/identity-platform/howto-add-branding-in-apps
 * The official dark asset is 215 by 41 (ms-symbollockup_signin_dark.svg) and the redline diagram
 * marks the control 41 px tall. Logo lockup is 21 by 21. Width stays under a sane cap (260).
 * The control must also sit near the vertical middle, not in a short card glued to the top.
 */

const REPO = resolve(__dirname, '../../../..')
const ASSETS = join(REPO, 'out', 'renderer', 'assets')

const MAX_HEIGHT = 41
const MAX_WIDTH = 260
const MAX_VIEWPORT_SHARE = 0.1
const CENTER_TOLERANCE = 0.18

const VIEWPORTS = [
  { id: '900x600', width: 900, height: 600, deviceScaleFactor: 1 },
  { id: '1280x800', width: 1280, height: 800, deviceScaleFactor: 1 },
  { id: '1440x900', width: 1440, height: 900, deviceScaleFactor: 1 },
  { id: '1920x1080', width: 1920, height: 1080, deviceScaleFactor: 1 },
  { id: '1440x900-dpr2', width: 1440, height: 900, deviceScaleFactor: 2 }
] as const

function compiledAppCss(): string {
  const files = existsSync(ASSETS) ? readdirSync(ASSETS).filter((name) => /^index-.*\.css$/.test(name)) : []
  if (files.length === 0) {
    throw new Error(`no compiled index-*.css under ${ASSETS}: run \`npm run build\` before the layout tests`)
  }
  return files.map((name) => readFileSync(join(ASSETS, name), 'utf8')).join('\n')
}

function wallMarkup(): string {
  return renderToStaticMarkup(
    createElement(SignInWall, {
      status: { configured: true, signedIn: false, enforced: true, domain: 'example.com', name: 'Synthetic User' },
      onSignIn: async () => ({ ok: false, error: 'blocked' })
    })
  )
}

function pageHtml(markup: string, css: string): string {
  return `<!doctype html><html lang="en" class="dark"><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"><div class="w-full p-1.5">${markup}</div></div></body></html>`
}

describe('Microsoft sign-in button layout', () => {
  let browser: Browser
  let css = ''

  beforeAll(async () => {
    css = compiledAppCss()
    const { chromium } = await import('playwright')
    browser = await chromium.launch({ headless: true })
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
  })

  for (const viewport of VIEWPORTS) {
    it(`${viewport.id}: button is at most 41 px tall, within 260 px wide, under 10% of the viewport, and centered`, async () => {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: viewport.deviceScaleFactor
      })
      const page: Page = await context.newPage()
      await page.setContent(pageHtml(wallMarkup(), css), { waitUntil: 'domcontentloaded' })
      const box = await page.evaluate(() => {
        const button = Array.from(document.querySelectorAll('button')).find((el) =>
          (el.textContent || '').includes('Sign in with Microsoft')
        )
        if (!button) return null
        const r = button.getBoundingClientRect()
        const logo = button.querySelector('svg')
        const logoBox = logo?.getBoundingClientRect()
        return {
          width: r.width,
          height: r.height,
          y: r.y,
          viewportHeight: window.innerHeight,
          logoWidth: logoBox?.width ?? 0,
          logoHeight: logoBox?.height ?? 0
        }
      })
      await context.close()
      expect(box, viewport.id).not.toBeNull()
      const measured = box!
      expect(measured.height, viewport.id).toBeLessThanOrEqual(MAX_HEIGHT)
      expect(measured.width, viewport.id).toBeLessThanOrEqual(MAX_WIDTH)
      expect(measured.height / measured.viewportHeight, viewport.id).toBeLessThanOrEqual(MAX_VIEWPORT_SHARE)
      const center = measured.y + measured.height / 2
      expect(Math.abs(center - measured.viewportHeight / 2), viewport.id).toBeLessThanOrEqual(
        measured.viewportHeight * CENTER_TOLERANCE
      )
      expect(measured.logoWidth, viewport.id).toBeLessThanOrEqual(21)
      expect(measured.logoHeight, viewport.id).toBeLessThanOrEqual(21)
      expect(measured.logoWidth, viewport.id).toBeGreaterThanOrEqual(19)
      expect(measured.logoHeight, viewport.id).toBeGreaterThanOrEqual(19)
    }, 30_000)
  }
})

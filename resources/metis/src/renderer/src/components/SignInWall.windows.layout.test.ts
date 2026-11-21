import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Browser } from 'playwright'
import { SignInWall } from './SignInWall'

/**
 * Windows renderer emulation (not a Windows machine). Logical CSS size is the
 * physical size divided by the scale, which is how a 1366x768 panel at 150%
 * lays out. The frameless window (frame: false, no titleBarOverlay) still has
 * to keep the Microsoft button, Skip, and the card out of the 32 px caption
 * and the top-right window controls.
 *
 * https://learn.microsoft.com/en-us/entra/identity-platform/howto-add-branding-in-apps
 */

const REPO = resolve(__dirname, '../../../..')
const ASSETS = join(REPO, 'out', 'renderer', 'assets')
const CAPTION_PX = 32
const MAX_HEIGHT = 41
const MAX_WIDTH = 260

const SCREENS = [
  { width: 1366, height: 768 },
  { width: 1536, height: 864 },
  { width: 1920, height: 1080 }
] as const
const SCALES = [1, 1.25, 1.5] as const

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
      status: { configured: true, signedIn: false, enforced: true, domain: 'example.com' },
      onSignIn: async () => ({ ok: false, error: 'blocked' }),
      onSkip: () => undefined,
      platform: 'win32'
    } as never)
  )
}

function pageHtml(markup: string, css: string): string {
  return `<!doctype html><html lang="en" class="dark win32"><head><meta charset="utf-8"><style>
    ${css}
    html.win32, html.win32 body { font-family: "Segoe UI", system-ui, sans-serif; }
    html.win32 { scrollbar-width: auto; scrollbar-color: #c4c4c4 #1a1a1a; }
  </style></head><body><div id="root"><div class="w-full p-1.5">${markup}</div></div></body></html>`
}

describe('Windows sign-in layout (renderer emulation)', () => {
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

  for (const screen of SCREENS) {
    for (const scale of SCALES) {
      const cssWidth = Math.round(screen.width / scale)
      const cssHeight = Math.round(screen.height / scale)
      const id = `${screen.width}x${screen.height}@${scale}`
      it(`${id} (${cssWidth}x${cssHeight} css): button, caption, and Skip fit`, async () => {
        const context = await browser.newContext({
          viewport: { width: cssWidth, height: cssHeight },
          deviceScaleFactor: scale,
          userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36'
        })
        await context.addInitScript(() => {
          Object.defineProperty(navigator, 'platform', { get: () => 'Win32' })
        })
        const page = await context.newPage()
        await page.setContent(pageHtml(wallMarkup(), css), { waitUntil: 'domcontentloaded' })
        const box = await page.evaluate((caption) => {
          const button = Array.from(document.querySelectorAll('button')).find((el) =>
            (el.textContent || '').includes('Sign in with Microsoft')
          )
          const skip = Array.from(document.querySelectorAll('button')).find((el) =>
            (el.textContent || '').includes('Skip for now')
          )
          const close = document.querySelector('[data-win-close]')
          const card = document.querySelector('.cl-root')
          const rect = (el: Element | null) => {
            if (!el) return null
            const r = el.getBoundingClientRect()
            return { top: r.top, right: r.right, bottom: r.bottom, left: r.left, width: r.width, height: r.height }
          }
          return {
            button: rect(button),
            skip: rect(skip),
            close: rect(close),
            card: rect(card),
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            scrollWidth: document.documentElement.scrollWidth,
            scrollHeight: document.documentElement.scrollHeight,
            caption
          }
        }, CAPTION_PX)
        await context.close()
        expect(box.button, id).not.toBeNull()
        expect(box.skip, id).not.toBeNull()
        expect(box.close, id).not.toBeNull()
        expect(box.card, id).not.toBeNull()
        const button = box.button!
        const skip = box.skip!
        const close = box.close!
        const card = box.card!
        expect(button.height, id).toBeLessThanOrEqual(MAX_HEIGHT)
        expect(button.width, id).toBeLessThanOrEqual(MAX_WIDTH)
        expect(box.scrollWidth, id).toBeLessThanOrEqual(box.innerWidth + 1)
        expect(card.top, id).toBeGreaterThanOrEqual(box.caption)
        expect(card.left, id).toBeGreaterThanOrEqual(0)
        expect(card.right, id).toBeLessThanOrEqual(box.innerWidth + 1)
        expect(card.bottom, id).toBeLessThanOrEqual(box.innerHeight + 1)
        expect(skip.top, id).toBeGreaterThanOrEqual(box.caption)
        expect(skip.bottom, id).toBeLessThanOrEqual(box.innerHeight)
        expect(close.top, id).toBeGreaterThanOrEqual(0)
        expect(close.bottom, id).toBeLessThanOrEqual(box.caption + 1)
        expect(close.right, id).toBeGreaterThan(box.innerWidth - 8)
        expect(button.top, id).toBeGreaterThanOrEqual(close.bottom - 1)
      }, 30_000)
    }
  }
})

/**
 * H5 — exclusive coach onboarding clips Next on a 420×120 stage.
 *
 * Product window: `exclusiveOnboardingBounds` is the display (never a hard-coded 420×120).
 * A display/work area that is itself 420×120 therefore stays 420×120. CDP on that surface
 * measured Next at top ≈ 220, height ≈ 52, nextFullyInView false, while the mute chip stayed
 * in the visible band. The primary advance control must be fully inside that viewport and
 * hittable. A normal exclusive stage (above the short-stage cutoff) keeps the hero stack.
 *
 * Right-edge presentation is not this stage: right-edge stays `edge-chat`, top-center stays
 * `top-bar`. This file does not retarget either.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Browser, Page } from 'playwright'
import { closeChromium } from '../../../test-helpers/launch-chromium'
import { exclusiveOnboardingBounds } from '../../../main/island/geometry'
import { resolveOverlayPresentation } from '../../../shared/overlay-presentation'

/** Measured exclusive coach viewport (H5). Not a separate Electron constant. */
export const COACH_EXCLUSIVE_VIEWPORT = { width: 420, height: 120 } as const
/** Shortest stage the hero stack still overflows. Matches the CSS cutoff. */
export const COACH_EXCLUSIVE_SHORT_STAGE_MAX_PX = 360

const CSS_DIR = join(__dirname, '../styles')
const STAGE_CSS = readFileSync(join(CSS_DIR, 'onboarding-stage.css'), 'utf8')
const SCENE_CSS = readFileSync(join(CSS_DIR, 'onboarding-scenes.css'), 'utf8')

/** Tailwind utilities the exclusive hero shell uses. Specificity stays below the stage rules. */
const HERO_SHELL_UTILITIES = `
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; height: 100%; background: #05010a; }
.relative { position: relative; }
.z-10 { z-index: 10; }
.flex { display: flex; }
.flex-col { flex-direction: column; }
.flex-1 { flex: 1 1 0%; }
.h-full { height: 100%; }
.h-9 { height: 2.25rem; }
.w-full { width: 100%; }
.min-h-0 { min-height: 0; }
.shrink-0 { flex-shrink: 0; }
.items-center { align-items: center; }
.justify-center { justify-content: center; }
.overflow-hidden { overflow: hidden; }
.px-10 { padding-left: 2.5rem; padding-right: 2.5rem; }
.pt-3 { padding-top: 0.75rem; }
.gap-2 { gap: 0.5rem; }
.gap-5 { gap: 1.25rem; }
.gap-6 { gap: 1.5rem; }
.select-none { user-select: none; }
.text-center { text-align: center; }
`

const HERO_SHELL = `
<div class="onboard-stage onboard-stage--portal-open onboard-exclusive-lock">
  <div class="onboard-portal-content relative z-10 flex h-full min-h-0 w-full flex-col">
    <div class="onboard-root relative z-10 flex h-full w-full select-none flex-col items-center overflow-hidden px-10 text-center">
      <button type="button" class="onboard-mute no-drag focus-ring" aria-label="Mute music"></button>
      <div class="onboard-tour-chrome flex h-9 shrink-0 items-center justify-center pt-3"></div>
      <div class="onboard-tour-slot flex min-h-0 w-full flex-1 flex-col items-center gap-6">
        <div class="hero-welcome relative z-10 flex flex-col items-center gap-5">
          <div class="scene-enter flex flex-col items-center gap-5">
            <div class="hero-mark onboard-mark-land" aria-hidden="true">
              <img alt="" style="width:96px;height:96px" />
            </div>
            <div class="flex flex-col items-center gap-2">
              <h1 class="hero-wordmark">Métis</h1>
              <p class="hero-tagline">Your on-device meeting copilot.</p>
            </div>
          </div>
          <button type="button" class="onboard-cta no-drag focus-ring">Next</button>
          <p class="hero-byline">Mantu · Metis Maintainers</p>
        </div>
      </div>
    </div>
  </div>
</div>
`

interface Box {
  x: number
  y: number
  width: number
  height: number
}

function fullyInView(box: Box, viewport: { width: number; height: number }): boolean {
  return (
    box.width > 0 &&
    box.height > 0 &&
    box.x >= -0.5 &&
    box.y >= -0.5 &&
    box.x + box.width <= viewport.width + 0.5 &&
    box.y + box.height <= viewport.height + 0.5
  )
}

async function mountHero(page: Page, viewport: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(viewport)
  await page.setContent(
    `<!doctype html><html class="dark"><head><meta charset="utf-8" /></head><body>${HERO_SHELL}</body></html>`,
    { waitUntil: 'load' }
  )
  await page.addStyleTag({ content: HERO_SHELL_UTILITIES })
  await page.addStyleTag({ content: STAGE_CSS })
  await page.addStyleTag({ content: SCENE_CSS })
  await page.locator('button.onboard-cta').waitFor({ state: 'attached' })
}

async function nextBox(page: Page): Promise<Box> {
  const box = await page.locator('button.onboard-cta').boundingBox()
  if (!box) throw new Error('Next has no layout box')
  return box
}

describe('exclusive coach surface window', () => {
  it('keeps exclusive onboarding on the display, so a 420×120 work area stays 420×120', () => {
    const coach = { x: 0, y: 0, width: COACH_EXCLUSIVE_VIEWPORT.width, height: COACH_EXCLUSIVE_VIEWPORT.height }
    expect(exclusiveOnboardingBounds(coach, coach)).toEqual(coach)
    const macbook = { x: 0, y: 0, width: 1512, height: 982 }
    const stage = exclusiveOnboardingBounds(macbook, macbook)
    expect(stage.height).toBeGreaterThan(COACH_EXCLUSIVE_SHORT_STAGE_MAX_PX)
    expect(stage).toEqual(macbook)
  })

  it('leaves right-edge and top-center presentation alone', () => {
    expect(resolveOverlayPresentation({ placement: 'right-edge', layout: 'hide' })).toMatchObject({
      placement: 'right-edge',
      surface: 'edge-chat'
    })
    expect(resolveOverlayPresentation({ placement: 'right-edge', layout: 'bar' })).toMatchObject({
      placement: 'right-edge',
      layout: 'island',
      surface: 'edge-chat'
    })
    expect(resolveOverlayPresentation({ placement: 'top-center', layout: 'bar' })).toMatchObject({
      placement: 'top-center',
      surface: 'top-bar'
    })
  })
})

describe('H5 Next is fully in view on the exclusive coach surface', () => {
  let browser: Browser

  beforeAll(async () => {
    const { chromium } = await import('playwright')
    browser = await chromium.launch({ headless: true })
  }, 120_000)

  afterAll(async () => {
    await closeChromium(browser)
  })

  it('places Next fully inside the 420×120 coach stage and hit-tests the button', async () => {
    const page = await browser.newPage()
    try {
      await mountHero(page, COACH_EXCLUSIVE_VIEWPORT)
      const box = await nextBox(page)
      expect(fullyInView(box, COACH_EXCLUSIVE_VIEWPORT)).toBe(true)
      expect(box.height).toBeGreaterThanOrEqual(52)
      expect(box.width).toBeGreaterThanOrEqual(220)
      const hit = await page.evaluate(({ x, y }) => {
        const el = document.elementFromPoint(x, y)
        const button = el?.closest('button')
        return button?.textContent?.trim() ?? el?.tagName ?? null
      }, { x: box.x + box.width / 2, y: box.y + box.height / 2 })
      expect(hit).toBe('Next')
    } finally {
      await page.close()
    }
  })

  it('keeps the fullscreen hero stack: wordmark, tagline, and a 52×220 Next', async () => {
    const viewport = { width: 1280, height: 800 }
    const page = await browser.newPage()
    try {
      await mountHero(page, viewport)
      const box = await nextBox(page)
      expect(fullyInView(box, viewport)).toBe(true)
      expect(box.height).toBeGreaterThanOrEqual(52)
      expect(box.width).toBeGreaterThanOrEqual(220)
      const tagline = await page.locator('.hero-tagline').boundingBox()
      const wordmark = await page.locator('.hero-wordmark').boundingBox()
      expect(tagline && fullyInView(tagline, viewport)).toBe(true)
      expect(wordmark && wordmark.y < box.y).toBe(true)
    } finally {
      await page.close()
    }
  })
})

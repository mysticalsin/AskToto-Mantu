import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser } from 'playwright'
import { SPA_CSS } from '../../spa/manifest'
import { fixtureDashboard } from '../fixture'
import { renderRealtime } from './realtime'

let browser: Browser
beforeAll(async () => { browser = await chromium.launch({ headless: true }) })
afterAll(async () => { await browser?.close() }, 30_000)

describe('Realtime map legibility', () => {
  it('MQA-378 shows a complete compact map and a readable recorded-location key at desktop and 390px', async () => {
    const data = await fixtureDashboard()
    data.roi.liveSeats = 0
    const html = renderRealtime(data, { now: data.now, theme: 'dark' })
    const page = await browser.newPage({ viewport: { width: 1000, height: 900 } })
    await page.setContent(`<html data-theme="dark"><head><style>${SPA_CSS}</style></head><body><main class="wrap">${html}</main></body></html>`)

    for (const width of [1000, 390]) {
      await page.setViewportSize({ width, height: 900 })
      const layout = await page.evaluate(() => {
        const root = document.querySelector('#map-root')!.getBoundingClientRect()
        const svg = document.querySelector('.rt-map-svg')!.getBoundingClientRect()
        const key = document.querySelector<HTMLElement>('[data-map-key]')!
        const keyRect = key.getBoundingClientRect()
        const zoom = document.querySelector<HTMLElement>('[data-zoom-in]')!.getBoundingClientRect()
        return {
          mapSlack: root.height - svg.height,
          keyVisible: getComputedStyle(key).visibility === 'visible' && keyRect.width > 0,
          keyInsideMap: keyRect.left >= root.left && keyRect.right <= root.right,
          zoomWidth: zoom.width,
          cityLabelVisible: getComputedStyle(document.querySelector('.rt-pin-label')!).display !== 'none',
          overflow: document.documentElement.scrollWidth > innerWidth
        }
      })
      expect(layout.mapSlack).toBeLessThanOrEqual(2)
      expect(layout.keyVisible).toBe(true)
      expect(layout.keyInsideMap).toBe(true)
      expect(layout.zoomWidth).toBeGreaterThanOrEqual(24)
      expect(layout.cityLabelVisible).toBe(width === 1000)
      expect(layout.overflow).toBe(false)
      if (width === 1000) {
        const overlaps = await page.evaluate(() => {
          const labels = [...document.querySelectorAll('.rt-pin-label, .rt-country-pill')]
            .filter((element) => getComputedStyle(element).display !== 'none')
            .map((element) => ({ name: element.textContent?.trim() || '', box: element.getBoundingClientRect() }))
            .filter(({ box }) => box.width > 0 && box.height > 0)
          const collisions: string[] = []
          for (let i = 0; i < labels.length; i++) {
            for (let j = i + 1; j < labels.length; j++) {
              const a = labels[i]!
              const b = labels[j]!
              if (a.box.left < b.box.right && a.box.right > b.box.left && a.box.top < b.box.bottom && a.box.bottom > b.box.top) {
                collisions.push(`${a.name} / ${b.name}`)
              }
            }
          }
          for (const pill of document.querySelectorAll('.rt-country-pill')) {
            const a = pill.getBoundingClientRect()
            for (const dot of document.querySelectorAll('.rt-pin-dot')) {
              const b = dot.getBoundingClientRect()
              if (a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top) {
                collisions.push(`${pill.textContent?.trim()} / location marker`)
              }
            }
          }
          return collisions
        })
        expect(overlaps, 'MQA-378 projected map labels must not collide at 1000px').toEqual([])
        expect(await page.locator('[data-pin][aria-label]').count()).toBe(data.map.dots.length)
        const hiddenPin = page.locator('[data-pin]:has(.rt-pin-label[data-label-hidden])').first()
        expect(await hiddenPin.count()).toBe(1)
        expect(await hiddenPin.getAttribute('aria-label')).toContain('last reported location')
        await hiddenPin.focus()
        expect(await hiddenPin.locator('.rt-pin-label').evaluate((label) => getComputedStyle(label).display)).not.toBe('none')
        await page.locator('[data-zoom-in]').focus()
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      }
      const path = process.env.METIS_MQA378_SCREENSHOT_DIR
      if (path) await page.locator('[data-world-map]').screenshot({ path: `${path}/mqa378-${width}.png` })
    }
    await page.close()
  }, 30_000)

  it('MQA-378 keeps one last-reported place separate from LIVE 0', async () => {
    const data = await fixtureDashboard()
    data.roi.liveSeats = 0
    data.map.dots = [{ country: 'CA', city: 'Longueuil', lat: 45.53, lon: -73.52 }]
    data.map.countries = [{ iso: 'CA', devices: 91 }]
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } })
    await page.setContent(`<html data-theme="dark"><head><style>${SPA_CSS}</style></head><body><main class="wrap">${renderRealtime(data, { now: data.now, theme: 'dark' })}</main></body></html>`)
    expect(await page.locator('[data-world-live]').textContent()).toContain('LIVE 0')
    expect(await page.locator('[data-map-key]').textContent()).toContain('Last reported · 1 mapped place')
    expect(await page.locator('[data-pin]').count()).toBe(1)
    await page.locator('[data-pin]').focus()
    expect(await page.locator('.rt-pin-orbit').evaluate((orbit) => getComputedStyle(orbit).strokeWidth)).toBe('4px')
    await page.locator('[data-zoom-in]').focus()
    expect(await page.locator('[data-zoom-in]').evaluate((button) => getComputedStyle(button).outlineStyle)).toBe('solid')
    const path = process.env.METIS_MQA378_SCREENSHOT_DIR
    if (path) await page.locator('[data-world-map]').screenshot({ path: `${path}/mqa378-one-place.png` })
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' })
    const forced = await page.evaluate(() => ({
      ocean: getComputedStyle(document.querySelector('.world-ocean')!).fill,
      land: getComputedStyle(document.querySelector('.world-land')!).fill
    }))
    expect(forced.land).not.toBe(forced.ocean)
    await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference' })
    await page.setContent(`<html data-theme="light"><head><style>${SPA_CSS}</style></head><body><main class="wrap">${renderRealtime(data, { now: data.now, theme: 'light' })}</main></body></html>`)
    if (path) await page.locator('[data-world-map]').screenshot({ path: `${path}/mqa378-one-place-light.png` })
    await page.close()
  }, 30_000)
})

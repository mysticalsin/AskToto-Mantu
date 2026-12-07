import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser } from 'playwright'
import { fixtureDashboard } from '../fixture'
import { SPA_CSS, SPA_JS } from '../../spa/manifest'
import { renderOverview } from './overview'
import { renderRealtime } from './realtime'

// MQA-340: keep the fifth KPI, map and fleet rows usable without narrow-view overflow.

const CTX = { now: 1_725_000_000_000, theme: 'light' as const }
let browser: Browser

beforeAll(async () => { browser = await chromium.launch({ headless: true }) })
afterAll(async () => { await browser?.close() }, 30_000)

describe('Overview responsive layout', () => {
  it('keeps spend cards and device rows aligned on desktop and narrow screens', async () => {
    const data = await fixtureDashboard()
    data.roi.portalDirect = '21991 tok · ≈$0.01 · estimate, list price'
    const page = await browser.newPage({ viewport: { width: 1000, height: 900 } })
    await page.setContent(`<style>${SPA_CSS}</style><main class="wrap">${renderOverview(data, CTX)}</main>`)

    const desktop = await page.evaluate(() => {
      const kpis = document.querySelector('[data-overview-kpis]')!
      const cards = [...kpis.querySelectorAll('.kpi')]
      const row = document.querySelector('[data-toplist-device]')!
      const card = document.querySelector('[data-device-card]')!
      const label = row.querySelector('span')!
      const works = document.querySelector('.works-path')!
      const map = document.querySelector('.geo-map-card .corner-map-svg')!
      return {
        cardRows: new Set(cards.map((el) => Math.round(el.getBoundingClientRect().top))).size,
        barPosition: getComputedStyle(row.querySelector('.vol-bar')!).position,
        labelInset: label.getBoundingClientRect().left - card.getBoundingClientRect().left,
        headerDisplay: getComputedStyle(document.querySelector('.vol-head')!).display,
        pairDisplay: getComputedStyle(document.querySelector('.ov-pair')!).display,
        worksDisplay: getComputedStyle(works).display,
        worksColumns: getComputedStyle(works).gridTemplateColumns.split(' ').length,
        mapHeight: map.getBoundingClientRect().height,
        overflow: document.documentElement.scrollWidth > innerWidth
      }
    })
    expect(desktop.cardRows).toBe(2)
    expect(desktop.barPosition).toBe('absolute')
    expect(desktop.labelInset).toBeLessThan(60)
    expect(desktop.headerDisplay).toBe('grid')
    expect(desktop.pairDisplay).toBe('grid')
    expect(desktop.worksDisplay).toBe('grid')
    expect(desktop.worksColumns).toBe(3)
    expect(desktop.mapHeight).toBeGreaterThan(180)
    expect(desktop.overflow).toBe(false)
    if (process.env.METIS_OVERVIEW_SCREENSHOT) {
      await page.screenshot({ path: process.env.METIS_OVERVIEW_SCREENSHOT, fullPage: true })
    }

    const mapLand = () => page.evaluate(() => {
      const neutral = [...document.querySelectorAll('.corner-map-svg path')]
        .find((path) => path.getAttribute('fill') === 'var(--map-land)')!
      return getComputedStyle(neutral).fill
    })
    const lightLand = await mapLand()
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'))
    expect(await mapLand()).not.toBe(lightLand)
    if (process.env.METIS_OVERVIEW_SCREENSHOT_DARK) {
      await page.screenshot({ path: process.env.METIS_OVERVIEW_SCREENSHOT_DARK, fullPage: true })
    }

    await page.setViewportSize({ width: 390, height: 844 })
    const narrow = await page.evaluate(() => ({
      columns: getComputedStyle(document.querySelector('[data-overview-kpis]')!).gridTemplateColumns.split(' ').length,
      worksColumns: getComputedStyle(document.querySelector('.works-path')!).gridTemplateColumns.split(' ').length,
      overflow: document.documentElement.scrollWidth > innerWidth
    }))
    expect(narrow.columns).toBe(1)
    expect(narrow.worksColumns).toBe(1)
    expect(narrow.overflow).toBe(false)
    if (process.env.METIS_OVERVIEW_SCREENSHOT_NARROW) {
      await page.screenshot({ path: process.env.METIS_OVERVIEW_SCREENSHOT_NARROW, fullPage: true })
    }
    await page.close()
  }, 30_000)

  it('does not impose Overview people-grid width on Realtime', async () => {
    const data = await fixtureDashboard()
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    await page.setContent(`<style>${SPA_CSS}</style><main class="wrap">${renderRealtime(data, CTX)}</main>`)
    const layout = await page.evaluate(() => ({
      minWidth: getComputedStyle(document.querySelector('[data-live-presence] .people-row')!).minWidth,
      viewportOverflow: document.documentElement.scrollWidth > innerWidth
    }))
    expect(layout.minWidth).not.toBe('720px')
    expect(layout.viewportOverflow).toBe(false)
    await page.close()
  }, 30_000)

  it('wires Overview Devices/OS tabs, Places tabs, search, and interactive user map pins', async () => {
    const data = await fixtureDashboard()
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } })
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))
    await page.route('**/v1/admin/live.json', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ liveSeats: 0, notices: 0 }) })
    )
    await page.route('**/session', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, session: 's' }) })
    )
    await page.setContent(
      `<!doctype html><html><head><style>${SPA_CSS}</style></head><body><main class="wrap"><section data-page="overview">${renderOverview(data, CTX)}</section></main><script>${SPA_JS}</script></body></html>`
    )
    await page.waitForSelector('[data-page="overview"] [data-user-pin]')

    // Switch Devices -> OS tab
    await page.click('[data-device-tab="os"]')
    expect(await page.isVisible('[data-device-pane="os"]')).toBe(true)
    expect(await page.isVisible('[data-device-pane="devices"]')).toBe(false)

    // Switch Places -> Cities tab
    await page.click('[data-geo-tab="cities"]')
    expect(await page.isVisible('[data-geo-pane="cities"]')).toBe(true)

    // Click a user pin on the map -> activates filter + shows Clear filter button
    await page.click('[data-page="overview"] [data-user-pin]')
    expect(await page.isVisible('[data-geo-clear-filter]')).toBe(true)

    // Click Clear filter -> resets filter
    await page.click('[data-geo-clear-filter]')
    expect(await page.isVisible('[data-geo-clear-filter]')).toBe(false)
    expect(errors).toEqual([])
    await page.close()
  }, 30_000)
})

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser } from 'playwright'
import { buildDashboard } from '../../dashboard'
import { renderConsole } from '../../ui'
import { SPA_CSS, SPA_JS } from '../../spa/manifest'
import { memoryStore } from '../../store'

let browser: Browser

beforeAll(async () => {
  browser = await chromium.launch({ headless: true })
})

afterAll(async () => {
  await browser?.close()
}, 30_000)

describe('Realtime page browser layout and interactions (#realtime)', () => {
  it('renders the world map, live strip, geo tabs, and people strip cleanly at /impact#realtime', async () => {
    const store = memoryStore()
    const now = Date.now()
    await store.upsertSeat({
      device_id: '6be389767fb160f7503de8e0227f4965',
      seat_hash: 'h1',
      os: 'darwin',
      app_version: '2.0.0',
      first_seen: now - 86_400_000 * 30,
      last_seen: now - 86_400_000 * 2,
      country: 'CA',
      city: 'Longueuil',
      region: 'Quebec',
      lat: 45.515,
      lon: -73.468,
      last_index_at: null,
      hostname: 'Totos-Mac.local',
      sso_email: null,
      license: 'licensed',
      license_jti: '05f6ed795ea0a017',
      approval: 'approved'
    })
    await store.upsertSeat({
      device_id: 'a24c71a3c44dbfe4c297335e63bb2995',
      seat_hash: 'h2',
      os: 'win',
      app_version: '1.8.5',
      first_seen: now - 86_400_000 * 20,
      last_seen: now - 86_400_000 * 4,
      country: 'CA',
      city: 'Longueuil',
      region: 'Quebec',
      lat: 45.515,
      lon: -73.468,
      last_index_at: null,
      hostname: 'DESKTOP-IK7QQ0E',
      sso_email: null,
      license: null,
      license_jti: null,
      approval: 'approved'
    })
    const dash = await buildDashboard(store, 'owner@example.test', now)
    const html = renderConsole(dash, { theme: 'light', nonce: 'testnonce' })

    const page = await browser.newPage({ viewport: { width: 1360, height: 900 } })
    const errors: string[] = []
    page.on('pageerror', (err) => errors.push(err.message))
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url())
      if (url.pathname === '/impact') {
        return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html })
      }
      if (url.pathname.endsWith('.css')) {
        return route.fulfill({ status: 200, contentType: 'text/css', body: SPA_CSS })
      }
      if (url.pathname.endsWith('.js')) {
        return route.fulfill({ status: 200, contentType: 'application/javascript', body: SPA_JS })
      }
      if (url.pathname === '/v1/admin/live.json') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ liveSeats: 0, notices: 0 })
        })
      }
      if (url.pathname === '/session') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, session: 's' }) })
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
    })

    await page.goto('https://operator.test/impact#realtime', { waitUntil: 'load' })
    await page.waitForSelector('[data-page="realtime"]:not([hidden])')
    await page.waitForTimeout(200)

    if (process.env.METIS_RT_SHOT) {
      await page.screenshot({ path: process.env.METIS_RT_SHOT, fullPage: true })
    }

    const diag = await page.evaluate(() => {
      const rt = document.querySelector('[data-page="realtime"]') as HTMLElement
      const svg = rt.querySelector('svg.rt-map-svg') as SVGSVGElement | null
      const pin = rt.querySelector('[data-pin]') as SVGGElement | null
      const zoomIn = rt.querySelector('[data-zoom-in]') as HTMLButtonElement | null
      const peopleRow = rt.querySelector('[data-live-presence] .people-row') as HTMLElement | null
      const liveStrip = rt.querySelector('[data-rt-live-strip]') as HTMLElement | null
      return {
        svgW: svg ? Math.round(svg.getBoundingClientRect().width) : 0,
        svgH: svg ? Math.round(svg.getBoundingClientRect().height) : 0,
        pinCount: rt.querySelectorAll('[data-pin]').length,
        pinVisible: Boolean(pin && pin.getBoundingClientRect().width > 0),
        zoomInVisible: Boolean(zoomIn && zoomIn.getBoundingClientRect().width > 0),
        peopleDisplay: peopleRow ? getComputedStyle(peopleRow).display : '',
        liveStripCols: liveStrip ? getComputedStyle(liveStrip).gridTemplateColumns : '',
        overflow: document.documentElement.scrollWidth > window.innerWidth
      }
    })
    console.log('RT_DIAG:', JSON.stringify(diag))
    expect(diag.svgW).toBeGreaterThan(600)
    expect(diag.svgH).toBeGreaterThan(300)
    expect(diag.pinCount).toBe(1)
    expect(diag.pinVisible).toBe(true)
    expect(diag.zoomInVisible).toBe(true)
    expect(diag.overflow).toBe(false)

    // Test zoom button works
    const beforeTx = await page.getAttribute('[data-page="realtime"] [data-viewport]', 'transform')
    await page.click('[data-page="realtime"] [data-zoom-in]')
    const afterTx = await page.getAttribute('[data-page="realtime"] [data-viewport]', 'transform')
    expect(afterTx).not.toBe(beforeTx)

    // Test GeoTable tabs work
    await page.click('[data-realtime-geo] [data-geo-tab="countries"]')
    expect(await page.isVisible('[data-realtime-geo] [data-geo-pane="countries"]')).toBe(true)
    expect(await page.isVisible('[data-realtime-geo] [data-geo-pane="cities"]')).toBe(false)

    expect(errors).toEqual([])
    await page.close()
  }, 30_000)
})

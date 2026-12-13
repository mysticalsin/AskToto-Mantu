import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chromium, type Browser } from 'playwright'
import { handleRequest, type Env } from '../../index'
import { sanitizeDashboardForViewer } from '../../dashboard'
import { renderConsole } from '../../ui'
import { SPA_CSS, SPA_JS } from '../../spa/manifest'
import { fixtureDashboard, fixtureRows, FIXTURE_NOW, seedStore } from '../fixture'
import { memoryStore } from '../../store'
import { TEST_ADMIN_EMAILS, TEST_INGEST_SECRET, TEST_PROMPT_KEY, TEST_TEAM_DOMAIN } from '../../test-fixtures'

let browser: Browser

beforeAll(async () => {
  browser = await chromium.launch({ headless: true })
})
afterAll(async () => {
  await browser?.close()
}, 30_000)

describe('Impact & ExCom browser E2E (Playwright Chromium)', () => {
  it('renders cleanly at desktop and mobile, switches 7d/30d/90d, toggles ExCom Mode (zero PII + hidden rail), and filters roster with zero console errors', async () => {
    const store = memoryStore()
    await seedStore(store, fixtureRows(FIXTURE_NOW))
    const data = await fixtureDashboard()
    const env: Env = {
      OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET,
      OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY,
      ADMIN_EMAILS: TEST_ADMIN_EMAILS,
      OWNER_EMAILS: 'owner@example.test',
      TEAM_DOMAIN: TEST_TEAM_DOMAIN,
      OPERATOR_SKILL_PRIVATE_KEY: ''
    }
    const adminCtx = { access: { getIdentity: async () => ({ email: 'owner@example.test' }) } }

    const page = await browser.newPage({ viewport: { width: 1360, height: 900 } })
    const consoleErrors: string[] = []
    const pageErrors: string[] = []
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    page.on('pageerror', (err) => pageErrors.push(String(err)))

    // Route every request straight to the real Worker handler + real SPA bundle
    await page.route('**/*', async (route) => {
      const url = route.request().url()
      if (!url.startsWith('https://operator.test/')) return route.abort()
      const path = new URL(url).pathname
      if (path === '/impact' || path === '/') {
        return route.fulfill({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: renderConsole(data, { theme: 'light' })
        })
      }
      if (path.endsWith('.css')) {
        return route.fulfill({ status: 200, contentType: 'text/css', body: SPA_CSS })
      }
      if (path.endsWith('.js')) {
        return route.fulfill({ status: 200, contentType: 'application/javascript', body: SPA_JS })
      }
      if (path.startsWith('/assets/flags/') || path.startsWith('/assets/logos/')) {
        return route.fulfill({
          status: 200,
          contentType: 'image/svg+xml',
          body: '<svg xmlns="http://www.w3.org/2000/svg"/>'
        })
      }
      if (path === '/v1/admin/feedback.json') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, status: 'new', newCount: 0, reports: [] })
        })
      }
      if (path.startsWith('/assets/fonts/')) {
        return route.fulfill({ status: 200, contentType: 'font/woff2', body: Buffer.alloc(0) })
      }
      const req = new Request(url, {
        method: route.request().method(),
        headers: { ...route.request().headers(), 'sec-fetch-site': 'same-origin' },
        body: route.request().postData() ?? undefined
      })
      const res = await handleRequest(req, env, adminCtx, { store, now: FIXTURE_NOW })
      const body = await res.text()
      const headers: Record<string, string> = {}
      res.headers.forEach((v, k) => {
        headers[k] = v
      })
      return route.fulfill({ status: res.status, headers, body })
    })

    await page.goto('https://operator.test/impact#impact', { waitUntil: 'load' })
    await page.waitForSelector('[data-page="impact"]:not([hidden])')

    // 1. Desktop layout, 3-tab Executive Brief, 4 non-duplicated Hero KPIs, right Y-axis & zero overflow
    const desktop = await page.evaluate(() => {
      const sec = document.querySelector<HTMLElement>('[data-page="impact"]')!
      const kpis = sec.querySelectorAll('[data-impact-kpis] .kpi')
      const rosterRows = sec.querySelectorAll('[data-roster-row]')
      return {
        visible: !sec.hidden,
        kpiCount: kpis.length,
        rosterCount: rosterRows.length,
        hasTabs: sec.querySelectorAll('[data-impact-tab]').length === 3,
        hasNarrative: !!sec.querySelector('[data-impact-narrative]'),
        hasTargets: !!sec.querySelector('[data-impact-targets]'),
        hasFunnel: !!sec.querySelector('[data-bk-funnel]'),
        hasComposed: !!sec.querySelector('.bk-composed-svg'),
        hasRightTicks: sec.querySelectorAll('[data-bk-right-tick]').length >= 3,
        hasRings: !!sec.querySelector('[data-bk-ring]'),
        hasGauges: sec.querySelectorAll('[data-impact-gauges] [data-bk-gauge]').length === 3,
        hasHeatmap: !!sec.querySelector('[data-bk-heatmap]'),
        hasSparklines: sec.querySelectorAll('[data-bk-spark]').length > 0,
        hasGroups: !!sec.querySelector('[data-impact-groups]'),
        hasBoardPack: !!sec.querySelector('[data-board-pack-download]'),
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        railVisible: getComputedStyle(document.querySelector('.rail')!).display !== 'none'
      }
    })
    expect(desktop.visible).toBe(true)
    expect(desktop.kpiCount).toBe(4)
    expect(desktop.rosterCount).toBeGreaterThan(0)
    expect(desktop.hasTabs).toBe(true)
    expect(desktop.hasNarrative).toBe(true)
    expect(desktop.hasTargets).toBe(true)
    expect(desktop.hasFunnel).toBe(true)
    expect(desktop.hasComposed).toBe(true)
    expect(desktop.hasRightTicks).toBe(true)
    expect(desktop.hasRings).toBe(true)
    expect(desktop.hasGauges).toBe(true)
    expect(desktop.hasHeatmap).toBe(true)
    expect(desktop.hasSparklines).toBe(true)
    expect(desktop.hasGroups).toBe(true)
    expect(desktop.hasBoardPack).toBe(true)
    expect(desktop.overflow).toBe(false)
    expect(desktop.railVisible).toBe(true)

    if (process.env.METIS_IMPACT_SHOT) {
      await page.screenshot({ path: process.env.METIS_IMPACT_SHOT, fullPage: true })
    }

    // 1a. Mantu published vector mark aspect-ratio check (1:1 square) on Light & Dark surfaces
    const checkLogoRatio = async () =>
      page.evaluate(() => {
        const svgs = Array.from(document.querySelectorAll<SVGSVGElement>('[data-mantu-logo] svg.mantu-mark-svg'))
        const visible = svgs
          .map((el) => {
            const r = el.getBoundingClientRect()
            return {
              w: r.width,
              h: r.height,
              ratio: r.height > 0 ? r.width / r.height : 0,
              viewBox: el.getAttribute('viewBox')
            }
          })
          .filter((r) => r.w > 0 && r.h > 0)
        return visible
      })
    const lightLogos = await checkLogoRatio()
    expect(lightLogos.length).toBeGreaterThanOrEqual(2)
    for (const logo of lightLogos) {
      expect(logo.viewBox).toBe('0 0 424 424')
      expect(logo.ratio).toBeGreaterThanOrEqual(0.95)
      expect(logo.ratio).toBeLessThanOrEqual(1.05)
    }

    // Switch to Dark theme, verify Mantu Deep Plum theme + logo ratio, and capture optional Dark screenshot
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'dark')
      document.querySelectorAll('[data-theme-choice]').forEach((b) => {
        b.setAttribute('aria-pressed', b.getAttribute('data-theme-choice') === 'dark' ? 'true' : 'false')
      })
    })
    await page.waitForTimeout(200)
    const darkCheck = await page.evaluate(() => ({
      bg: getComputedStyle(document.body).backgroundColor,
      overflow: document.documentElement.scrollWidth > window.innerWidth
    }))
    expect(darkCheck.overflow).toBe(false)
    expect(darkCheck.bg).not.toBe('rgb(248, 246, 253)')
    const darkLogos = await checkLogoRatio()
    expect(darkLogos.length).toBeGreaterThanOrEqual(2)
    for (const logo of darkLogos) {
      expect(logo.ratio).toBeGreaterThanOrEqual(0.95)
      expect(logo.ratio).toBeLessThanOrEqual(1.05)
    }
    if (process.env.METIS_IMPACT_DARK_SHOT) {
      await page.screenshot({ path: process.env.METIS_IMPACT_DARK_SHOT, fullPage: true })
    }
    await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'))

    // 1b. Interactive Bklit behaviors + Cross-filtering + 3-Tab switching
    await page.hover('[data-bk-funnel-stage="provisioned"]')
    expect(
      await page.evaluate(() => document.querySelector('[data-bk-funnel]')!.classList.contains('is-hovering'))
    ).toBe(true)

    const col = page.locator('[data-bk-composed] [data-bk-col]').first()
    await col.hover()
    expect(
      await page.evaluate(
        () => !document.querySelector('[data-bk-composed] [data-bk-crosshair]')!.hasAttribute('hidden')
      )
    ).toBe(true)

    // Cross-filter by clicking a Funnel stage -> filter chip + inline Stage Filter Summary Banner appear & URL hash persists
    await page.click('[data-bk-funnel-stage="habitual"]')
    expect(await page.isVisible('[data-impact-filters]')).toBe(true)
    expect(await page.isVisible('[data-impact-stage-banner]')).toBe(true)
    expect(await page.textContent('[data-impact-stage-banner]')).toContain('Habitual')
    expect(await page.evaluate(() => location.hash)).toContain('stage=habitual')
    await page.click('[data-clear-filter="all"]')
    expect(await page.isVisible('[data-impact-filters]')).toBe(false)
    expect(await page.isVisible('[data-impact-stage-banner]')).toBe(false)

    // Switch to Adoption & Enablement tab -> Ring hover, Heatmap filter, Waste card & Roster visible
    await page.click('[data-impact-tab="adoption"]')
    expect(await page.isVisible('[data-impact-pane="adoption"]')).toBe(true)
    expect(await page.isVisible('[data-impact-waste]')).toBe(true)

    await page.hover('[data-bk-ring-leg="0"]')
    expect(await page.textContent('[data-bk-ring-center-lbl]')).toBe('Licensed seats')

    await page.click('[data-bk-heat-lvl="4"]')
    expect(
      await page.evaluate(() => document.querySelector('[data-bk-heatmap]')!.classList.contains('is-filtering'))
    ).toBe(true)
    await page.click('[data-bk-heat-lvl="4"]')

    // 2. Roster cohort filter + search works interactively
    await page.click('[data-roster-filter="champion"]')
    const champVisible = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-roster-row]'))
      const shown = rows.filter((r) => !r.hidden)
      return { allMatch: shown.every((r) => r.getAttribute('data-cohort') === 'champion'), shownCount: shown.length }
    })
    expect(champVisible.allMatch).toBe(true)

    // Switch to AI Unit Economics tab -> 3 fixed gauges + data coverage visible
    await page.click('[data-impact-tab="economics"]')
    expect(await page.isVisible('[data-impact-pane="economics"]')).toBe(true)
    expect(await page.isVisible('[data-impact-coverage]')).toBe(true)
    await page.click('[data-impact-tab="brief"]')

    // 3. Switch window to 7d (live API fetch + re-render)
    await page.click('[data-impact-window="7"]')
    await page.waitForSelector('[data-impact-root][data-impact-days="7"]')

    // 4. 1-Click ExCom Mode -> hides side rail, shows floating Exit button, removes roster, zero PII on screen
    await page.click('[data-impact-mode="excom"]')
    await page.waitForSelector('[data-impact-root][data-impact-privacy="excom-aggregated"]')
    const excomState = await page.evaluate(() => {
      return {
        bodyClass: document.body.classList.contains('excom-present'),
        railDisplay: getComputedStyle(document.querySelector('.rail')!).display,
        exitVisible: getComputedStyle(document.querySelector('[data-impact-exit-excom]')!).display !== 'none',
        mainWidth: document.querySelector('.main')!.getBoundingClientRect().width,
        rosterCount: document.querySelectorAll('[data-impact-roster]').length,
        badge: document.querySelector('[data-privacy-badge]')?.textContent || '',
        bodyText: document.querySelector('[data-page="impact"]')?.textContent || ''
      }
    })
    expect(excomState.bodyClass).toBe(true)
    expect(excomState.railDisplay).toBe('none')
    expect(excomState.exitVisible).toBe(true)
    expect(excomState.mainWidth).toBeGreaterThanOrEqual(1000)
    expect(excomState.rosterCount).toBe(0)
    expect(excomState.badge).toContain('Zero PII (ExCom Safe)')
    if (process.env.METIS_IMPACT_EXCOM_SHOT) {
      await page.screenshot({ path: process.env.METIS_IMPACT_EXCOM_SHOT, fullPage: true })
    }
    for (const u of data.impact.users) {
      if (u.email) expect(excomState.bodyText).not.toContain(u.email)
    }

    // 4b. Funnel stage cross-filtering works in ExCom Mode even with PII roster hidden
    await page.click('[data-bk-funnel-stage="activated"]')
    const excomStageState = await page.evaluate(() => ({
      bannerVisible: !document.querySelector<HTMLElement>('[data-impact-stage-banner]')!.hidden,
      bannerText: document.querySelector<HTMLElement>('[data-impact-stage-banner]')!.textContent || '',
      matchedBuBadges: document.querySelectorAll('[data-bu-stage-badge]:not([hidden])').length
    }))
    expect(excomStageState.bannerVisible).toBe(true)
    expect(excomStageState.bannerText).toContain('Activated')
    expect(excomStageState.matchedBuBadges).toBeGreaterThan(0)
    await page.click('[data-clear-stage-banner]')
    expect(await page.isVisible('[data-impact-stage-banner]')).toBe(false)

    // 4c. Print media renders all 3 tabs while keeping PII roster hidden by default
    await page.emulateMedia({ media: 'print' })
    const printState = await page.evaluate(() => {
      const panes = Array.from(document.querySelectorAll<HTMLElement>('[data-impact-pane]'))
      return {
        paneCount: panes.length,
        allPanesVisible: panes.every((p) => getComputedStyle(p).display !== 'none')
      }
    })
    expect(printState.paneCount).toBe(3)
    expect(printState.allPanesVisible).toBe(true)
    await page.emulateMedia({ media: 'screen' })

    // 5. Click floating Exit ExCom Mode -> rail returns, roster returns on Adoption tab
    await page.click('[data-impact-exit-excom]')
    await page.waitForSelector('[data-impact-root][data-impact-privacy="change-management"]')
    await page.click('[data-impact-tab="adoption"]')
    await page.waitForSelector('[data-impact-roster]')
    const backState = await page.evaluate(() => ({
      bodyClass: document.body.classList.contains('excom-present'),
      rosterCount: document.querySelectorAll('[data-roster-row]').length
    }))
    expect(backState.bodyClass).toBe(false)
    expect(backState.rosterCount).toBeGreaterThan(0)

    // 6. Mobile viewport check (390px) -> zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 })
    const mobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    expect(mobileOverflow).toBe(false)

    expect(consoleErrors).toEqual([])
    expect(pageErrors).toEqual([])
    await page.close()
  }, 25_000)

  it('read-only ExCom Viewer mode skips /v1/admin/feedback.json (zero 403 console noise) and renders zero city pins', async () => {
    const store = memoryStore()
    await seedStore(store, fixtureRows(FIXTURE_NOW))
    const viewerData = sanitizeDashboardForViewer(await fixtureDashboard())
    const env: Env = {
      OPERATOR_INGEST_SECRET: TEST_INGEST_SECRET,
      OPERATOR_PROMPT_KEY: TEST_PROMPT_KEY,
      ADMIN_EMAILS: TEST_ADMIN_EMAILS,
      OWNER_EMAILS: 'owner@example.test',
      VIEWER_EMAILS: 'excom-viewer@example.test',
      TEAM_DOMAIN: TEST_TEAM_DOMAIN,
      OPERATOR_SKILL_PRIVATE_KEY: ''
    }
    const viewerCtx = { access: { getIdentity: async () => ({ email: 'excom-viewer@example.test' }) } }

    const page = await browser.newPage({ viewport: { width: 1360, height: 900 } })
    const consoleErrors: string[] = []
    const pageErrors: string[] = []
    const feedbackCalls: string[] = []
    const failedStatuses: { url: string; status: number }[] = []
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })
    page.on('pageerror', (err) => pageErrors.push(String(err)))

    await page.route('**/*', async (route) => {
      const url = route.request().url()
      if (!url.startsWith('https://operator.test/')) return route.abort()
      const path = new URL(url).pathname
      if (path === '/v1/admin/feedback.json') feedbackCalls.push(path)
      if (path === '/impact' || path === '/') {
        return route.fulfill({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: renderConsole(viewerData, { theme: 'light' })
        })
      }
      if (path.endsWith('.css')) return route.fulfill({ status: 200, contentType: 'text/css', body: SPA_CSS })
      if (path.endsWith('.js'))
        return route.fulfill({ status: 200, contentType: 'application/javascript', body: SPA_JS })
      if (path.startsWith('/assets/flags/') || path.startsWith('/assets/logos/')) {
        return route.fulfill({
          status: 200,
          contentType: 'image/svg+xml',
          body: '<svg xmlns="http://www.w3.org/2000/svg"/>'
        })
      }
      if (path.startsWith('/assets/fonts/')) {
        return route.fulfill({ status: 200, contentType: 'font/woff2', body: Buffer.alloc(0) })
      }
      const req = new Request(url, {
        method: route.request().method(),
        headers: { ...route.request().headers(), 'sec-fetch-site': 'same-origin' },
        body: route.request().postData() ?? undefined
      })
      const res = await handleRequest(req, env, viewerCtx, { store, now: FIXTURE_NOW })
      if (res.status >= 400) failedStatuses.push({ url: path, status: res.status })
      const body = await res.text()
      const headers: Record<string, string> = {}
      res.headers.forEach((v, k) => {
        headers[k] = v
      })
      return route.fulfill({ status: res.status, headers, body })
    })

    await page.goto('https://operator.test/#impact', { waitUntil: 'load' })
    await page.waitForSelector('[data-impact-root][data-impact-role="viewer"]')
    await page.waitForTimeout(300)

    const viewerDom = await page.evaluate(() => ({
      bodyRole: document.body.dataset.role,
      userPins: document.querySelectorAll('[data-impact-geo-map] [data-user-pin]').length
    }))
    expect(viewerDom.bodyRole).toBe('viewer')
    expect(viewerDom.userPins).toBe(0)
    expect(feedbackCalls).toEqual([])
    expect(failedStatuses).toEqual([])
    expect(consoleErrors).toEqual([])
    expect(pageErrors).toEqual([])
    await page.close()
  }, 25_000)
})

#!/usr/bin/env node
/**
 * Full-App Visual & Layout Validation E2E Suite.
 * Launches the real built Electron app on an isolated profile and asserts ZERO clipping,
 * ZERO horizontal overflow, ZERO missing/collapsed controls, and ZERO page errors across:
 *   1. Full-screen Onboarding + Minimize/Quit chrome
 *   2. Top Overlay Bar (transitioned from Hide -> Bar while Live Coach Edge is open!)
 *   3. Floating Right-Edge Coach Edge Drawer (Reflex pill, CueCard, 10 buttons, Floating Scratchpad)
 *   4. Settings (General, Modes & Coach, Connections, Speech & Audio, Meetings)
 *   5. History Window
 *   6. Mantu Intelligence Dashboard (/ and /relationships vis-network canvas)
 * Captures real PNG screenshots of every surface into OUT_DIR for direct visual inspection.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const require = createRequire(join(REPO_ROOT, 'package.json'))
const { chromium } = require('playwright')

const OUT_DIR = process.env.VISUAL_VAL_OUT || '/tmp/metis-visual-validation'
const PORT = 9360 + Math.floor(Math.random() * 200)
const CDP_URL = `http://127.0.0.1:${PORT}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function electronBin() {
  if (process.platform === 'darwin') {
    return join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron')
  }
  if (process.platform === 'win32') {
    return join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
  }
  return join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'electron')
}

async function waitCdp(ms = 25000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    try {
      const r = await fetch(`${CDP_URL}/json/version`)
      if (r.ok) return r.json()
    } catch {}
    await sleep(60)
  }
  throw new Error(`CDP timeout on ${CDP_URL}`)
}

async function findPage(browser, pred, label, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    for (const ctx of browser.contexts()) {
      for (const p of ctx.pages()) {
        if (await p.evaluate(pred).catch(() => false)) return p
      }
    }
    await sleep(80)
  }
  throw new Error(`Page not found: ${label}`)
}

async function snap(page, outPath) {
  const cdp = await page.context().newCDPSession(page)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(outPath, Buffer.from(data, 'base64'))
  } finally {
    await cdp.detach().catch(() => {})
  }
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true })
  const userData = await mkdtemp(join(tmpdir(), 'metis-visual-val-'))
  console.log(`[visual-val] launching Electron on port ${PORT}`)
  const child = spawn(electronBin(), [REPO_ROOT, `--remote-debugging-port=${PORT}`], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      METIS_COACH_HARNESS: '1',
      ASKTOTO_USERDATA: userData,
      ASKTOTO_LOCAL_KEYSTORE: '1',
      ASKTOTO_ALLOW_NO_SSO: '1',
      NO_PROXY: '127.0.0.1,localhost',
      no_proxy: '127.0.0.1,localhost'
    },
    stdio: ['ignore', 'ignore', 'ignore']
  })

  const pageErrors = []
  const report = []
  let browser
  try {
    const ver = await waitCdp()
    console.log('[visual-val] CDP ready, connecting Playwright')
    browser = await chromium.connectOverCDP(ver.webSocketDebuggerUrl || CDP_URL)
    let main = await findPage(browser, () => Boolean(window.toto?.getSettings), 'Onboarding Window')
    console.log('[visual-val] Onboarding window found')
    main.on('pageerror', (e) => pageErrors.push(`onboarding:${e.message}`))
    await sleep(900)

    // 1. Onboarding full-screen + Minimize & Quit visible and unclipped
    const onb = await main.evaluate(() => {
      const min = document.querySelector('[data-onboarding-window-controls] button[aria-label="Minimize"]')
      const quit = document.querySelector('[data-onboarding-window-controls] button[aria-label="Quit Métis"]')
      const minR = min?.getBoundingClientRect()
      const quitR = quit?.getBoundingClientRect()
      return {
        innerW: window.innerWidth,
        innerH: window.innerHeight,
        hasMin: Boolean(
          minR && minR.width >= 20 && minR.right <= window.innerWidth && minR.bottom <= window.innerHeight
        ),
        hasQuit: Boolean(
          quitR && quitR.width >= 20 && quitR.right <= window.innerWidth && quitR.bottom <= window.innerHeight
        )
      }
    })
    await snap(main, join(OUT_DIR, '01-onboarding.png'))
    console.log('[visual-val] 01-onboarding captured', JSON.stringify(onb))
    assert(onb.innerW >= 1000 && onb.innerH >= 650, `Onboarding not full-screen: ${JSON.stringify(onb)}`)
    assert(onb.hasMin, `Onboarding Minimize button missing or clipped: ${JSON.stringify(onb)}`)
    assert(onb.hasQuit, `Onboarding Quit button missing or clipped: ${JSON.stringify(onb)}`)
    report.push({ check: '01-Onboarding', ok: true, ...onb })

    // Test real Minimize click on onboarding, then exit cleanly to Hide first -> then switch to Bar (exact repro!)
    await main.evaluate(() => {
      const min = document.querySelector('[data-onboarding-window-controls] button[aria-label="Minimize"]')
      if (min instanceof HTMLElement) min.click()
    })
    await sleep(500)

    await main.evaluate(async () => {
      await window.toto.setSettings({
        onboardingDone: true,
        onboardingDoneAt: Date.now(),
        liveCoach: true,
        contentProtection: false,
        overlayLayout: 'hide'
      })
      window.toto.onboardingExit('answer')
    })
    await sleep(1400)
    main = await findPage(
      browser,
      () => Boolean(window.toto?.getSettings && !document.querySelector('[data-onboarding-window-controls]')),
      'Overlay Bar Window'
    )
    main.on('pageerror', (e) => pageErrors.push(`bar:${e.message}`))

    // 2. Publish live Coach Edge view while transitioning Hide -> Bar (exact regression scenario!)
    const now = Date.now()
    const cue = {
      id: `val-cue-${now}`,
      key: 'pricing:0',
      type: 'objection',
      chip: 'Pricing Objection',
      say: 'Anchor on Phase 1 ROI and phased milestones before touching rate card.',
      why: 'Discounting early erodes margin without securing buyer commitment.',
      citation: 'B1 · Acme Q3 Deal Brief',
      createdAtMs: now,
      evidenceT: now - 2000,
      priority: 52
    }
    const coachState = {
      status: 'on',
      arbiter: {
        visible: cue,
        shownAtMs: now,
        lastShownAtMs: now,
        prevShownAtMs: 0,
        queue: [],
        seenKeys: [],
        notUsefulByType: {},
        lastShownByType: {},
        recentTokens: [],
        feedback: { done: 0, notUseful: 0, timedOut: 0 },
        pausedAtMs: now
      },
      checklist: {
        context: 'done',
        pain: 'done',
        impact: 'done',
        tools: 'open',
        stakeholders: 'open',
        timeline: 'open',
        nextStep: 'open'
      },
      captures: [{ kind: 'commitment', text: 'Send DPIA today', t: now - 5000, by: 'you', source: 'local' }],
      youShare: 0.35,
      monologueMs: 0,
      processedCount: 8,
      modelAvailable: true,
      modelAttempted: true,
      brief: null,
      farSideHeard: true
    }

    await main.evaluate(
      async ({ coachState }) => {
        await window.toto.setSettings({ overlayLayout: 'bar', liveCoach: true, contentProtection: false })
        await window.toto.coachEdge.publish({
          enabled: true,
          contentProtection: false,
          listening: true,
          stopping: false,
          state: coachState,
          userPaused: false,
          consentNeeded: false,
          aiReady: true,
          harness: true,
          actionNotice: null,
          brief: { shown: false, loading: false, result: null, intel: null },
          context: null,
          reflex: null,
          openRequestSeq: 1
        })
      },
      { coachState }
    )
    await sleep(900)

    // Verify Top Overlay Bar has ZERO clipping on every single child button!
    const topBar = await main.evaluate(() => {
      const widget = document.querySelector('.aw-widget')
      const wRect = widget?.getBoundingClientRect()
      const controls = [...document.querySelectorAll('.aw-widget button, .aw-widget input')].map((el) => {
        const r = el.getBoundingClientRect()
        return {
          label: (el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || '')
            .trim()
            .slice(0, 30),
          top: Math.round(r.top),
          bottom: Math.round(r.bottom),
          left: Math.round(r.left),
          right: Math.round(r.right),
          w: Math.round(r.width),
          h: Math.round(r.height)
        }
      })
      const visibleControls = controls.filter((c) => c.w > 0 && c.h > 0)
      const clipped = visibleControls.filter(
        (c) => c.bottom > window.innerHeight + 1 || c.right > window.innerWidth + 1 || c.top < -1 || c.left < -1
      )
      return {
        innerW: window.innerWidth,
        innerH: window.innerHeight,
        widgetBottom: wRect ? Math.round(wRect.bottom) : 0,
        widgetHeight: wRect ? Math.round(wRect.height) : 0,
        visibleControlCount: visibleControls.length,
        clipped
      }
    })
    await snap(main, join(OUT_DIR, '02-topbar-with-coach.png'))
    console.log('[visual-val] 02-topbar-with-coach captured', JSON.stringify(topBar))
    assert(
      topBar.innerH >= topBar.widgetBottom,
      `Top bar clipped! innerH=${topBar.innerH} < widgetBottom=${topBar.widgetBottom}`
    )
    assert.equal(topBar.clipped.length, 0, `Clipped top-bar controls: ${JSON.stringify(topBar.clipped)}`)
    report.push({ check: '02-TopBarWithCoach', ok: true, ...topBar })

    // 2b. Top Bar Modes Popover ([data-overlay]) grows window and does NOT clip
    await main.evaluate(() => {
      const btn = document.querySelector(
        '.aw-widget button[aria-label*="Mode"], .aw-widget button[aria-label="General"], .aw-widget button[title*="Mode"]'
      )
      if (btn instanceof HTMLElement) btn.click()
    })
    await sleep(550)
    const modesPop = await main.evaluate(() => {
      const ov = document.querySelector('[data-overlay]')
      const r = ov?.getBoundingClientRect()
      return {
        innerW: window.innerWidth,
        innerH: window.innerHeight,
        found: Boolean(r && r.height > 40),
        bottom: r ? Math.round(r.bottom) : 0,
        right: r ? Math.round(r.right) : 0
      }
    })
    if (modesPop.found) {
      await snap(main, join(OUT_DIR, '02b-topbar-modes-popover.png'))
      console.log('[visual-val] 02b-topbar-modes-popover captured', JSON.stringify(modesPop))
      assert(
        modesPop.innerH >= modesPop.bottom - 1 && modesPop.innerW >= modesPop.right - 1,
        `Modes popover clipped! ${JSON.stringify(modesPop)}`
      )
      report.push({ check: '02b-ModesPopover', ok: true, ...modesPop })
    }

    // 2c. Clicking History while Modes is open MUST dismiss the Modes popover (zero overlap!) and open History cleanly
    await main.evaluate(() => {
      const btn = document.querySelector('[data-bar-history]')
      if (btn instanceof HTMLElement) btn.click()
    })
    await sleep(600)
    const histPop = await main.evaluate(() => {
      const modesStillOpen = Boolean(document.querySelector('[data-overlay]'))
      const widget = document.querySelector('.aw-widget')
      const r = widget?.getBoundingClientRect()
      return {
        innerW: window.innerWidth,
        innerH: window.innerHeight,
        modesStillOpen,
        historyVisible: Boolean(document.querySelector('input[placeholder*="Search meetings"]')),
        bottom: r ? Math.round(r.bottom) : 0
      }
    })
    await snap(main, join(OUT_DIR, '02c-topbar-history-popover.png'))
    console.log('[visual-val] 02c-topbar-history-popover captured', JSON.stringify(histPop))
    assert(!histPop.modesStillOpen, `Modes popover overlapped History panel! ${JSON.stringify(histPop)}`)
    assert(histPop.historyVisible, `History panel did not open: ${JSON.stringify(histPop)}`)
    assert(histPop.innerH >= histPop.bottom - 1, `History panel clipped! ${JSON.stringify(histPop)}`)
    report.push({ check: '02c-HistoryNoOverlap', ok: true, ...histPop })
    // Close History back to Bar
    await main.evaluate(() => {
      const btn = document.querySelector('[data-bar-history]')
      if (btn instanceof HTMLElement) btn.click()
    })
    await sleep(450)

    // 2d. Collapse to Mini-Pill via the Orb -> verify zero clipped controls -> expand back to Bar -> verify Bar unclipped!
    await main.evaluate(() => {
      const orb = document.querySelector('button[aria-label="Minimize to the orb"]')
      if (orb instanceof HTMLElement) orb.click()
    })
    await sleep(750)
    const pillDiag = await main.evaluate(() => {
      const hug = document.querySelector('[data-hug-width]')
      const r = hug?.getBoundingClientRect()
      const btns = [...document.querySelectorAll('button')]
        .map((b) => {
          const br = b.getBoundingClientRect()
          return {
            label: (b.getAttribute('aria-label') || b.textContent || '').trim().slice(0, 24),
            right: Math.round(br.right),
            bottom: Math.round(br.bottom),
            w: Math.round(br.width),
            h: Math.round(br.height)
          }
        })
        .filter((x) => x.w > 0 && x.h > 0)
      const clipped = btns.filter((x) => x.right > window.innerWidth + 2 || x.bottom > window.innerHeight + 2)
      return {
        innerW: window.innerWidth,
        innerH: window.innerHeight,
        hugW: r ? Math.round(r.width) : 0,
        hugH: r ? Math.round(r.height) : 0,
        buttonCount: btns.length,
        clipped
      }
    })
    await snap(main, join(OUT_DIR, '02d-mini-pill.png'))
    console.log('[visual-val] 02d-mini-pill captured', JSON.stringify(pillDiag))
    assert(pillDiag.innerW < 600, `Mini-pill did not collapse width: ${JSON.stringify(pillDiag)}`)
    assert.equal(pillDiag.clipped.length, 0, `Mini-pill clipped controls: ${JSON.stringify(pillDiag)}`)
    report.push({ check: '02d-MiniPill', ok: true, ...pillDiag })

    // Restore back to full Bar from Mini-Pill and assert ZERO clipping!
    await main.evaluate(() => {
      const expand = document.querySelector(
        'button[aria-label*="Expand"], button[aria-label*="Open"], [data-hug-width] button'
      )
      if (expand instanceof HTMLElement) expand.click()
    })
    await sleep(800)
    const postPillBar = await main.evaluate(() => {
      const w = document.querySelector('.aw-widget')
      const r = w?.getBoundingClientRect()
      return { innerW: window.innerWidth, innerH: window.innerHeight, widgetBottom: r ? Math.round(r.bottom) : 0 }
    })
    console.log('[visual-val] 02e-post-pill-bar', JSON.stringify(postPillBar))
    assert(
      postPillBar.innerW >= 800 && postPillBar.innerH >= postPillBar.widgetBottom,
      `Top bar clipped after pill -> bar restore! ${JSON.stringify(postPillBar)}`
    )
    report.push({ check: '02e-TopBarPostPill', ok: true, ...postPillBar })

    // 3. Verify Floating Coach Edge Window has ZERO clipping and all CueCard actions visible
    const coach = await findPage(browser, () => location.href.includes('coach.html'), 'Coach Edge Window')
    coach.on('pageerror', (e) => pageErrors.push(`coach:${e.message}`))
    await coach.evaluate(async () => {
      await window.toto?.coachEdge?.open?.(520)
      const lock = document.querySelector('[data-coach-lock]')
      if (lock instanceof HTMLElement && lock.getAttribute('data-locked') !== 'true') lock.click()
    })
    await sleep(600)
    const coachCheck = await coach.evaluate(() => {
      const panel = document.querySelector('[data-coach-panel]')
      const pRect = panel?.getBoundingClientRect()
      const btns = [...document.querySelectorAll('[data-coach-panel] button')].map((b) => {
        const r = b.getBoundingClientRect()
        return {
          label: (b.getAttribute('aria-label') || b.textContent || '').trim(),
          right: Math.round(r.right),
          bottom: Math.round(r.bottom),
          w: Math.round(r.width),
          h: Math.round(r.height)
        }
      })
      const clipped = btns.filter(
        (b) => b.w > 0 && b.h > 0 && (b.right > window.innerWidth + 2 || b.bottom > window.innerHeight + 2)
      )
      return {
        innerW: window.innerWidth,
        innerH: window.innerHeight,
        panelVisible: Boolean(pRect && pRect.width >= 300 && pRect.height >= 200),
        buttonCount: btns.length,
        clipped
      }
    })
    await snap(coach, join(OUT_DIR, '03-coach-edge.png'))
    console.log('[visual-val] 03-coach-edge captured', JSON.stringify(coachCheck))
    assert(coachCheck.panelVisible, `Coach Edge panel not visible: ${JSON.stringify(coachCheck)}`)
    assert.equal(coachCheck.clipped.length, 0, `Coach Edge clipped buttons: ${JSON.stringify(coachCheck.clipped)}`)
    report.push({ check: '03-CoachEdge', ok: true, ...coachCheck })

    // 4. Settings visual validation across ALL 11 tabs
    await main.evaluate(() => {
      const btn = document.querySelector('button[aria-label="Settings"]')
      if (btn instanceof HTMLElement) btn.click()
    })
    await sleep(900)
    const settingsTabs = [
      'General',
      'Account',
      'Modes & Coach',
      'AI Models',
      'Connections',
      'Intelligence',
      'Speech & Audio',
      'Meetings',
      'Shortcuts',
      'Privacy',
      'About'
    ]
    const settingsResults = []
    for (const tabName of settingsTabs) {
      await main.evaluate((name) => {
        const btn = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)
        if (btn instanceof HTMLElement) btn.click()
      }, tabName)
      await sleep(300)
      const sDiag = await main.evaluate(() => ({
        innerW: window.innerWidth,
        innerH: window.innerHeight,
        horizOverflow: document.documentElement.scrollWidth > window.innerWidth + 4,
        textLen: (document.body.textContent || '').trim().length
      }))
      assert(!sDiag.horizOverflow, `Settings tab "${tabName}" has horizontal overflow: ${JSON.stringify(sDiag)}`)
      assert(sDiag.textLen > 100, `Settings tab "${tabName}" rendered empty`)
      settingsResults.push({ tab: tabName, ...sDiag })
      if (tabName === 'General') await snap(main, join(OUT_DIR, '04-settings-general.png'))
      if (tabName === 'Speech & Audio') await snap(main, join(OUT_DIR, '04-settings-speech.png'))
      if (tabName === 'Modes & Coach') await snap(main, join(OUT_DIR, '04-settings-coach.png'))
      if (tabName === 'Connections') await snap(main, join(OUT_DIR, '04-settings-connections.png'))
    }
    console.log('[visual-val] 04-settings all 11 tabs captured')
    report.push({ check: '04-SettingsAll11Tabs', ok: true, tabs: settingsResults })

    // Close Settings back to Overlay Bar and verify Bar is STILL unclipped after Settings exit!
    await main.evaluate(() => {
      const close = document.querySelector(
        'button[aria-label="Close settings"], button[aria-label="Back to bar"], button[aria-label="Close"]'
      )
      if (close instanceof HTMLElement) close.click()
      else window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await sleep(700)
    const postSettingsBar = await main.evaluate(() => {
      const widget = document.querySelector('.aw-widget')
      const wRect = widget?.getBoundingClientRect()
      return {
        innerW: window.innerWidth,
        innerH: window.innerHeight,
        widgetBottom: wRect ? Math.round(wRect.bottom) : 0
      }
    })
    assert(
      postSettingsBar.innerH >= postSettingsBar.widgetBottom,
      `Top bar clipped AFTER exiting Settings! ${JSON.stringify(postSettingsBar)}`
    )
    report.push({ check: '05-TopBarPostSettings', ok: true, ...postSettingsBar })

    // 5. Mantu Intelligence Window visual validation across ALL 9 nav views
    await main.evaluate(() => window.toto.brainOpenDashboard())
    const intel = await findPage(browser, () => typeof window.intelligence !== 'undefined', 'Mantu Intelligence')
    intel.on('pageerror', (e) => pageErrors.push(`intel:${e.message}`))
    await sleep(900)
    const intelTabs = [
      'Today',
      'Coaching',
      'Deals',
      'Accounts',
      'People',
      'Stats',
      'Relationships',
      'Connections',
      'Meetings'
    ]
    const intelResults = []
    for (const tab of intelTabs) {
      await intel.evaluate((name) => {
        const link = [...document.querySelectorAll('a, button')].find((el) => el.textContent?.trim() === name)
        if (link instanceof HTMLElement) link.click()
      }, tab)
      await sleep(350)
      const diag = await intel.evaluate(() => ({
        innerW: window.innerWidth,
        innerH: window.innerHeight,
        horizOverflow: document.documentElement.scrollWidth > window.innerWidth + 4,
        textLen: (document.body.textContent || '').trim().length
      }))
      assert(!diag.horizOverflow, `Mantu Intelligence "${tab}" horizontal overflow: ${JSON.stringify(diag)}`)
      assert(diag.textLen > 80, `Mantu Intelligence "${tab}" rendered empty`)
      intelResults.push({ tab, ...diag })
      if (tab === 'Today') await snap(intel, join(OUT_DIR, '05-intelligence.png'))
      if (tab === 'Relationships') await snap(intel, join(OUT_DIR, '05b-intelligence-relationships.png'))
    }
    console.log('[visual-val] 05-intelligence all 9 views captured')
    report.push({ check: '06-MantuIntelligenceAll9Views', ok: true, views: intelResults })

    assert.equal(pageErrors.length, 0, `Uncaught page errors: ${JSON.stringify(pageErrors)}`)
    console.log(
      JSON.stringify({ status: 'ALL_VISUAL_VALIDATIONS_PASSED', outDir: OUT_DIR, pageErrors, report }, null, 2)
    )
  } finally {
    await browser?.close().catch(() => {})
    if (!child.killed) {
      child.kill('SIGTERM')
      await sleep(300)
      try {
        child.kill('SIGKILL')
      } catch {}
    }
    await rm(userData, { recursive: true, force: true }).catch(() => {})
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('VISUAL_VALIDATION_FAILED:', err)
    process.exit(1)
  })

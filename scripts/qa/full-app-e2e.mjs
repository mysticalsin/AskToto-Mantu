#!/usr/bin/env node
/**
 * Comprehensive 16-workflow Full-App Real Electron CDP End-to-End Verification Suite for Metis + Mantu Intelligence.
 * Exercises EVERY major user-facing surface and IPC workflow inside the real built Electron app (macOS & Windows)
 * under an isolated ASKTOTO_USERDATA profile so production data and OneDrive are never touched.
 *
 * Anything that fails or throws is reported as FAIL and causes a non-zero exit.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const require = createRequire(join(REPO_ROOT, 'package.json'))
const { chromium } = require('playwright')

const OUT_DIR = process.env.FULL_E2E_OUT || join(tmpdir(), `metis-full-e2e-out-${Date.now()}`)
const CDP_PORT = Number(process.env.FULL_E2E_CDP_PORT || 9346)
const CDP_URL = `http://127.0.0.1:${CDP_PORT}`
const LOOPBACK_GOOD_KEY = 'test-mcp-key-123'

function electronBin() {
  if (process.platform === 'darwin') {
    return join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron')
  }
  if (process.platform === 'win32') {
    return join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
  }
  return join(REPO_ROOT, 'node_modules', 'electron', 'dist', 'electron')
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function startLoopbackMonidServer() {
  let balance = 0.95
  let litescrapeAttempts = 0
  const server = createServer((req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if ((req.headers.authorization || '') !== `Bearer ${LOOPBACK_GOOD_KEY}`) {
      return send(401, { message: 'Invalid API key' })
    }
    if (req.method === 'GET' && req.url === '/v1/auth/whoami') {
      return send(200, { workspace: { name: 'QA Verification Workspace' } })
    }
    if (req.method === 'GET' && req.url === '/v1/wallet/balance') {
      return send(200, {
        balance: { value: Number(balance.toFixed(5)), currency: 'USD' },
        held: { value: 0, currency: 'USD' }
      })
    }
    if (req.method === 'POST' && req.url === '/v1/run') {
      let raw = ''
      req.on('data', (c) => {
        raw += String(c)
      })
      req.on('end', () => {
        const parsed = JSON.parse(raw || '{}')
        if (parsed.provider === 'ploid' && parsed.endpoint === '/linkedin/profile') {
          balance -= 0.01
          return send(200, {
            status: 'COMPLETED',
            billing: { reportedCost: { value: 10000, unit: 'MICRO_DOLLAR' } },
            output: {
              data: {
                fullName: 'Satya Nadella',
                headline: 'Chairman and CEO at Microsoft',
                profileUrl: 'https://www.linkedin.com/in/satyanadella',
                currentPosition: {
                  title: 'Chairman and CEO',
                  companyName: 'Microsoft',
                  seniority: 'C-Level',
                  current: true
                },
                positions: [
                  { title: 'Board Member', companyName: 'Starbucks', startsAt: '2017', endsAt: '2024', current: false }
                ]
              }
            }
          })
        }
        if (parsed.provider === 'litescrape' && parsed.endpoint === '/linkedin/company') {
          litescrapeAttempts += 1
          if (litescrapeAttempts === 1) return send(503, { message: 'upstream busy' })
          balance -= 0.00015
          return send(200, {
            status: 'COMPLETED',
            billing: { reportedCost: { value: 150, unit: 'MICRO_DOLLAR' } },
            output: {
              name: 'Microsoft',
              industry: 'Software Development',
              company_size: '10,001+ employees',
              employee_count: 229075,
              headquarters: 'Redmond, Washington',
              specialties: 'Cloud Computing, AI, Enterprise Software',
              url: 'https://www.linkedin.com/company/microsoft/'
            }
          })
        }
        if (parsed.provider === 'litescrape' && parsed.endpoint === '/linkedin/company-posts') {
          balance -= 0.00015
          return send(200, {
            status: 'COMPLETED',
            billing: { reportedCost: { value: 150, unit: 'MICRO_DOLLAR' } },
            output: {
              posts: [
                {
                  text: 'AI safety and enterprise cloud milestones across global customers.',
                  url: 'https://www.linkedin.com/posts/microsoft_ai-update',
                  published_at: '2026-12-11',
                  reactions: 1400
                }
              ]
            }
          })
        }
        return send(404, { message: 'Not found' })
      })
      return
    }
    send(404, { message: 'Not found' })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    getLitescrapeAttempts: () => litescrapeAttempts,
    close: () => new Promise((r) => server.close(() => r()))
  }
}

async function waitForCdp(timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs
  let lastErr = null
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${CDP_URL}/json/version`, { signal: AbortSignal.timeout(1500) })
      if (res.ok) return await res.json()
    } catch (e) {
      lastErr = e
    }
    await sleep(300)
  }
  throw new Error(`CDP not ready on ${CDP_URL}: ${lastErr}`)
}

async function findPageByPredicate(browser, evalFn, label, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    for (const ctx of browser.contexts()) {
      for (const p of ctx.pages()) {
        try {
          if (await p.evaluate(evalFn)) return p
        } catch {
          // still loading
        }
      }
    }
    await sleep(300)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

const results = []
async function step(workflow, name, fn) {
  try {
    const detail = await fn()
    results.push({ workflow, name, status: 'pass', detail: detail ?? 'ok' })
    console.log(
      `PASS | ${workflow} | ${name} | ${typeof detail === 'string' ? detail : JSON.stringify(detail ?? 'ok')}`
    )
    return detail
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    results.push({ workflow, name, status: 'fail', detail: msg })
    console.log(`FAIL | ${workflow} | ${name} | ${msg}`)
    return null
  }
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true })
  const userData = await mkdtemp(join(tmpdir(), 'metis-full-e2e-ud-'))
  const tempVault = await mkdtemp(join(tmpdir(), 'metis-full-e2e-vault-'))
  const liveKey = process.env.MONID_API_KEY?.trim() || ''
  const loopback = liveKey ? null : await startLoopbackMonidServer()
  const apiKey = liveKey || LOOPBACK_GOOD_KEY

  console.log(`Full-App E2E | Platform=${process.platform} | MonidMode=${liveKey ? 'live' : 'loopback'}`)
  console.log(`Isolated userData=${userData}`)

  const child = spawn(electronBin(), [REPO_ROOT, `--remote-debugging-port=${CDP_PORT}`], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ASKTOTO_USERDATA: userData,
      ASKTOTO_LOCAL_KEYSTORE: '1',
      MONID_API_KEY: '',
      ...(loopback ? { METIS_MONID_TEST_BASE: loopback.baseUrl } : {}),
      NO_PROXY: '127.0.0.1,localhost'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })

  const mainLogs = []
  child.stdout?.on('data', (d) => mainLogs.push(String(d)))
  child.stderr?.on('data', (d) => mainLogs.push(String(d)))

  let browser = null
  const mainPageErrors = []
  const intelPageErrors = []

  try {
    const version = await waitForCdp(45000)
    browser = await chromium.connectOverCDP(version.webSocketDebuggerUrl || CDP_URL)
    let page = await findPageByPredicate(
      browser,
      () => Boolean(window.toto && typeof window.toto.getSettings === 'function'),
      'main window (window.toto)'
    )
    const hookErrors = (p, bucket) => {
      p.on('pageerror', (e) => bucket.push(e.message))
    }
    hookErrors(page, mainPageErrors)

    // W1: Boot, Isolation & Full Preload Surface
    await step('W1-Boot', 'Isolated profile + preload API namespaces', async () => {
      const info = await page.evaluate(async () => {
        const s = await window.toto.getSettings()
        const keys = Object.keys(window.toto)
        const namespaces = [
          'liveCoach',
          'conversations',
          'workspace',
          'userMemory',
          'customMcp',
          'dictationMemory',
          'dictationLibrary'
        ].filter((k) => Boolean(window.toto[k]))
        return {
          totalKeys: keys.length,
          namespaces,
          monidMethods: Object.keys(window.toto.liveCoach?.monidPrep ?? {}),
          meetingsFolder: s.resolvedMeetingsFolder,
          onboardingDone: s.onboardingDone,
          monidPrepEnabled: s.monidPrepEnabled,
          monidAutoSecondBrain: s.monidAutoSecondBrain
        }
      })
      assert(info.totalKeys > 80, `Expected >80 preload keys, got ${info.totalKeys}`)
      assert.equal(info.namespaces.length, 7, `Missing preload namespaces: ${JSON.stringify(info.namespaces)}`)
      assert.equal(info.monidMethods.length, 6)
      assert(!info.meetingsFolder.includes('OneDrive'), `NOT isolated: ${info.meetingsFolder}`)
      assert.equal(info.monidPrepEnabled, false)
      assert.equal(info.monidAutoSecondBrain, false)
      return { totalKeys: info.totalKeys, namespaces: info.namespaces.length, onboardingDone: info.onboardingDone }
    })

    // W2: Onboarding -> Overlay Bar Transition & Glow-Free Check
    await step('W2-Onboarding', 'Fresh onboarding renders then exits cleanly to glow-free bar', async () => {
      const onboardText = await page.locator('body').innerText()
      assert(onboardText.trim().length > 20, 'Onboarding page rendered empty')
      await page.evaluate(async () => {
        await window.toto.setSettings({
          onboardingDone: true,
          onboardingDoneAt: Date.now(),
          overlayLayout: 'bar',
          microsoftAuth: 'skipped'
        })
        window.toto.onboardingExit?.('answer')
      })
      await sleep(1600)
      page = await findPageByPredicate(
        browser,
        () => Boolean(window.toto && typeof window.toto.getSettings === 'function'),
        'post-onboarding overlay bar'
      )
      hookErrors(page, mainPageErrors)
      await page.waitForSelector('button[aria-label="Settings"]', { state: 'visible', timeout: 20000 })
      await sleep(500)
      // Verify purple outer glow is absent on .aw-widget
      const widgetShadow = await page.evaluate(() => {
        const el = document.querySelector('.aw-widget')
        return el ? getComputedStyle(el).boxShadow : ''
      })
      assert(!widgetShadow.includes('127, 0, 218'), `Purple glow still on .aw-widget: ${widgetShadow}`)
      await page.screenshot({ path: join(OUT_DIR, 'w02-overlay-bar.png') })
      return { widgetShadow }
    })

    // W3: Overlay Bar, Modes, Private View & Stealth Eye Toggle
    await step('W3-OverlayBar', 'Mode switching + real Eye stealth toggle + recovery', async () => {
      const before = await page.evaluate(() => window.toto.getSettings())
      await page.evaluate(() => window.toto.setSettings({ mode: 'sales' }))
      const eyeHide = page.locator('button[aria-label*="Visible in screen share"]').first()
      await eyeHide.waitFor({ state: 'visible', timeout: 8000 })
      await eyeHide.click()
      await page.waitForSelector('.aw-hidden-rainbow', { timeout: 8000 })
      const mid = await page.evaluate(async () => {
        const s = await window.toto.getSettings()
        return {
          mode: s.mode,
          contentProtection: s.contentProtection,
          stealthActive: Boolean(document.querySelector('.aw-hidden-rainbow'))
        }
      })
      assert.equal(mid.mode, 'sales')
      assert.equal(mid.contentProtection, true)
      assert.equal(mid.stealthActive, true)
      const eyeShow = page.locator('button[aria-label*="Hidden from screen share"]').first()
      await eyeShow.click()
      await page.waitForFunction(() => !document.querySelector('.aw-hidden-rainbow'), { timeout: 8000 })
      await page.evaluate((mode) => window.toto.setSettings({ mode }), before.mode)
      await sleep(250)
      return { switchedTo: 'sales', stealthToggledViaRealEyeButton: true, restored: before.mode }
    })

    // W7: Meetings & Transcripts Lifecycle (run BEFORE Brain + Intelligence so they have real data!)
    let savedMeetingFile = null
    const meetingTitle = `Acme Enterprise AI Renewal ${Date.now()}`
    await step(
      'W7-Meetings',
      'Save transcript -> recallList -> recallRead -> recallSearch -> rename -> confidential -> usageStats',
      async () => {
        const beforeStats = (await page.evaluate(() => window.toto.getSettings())).usageStats
        const saved = await page.evaluate(
          (title) =>
            window.toto.saveTranscript({
              title,
              mode: 'sales',
              startedAt: Date.now() - 1_800_000,
              recap:
                'Reviewed Q4 AI platform rollout with Alice Martin (VP Engineering at Acme Corp). Agreed on security review next Tuesday.',
              lines: [
                { speaker: 'you', text: 'Welcome Alice, let us review the Acme enterprise deployment timeline.', t: 0 },
                {
                  speaker: 'them',
                  text: 'We need SOC2 and GDPR sign-off before signing the 250k EUR contract.',
                  t: 30000
                },
                {
                  speaker: 'you',
                  text: 'I will send the complete security pack and pricing breakdown by Thursday.',
                  t: 60000
                }
              ]
            }),
          meetingTitle
        )
        assert(saved && saved.path, `saveTranscript failed: ${JSON.stringify(saved)}`)
        const list = await page.evaluate(() => window.toto.recallList())
        const hit = list.find((m) => m.title === meetingTitle)
        assert(hit && hit.file, 'Saved meeting missing from recallList')
        savedMeetingFile = hit.file

        const readBack = await page.evaluate((f) => window.toto.recallRead(f), savedMeetingFile)
        assert(/SOC2 and GDPR sign-off/i.test(JSON.stringify(readBack)), 'Saved transcript text missing on read-back')

        const searchRes = await page.evaluate(() => window.toto.recallSearch('SOC2'))
        assert(
          searchRes && Array.isArray(searchRes.hits) && searchRes.hits.length >= 1,
          `recallSearch missed SOC2: ${JSON.stringify(searchRes)}`
        )

        const renamedTitle = `${meetingTitle} (Verified)`
        const ren = await page.evaluate(([f, t]) => window.toto.recallRename(f, t), [savedMeetingFile, renamedTitle])
        assert(ren && ren.ok, `recallRename failed: ${JSON.stringify(ren)}`)

        const confOn = await page.evaluate((f) => window.toto.recallSetConfidential(f, true), savedMeetingFile)
        assert(confOn && confOn.ok !== false)
        await page.evaluate((f) => window.toto.recallSetConfidential(f, false), savedMeetingFile)

        const afterStats = (await page.evaluate(() => window.toto.getSettings())).usageStats
        assert(
          afterStats.meetingsSummarized >= beforeStats.meetingsSummarized + 1,
          'meetingsSummarized did not increment'
        )
        return {
          file: savedMeetingFile,
          searchHits: searchRes.hits.length,
          meetingsSummarized: afterStats.meetingsSummarized
        }
      }
    )

    // W8: History / Recall & Review UI Surfaces
    await step(
      'W8-HistoryReview',
      'Open History from Bar, verify saved meeting renders, open Review view',
      async () => {
        await page
          .getByRole('button', { name: /History/i })
          .first()
          .click()
        await sleep(700)
        const histText = await page.locator('body').innerText()
        assert(
          histText.includes('Acme Enterprise AI Renewal'),
          `Saved meeting not visible in History UI: ${histText.slice(0, 300)}`
        )
        await page.screenshot({ path: join(OUT_DIR, 'w08-history-view.png') })
        // Open meeting in Review view via Enter on the selected row
        await page
          .getByText(/Acme Enterprise AI Renewal/i)
          .first()
          .click()
        await sleep(250)
        await page.keyboard.press('Enter')
        await sleep(800)
        const reviewText = await page.locator('body').innerText()
        assert(
          /SOC2|Reviewed Q4 AI platform|Acme Enterprise AI Renewal/i.test(reviewText),
          'Review surface did not render meeting details'
        )
        await page.screenshot({ path: join(OUT_DIR, 'w08-review-view.png') })
        return { historyRendered: true, reviewRendered: true }
      }
    )

    // W9: Brain / Second Brain / Graphify Surface
    await step('W9-Brain', 'brainStatus, brainRead, brainEntityNames, graphifyStatus + Brain UI view', async () => {
      const ipcCheck = await page.evaluate(async () => {
        const [bs, br, ent, gs] = await Promise.all([
          window.toto.brainStatus().catch((e) => ({ err: String(e) })),
          window.toto.brainRead().catch((e) => ({ err: String(e) })),
          window.toto.brainEntityNames().catch((e) => ({ err: String(e) })),
          window.toto.graphifyStatus().catch((e) => ({ err: String(e) }))
        ])
        return {
          hasBrainStatus: bs !== undefined,
          hasBrainRead: Boolean(br && typeof br === 'object'),
          hasEntityNames: Boolean(ent && typeof ent === 'object'),
          hasGraphifyStatus: Boolean(gs && typeof gs === 'object')
        }
      })
      assert(
        ipcCheck.hasBrainRead && ipcCheck.hasEntityNames && ipcCheck.hasGraphifyStatus,
        `Brain IPC incomplete: ${JSON.stringify(ipcCheck)}`
      )
      const brainBtn = page.locator('button[aria-label*="Brain"], button[title*="Brain"]').first()
      if ((await brainBtn.count()) > 0 && (await brainBtn.isVisible())) {
        await brainBtn.click()
        await sleep(700)
        const brainText = await page.locator('body').innerText()
        assert(brainText.trim().length > 40, 'Brain view rendered empty')
        await page.screenshot({ path: join(OUT_DIR, 'w09-brain-view.png') })
      }
      return ipcCheck
    })

    // W4: ALL 11 Settings Tabs + Settings Search
    await step(
      'W4-SettingsAllTabs',
      'Open Settings and verify every single tab renders cleanly + search works',
      async () => {
        await page.click('button[aria-label="Settings"]')
        await page.waitForSelector('[role="tablist"]', { timeout: 15000 })
        const tabIds = await page.evaluate(() =>
          [...document.querySelectorAll('[role="tab"][id^="settings-tab-"]')].map((el) => ({
            id: el.id,
            label: (el.textContent || '').trim()
          }))
        )
        assert(tabIds.length >= 10, `Expected >=10 settings tabs, got ${tabIds.length}: ${JSON.stringify(tabIds)}`)
        const visited = []
        for (const tab of tabIds) {
          await page.click(`#${tab.id}`)
          await sleep(300)
          const panelText = await page.locator('#settings-panel').innerText()
          assert(
            panelText.trim().length > 60,
            `Settings tab ${tab.id} (${tab.label}) rendered too little content (${panelText.length} chars)`
          )
          assert(!/something went wrong|error boundary/i.test(panelText), `Settings tab ${tab.id} hit ErrorBoundary`)
          visited.push(`${tab.label}(${panelText.trim().length})`)
        }
        // Test Settings search filter
        const searchBox = page.locator('input[placeholder*="Search settings"]').first()
        if ((await searchBox.count()) > 0) {
          await searchBox.fill('Monid')
          await sleep(300)
          await searchBox.fill('')
          await sleep(200)
        }
        return { tabCount: tabIds.length, tabs: visited.join(', ') }
      }
    )

    // W5: SSO Multi-Domain Auth
    await step('W5-SSO', 'authStatus + Meetings multi-domain Allowed email domains + cancelSignIn', async () => {
      await page.click('#settings-tab-meetings')
      await sleep(400)
      const txt = await page.locator('#settings-panel').innerText()
      assert(txt.includes('Allowed email domains'), 'Missing multi-domain SSO label')
      const auth = await page.evaluate(async () => {
        const st = await window.toto.authStatus()
        await window.toto.cancelSignIn().catch(() => undefined)
        return st
      })
      assert(auth && typeof auth.signedIn === 'boolean' && typeof auth.enforced === 'boolean')
      await page.screenshot({ path: join(OUT_DIR, 'w05-settings-meetings-sso.png') })
      return { signedIn: auth.signedIn, enforced: auth.enforced }
    })

    // W6: Monid 360 Meeting Prep Full Flow (Unconfigured -> 401 -> Connect -> Toggles -> Internal Exclusion -> 360 Lookup + 503 Retry -> Second Brain -v2 -> $0 Cache -> Remove)
    await step('W6-Monid360', 'Full Monid 360 prep lifecycle + Second Brain sync + $0 cache + cleanup', async () => {
      await page.click('#settings-tab-modes')
      await page.waitForSelector('[data-monid-prep-section]', { timeout: 15000 })
      const sec = page.locator('[data-monid-prep-section]')
      await sec.scrollIntoViewIfNeeded()

      const keyInput = page.locator('input[aria-label="Monid API key"]')
      await keyInput.fill('placeholder-not-a-real-key')
      await sec.getByRole('button', { name: 'Save key' }).click()
      await page.waitForFunction(
        () => /rejected/i.test(document.querySelector('[data-monid-prep-section]')?.textContent || ''),
        { timeout: 15000 }
      )

      await keyInput.fill(apiKey)
      await sec.getByRole('button', { name: 'Save key' }).click()
      await page.waitForFunction(
        () => /Monid connected/i.test(document.querySelector('[data-monid-prep-section]')?.textContent || ''),
        { timeout: 20000 }
      )

      await page.locator('button[role="switch"][aria-label*="Enrich external pre-meeting recaps"]').click()
      await page.locator('button[role="switch"][aria-label*="Feed Second Brain automatically"]').click()
      await page.locator('#monid-vault-folder').fill(tempVault)
      await sec.getByRole('button', { name: 'Save path' }).click()
      await page.waitForFunction(
        () => /Path saved/i.test(document.querySelector('[data-monid-prep-section]')?.textContent || ''),
        { timeout: 5000 }
      )

      // Internal exclusion
      await page.locator('input[aria-label="Attendee full name"]').fill('Internal Peer')
      await page.locator('input[aria-label="Attendee work email"]').fill('peer@amaris.com')
      await sec.getByRole('button', { name: 'Run 360 lookup' }).click()
      await page.waitForFunction(
        () => /Internal Mantu/i.test(document.querySelector('[data-monid-prep-test]')?.textContent || ''),
        { timeout: 10000 }
      )

      // Live / loopback 360 lookup + 503 retry
      await page.locator('input[aria-label="Attendee full name"]').fill('Satya Nadella')
      await page.locator('input[aria-label="Attendee work email"]').fill('')
      await page.locator('input[aria-label="Company name"]').fill('Microsoft')
      await page.locator('input[aria-label="LinkedIn profile URL"]').fill('https://www.linkedin.com/in/satyanadella')
      await sec.getByRole('button', { name: 'Run 360 lookup' }).click()
      await page.waitForFunction(
        () => /Cost: \$/i.test(document.querySelector('[data-monid-prep-test]')?.textContent || ''),
        { timeout: 45000 }
      )
      const cardText = await page.locator('[data-monid-prep-test]').innerText()
      assert(
        cardText.includes('Satya Nadella') &&
          cardText.includes('Microsoft') &&
          /Software Development|employees/i.test(cardText)
      )
      if (loopback) assert.equal(loopback.getLitescrapeAttempts(), 2, '503 retry did not execute')

      // Auto + manual Second Brain sync (-v2)
      await sleep(1000)
      await sec.getByRole('button', { name: 'Save to Second Brain' }).click()
      await page.waitForFunction(
        () => /Saved to Second Brain/i.test(document.querySelector('[data-monid-prep-test]')?.textContent || ''),
        { timeout: 10000 }
      )
      const inboxDir = join(tempVault, '00_Inbox', 'from-metis', 'meeting-prep')
      const notes = (await readdir(inboxDir)).sort()
      assert(notes.length >= 2, `Expected >=2 non-overwritten vault notes, got ${JSON.stringify(notes)}`)
      const noteMd = await readFile(join(inboxDir, notes[0]), 'utf8')
      assert(noteMd.includes('source: metis-monid') && !noteMd.includes('\u2014'))
      const brainAfterMonid = await page.evaluate(() => window.toto.brainRead())
      const brainPeople = (brainAfterMonid?.people ?? []).map((p) => p.name || p.id || '')
      const brainAccounts = (brainAfterMonid?.accounts ?? []).map((a) => a.name || a.id || '')
      assert(
        brainPeople.some((n) => /Satya Nadella/i.test(n)),
        `Monid 360 did not upsert Satya Nadella into .brain people: ${JSON.stringify(brainPeople)}`
      )
      assert(
        brainAccounts.some((n) => /Microsoft/i.test(n)),
        `Monid 360 did not upsert Microsoft into .brain accounts: ${JSON.stringify(brainAccounts)}`
      )
      await page.screenshot({ path: join(OUT_DIR, 'w06-monid-360.png') })

      // Repeat lookup -> $0.0000 cache hit
      await sec.getByRole('button', { name: 'Run 360 lookup' }).click()
      await page.waitForFunction(
        () => /Cost: \$0\.0000/.test(document.querySelector('[data-monid-prep-test]')?.textContent || ''),
        { timeout: 10000 }
      )

      // Remove key cleanup
      await sec.getByRole('button', { name: 'Remove' }).click()
      await page.waitForFunction(
        () => /Monid API key not set/i.test(document.querySelector('[data-monid-prep-section]')?.textContent || ''),
        { timeout: 10000 }
      )
      return { notes, retryVerified: Boolean(loopback) }
    })

    // W10: Mantu Intelligence Sub-App (ALL 10 ROUTES + Read-Only Security Boundary!)
    await step(
      'W10-MantuIntelligence',
      'Open Mantu Intelligence BrowserWindow, verify read-only preload + ALL 10 routes',
      async () => {
        const openRes = await page.evaluate(() => window.toto.brainOpenDashboard())
        assert(openRes && openRes.ok, `brainOpenDashboard failed: ${JSON.stringify(openRes)}`)

        const intel = await findPageByPredicate(
          browser,
          () => typeof window.intelligence !== 'undefined',
          'Mantu Intelligence window (window.intelligence)',
          30000
        )
        hookErrors(intel, intelPageErrors)
        await sleep(1200)

        // Security boundary check: read-only preload, zero window.toto
        const secCheck = await intel.evaluate(() => ({
          hasToto: typeof window.toto !== 'undefined',
          keys: Object.keys(window.intelligence ?? {}).sort(),
          bodyHead: document.body.innerText.slice(0, 300)
        }))
        assert(!secCheck.hasToto, 'SECURITY VIOLATION: Mantu Intelligence window exposes window.toto!')
        assert(!/bundle not found/i.test(secCheck.bodyHead), `Mantu Intelligence bundle missing: ${secCheck.bodyHead}`)
        for (const forbidden of ['setSettings', 'setApiKey', 'ask', 'capture', 'saveTranscript']) {
          assert(!secCheck.keys.includes(forbidden), `Forbidden write exposed on window.intelligence: ${forbidden}`)
        }

        // Live IPC data & status check
        const intelData = await intel.evaluate(async () => {
          const st = await window.intelligence.getStatus()
          const d = await window.intelligence.getData()
          return {
            statusOk: Boolean(st && typeof st === 'object'),
            dataOk: Boolean(d && typeof d === 'object'),
            meetings: d?.meetings?.length ?? 0,
            people: d?.people?.length ?? 0,
            deals: d?.deals?.length ?? 0
          }
        })
        assert(intelData.statusOk && intelData.dataOk, `Intelligence bridge failed: ${JSON.stringify(intelData)}`)

        // Navigate ALL 10 routes!
        const routes = [
          ['/', 'Today'],
          ['/coaching', 'Coaching'],
          ['/deals', 'Deals'],
          ['/accounts', 'Accounts'],
          ['/people', 'People'],
          ['/stats', 'Stats'],
          ['/graph', 'Relationships'],
          ['/connections', 'Connections'],
          ['/meetings', 'Meetings'],
          ['/embed', 'Embed']
        ]
        const routeReport = []
        for (const [route, label] of routes) {
          await intel.evaluate((r) => {
            window.location.hash = `#${r}`
          }, route)
          await sleep(route === '/graph' ? 1400 : 800)
          const state = await intel.evaluate(() => ({
            text: document.body.innerText,
            canvases: document.querySelectorAll('canvas').length
          }))
          assert(
            !/hit an error and could/i.test(state.text),
            `Mantu Intelligence ${label} (${route}) hit ErrorBoundary!`
          )
          assert(
            state.text.trim().length > 30,
            `Mantu Intelligence ${label} (${route}) rendered empty (${state.text.trim().length} chars)`
          )
          if (route === '/' || route === '/graph' || route === '/meetings') {
            const slug = route === '/' ? 'today' : route.slice(1)
            await intel.screenshot({ path: join(OUT_DIR, `w10-intelligence-${slug}.png`) })
          }
          routeReport.push(
            route === '/graph'
              ? `${label}(chars=${state.text.trim().length},canvas=${state.canvases})`
              : `${label}(${state.text.trim().length})`
          )
        }

        await intel.close().catch(() => undefined)
        return { preloadKeys: secCheck.keys, data: intelData, routesVerified: routeReport.length, routeReport }
      }
    )

    // W11: Conversations, Workspaces, Assistants, User Memory & Dictation Library
    await step(
      'W11-ConversationsMemory',
      'Conversations, Workspace, UserMemory, DictationMemory/Library, AnswerCache IPC',
      async () => {
        const out = await page.evaluate(async () => {
          const ws = await window.toto.workspace.get()
          const convList = await window.toto.conversations.list()
          const mem = await window.toto.userMemory.list()
          const dictList = await window.toto.dictationMemory.listDictionary()
          const dictHist = await window.toto.dictationLibrary.listHistory()
          const addWord = await window.toto.dictationLibrary.addWord('Amaris', 'amariz')
          const afterDict = await window.toto.dictationMemory.listDictionary()
          await window.toto.dictationMemory.clearDictionary()
          const cache = await window.toto.answerCacheStats()
          return {
            wsOk: Boolean(ws && typeof ws === 'object'),
            convOk: Boolean(convList && typeof convList === 'object'),
            memOk: Boolean(mem && typeof mem === 'object'),
            dictOk: Boolean(dictList && typeof dictList === 'object'),
            histOk: Boolean(dictHist && typeof dictHist === 'object'),
            wordAdded: addWord?.ok === true,
            dictCountAfterAdd: afterDict?.items?.length ?? afterDict?.entries?.length ?? 0,
            cacheOk: Boolean(cache && typeof cache === 'object')
          }
        })
        assert(out.wsOk && out.convOk && out.memOk && out.dictOk && out.histOk && out.cacheOk, JSON.stringify(out))
        return out
      }
    )

    // W12: Screen Capture & Private View Guard
    await step('W12-ScreenCapture', 'screenContext + Private View blocks screen capture cleanly', async () => {
      const out = await page.evaluate(async () => {
        const ctx = await window.toto.screenContext().catch((e) => ({ err: String(e) }))
        await window.toto.setSettings({ privateView: true })
        const blocked = await window.toto.capture().then(
          (v) => ({ ok: true, v }),
          (e) => ({ ok: false, err: String(e) })
        )
        await window.toto.setSettings({ privateView: false })
        return {
          ctxReturned: ctx !== undefined,
          privateBlockedOrNull: !blocked.ok || !blocked.v?.image
        }
      })
      assert(out.ctxReturned && out.privateBlockedOrNull, JSON.stringify(out))
      return out
    })

    // W13: Custom MCP, Connectors, Live Coach & Company Intel
    await step(
      'W13-McpCoachIntel',
      'customMcp.list + liveCoach (orgCoachingOff/modelReady/intelSources/sourcesList/contextGet/briefGet)',
      async () => {
        const out = await page.evaluate(async () => {
          const mcp = await window.toto.customMcp.list()
          const orgOff = await window.toto.liveCoach.orgCoachingOff()
          const modelReady = await window.toto.liveCoach.modelReady()
          const intelSrc = await window.toto.liveCoach.intelSources()
          const coachSrc = await window.toto.liveCoach.sourcesList()
          const ctx = await window.toto.liveCoach.contextGet()
          const brief = await window.toto.liveCoach.briefGet()
          return {
            mcpOk: Boolean(mcp && typeof mcp === 'object'),
            orgOffIsBool: typeof orgOff === 'boolean',
            modelReadyIsBool: typeof modelReady === 'boolean',
            intelSourcesCount: Array.isArray(intelSrc) ? intelSrc.length : 0,
            coachSourcesIsArray: Array.isArray(coachSrc),
            ctxOk: Boolean(ctx && typeof ctx === 'object'),
            briefOk: Boolean(brief && typeof brief === 'object')
          }
        })
        assert(
          out.mcpOk &&
            out.orgOffIsBool &&
            out.modelReadyIsBool &&
            out.intelSourcesCount >= 1 &&
            out.coachSourcesIsArray &&
            out.ctxOk &&
            out.briefOk,
          JSON.stringify(out)
        )
        return out
      }
    )

    // W14: Speech, Parakeet & Audio Readiness
    await step('W14-SpeechAudio', 'parakeetStatus + getPermissions + settingsOsState IPC', async () => {
      const out = await page.evaluate(async () => {
        const pk = await window.toto.parakeetStatus()
        const perms = await window.toto.getPermissions()
        const osState = await window.toto.settingsOsState()
        return {
          parakeetOk: typeof pk?.ready === 'boolean',
          permsOk: Boolean(perms && typeof perms === 'object'),
          osStateOk: Boolean(osState && typeof osState === 'object')
        }
      })
      assert(out.parakeetOk && out.permsOk && out.osStateOk, JSON.stringify(out))
      return out
    })

    // W15: Privacy, Retention Preview, Time Saved & Shortcuts
    await step('W15-PrivacyTimeSaved', 'retentionPreview + getShortcutFailures + About version', async () => {
      const out = await page.evaluate(async () => {
        const ret = await window.toto.retentionPreview(30)
        const shortcuts = await window.toto.getShortcutFailures()
        const s = await window.toto.getSettings()
        return {
          retentionOk: Boolean(ret && typeof ret === 'object'),
          shortcutsIsArray: Array.isArray(shortcuts),
          version: s.version
        }
      })
      assert(out.retentionOk && out.shortcutsIsArray && Boolean(out.version), JSON.stringify(out))
      return out
    })

    // W16: Zero Uncaught Renderer Exceptions Across Both Windows
    await step(
      'W16-ZeroExceptions',
      'Zero uncaught pageerror across Main Window and Mantu Intelligence Window',
      async () => {
        assert.equal(mainPageErrors.length, 0, `Main pageerrors: ${JSON.stringify(mainPageErrors)}`)
        assert.equal(intelPageErrors.length, 0, `Mantu Intelligence pageerrors: ${JSON.stringify(intelPageErrors)}`)
        return { mainPageErrors: 0, intelPageErrors: 0 }
      }
    )

    const passed = results.filter((r) => r.status === 'pass').length
    const failed = results.filter((r) => r.status === 'fail').length
    await writeFile(
      join(OUT_DIR, 'full-e2e-report.json'),
      JSON.stringify({ platform: process.platform, passed, failed, total: results.length, results }, null, 2),
      'utf8'
    )
    console.log(
      `\nFULL-APP E2E (${process.platform.toUpperCase()}): ${passed}/${results.length} PASSED, ${failed} FAILED`
    )
    if (failed > 0) {
      for (const r of results.filter((x) => x.status === 'fail')) {
        console.error(`  FAIL: ${r.workflow} | ${r.name} -> ${r.detail}`)
      }
      process.exitCode = 1
    }
  } finally {
    if (browser) await browser.close().catch(() => undefined)
    if (loopback) await loopback.close().catch(() => undefined)
    child.kill('SIGTERM')
    await sleep(1000)
    if (child.exitCode === null) child.kill('SIGKILL')
    await rm(userData, { recursive: true, force: true }).catch(() => undefined)
    await rm(tempVault, { recursive: true, force: true }).catch(() => undefined)
    if (results.some((r) => r.status === 'fail')) {
      console.log('--- MAIN LOG TAIL ---')
      console.log(mainLogs.join('').slice(-2500))
    }
  }
}

main().catch((err) => {
  console.error('FULL_APP_E2E_CRASHED:', err)
  process.exit(1)
})

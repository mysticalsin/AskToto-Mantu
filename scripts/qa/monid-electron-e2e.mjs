#!/usr/bin/env node
/**
 * Cross-platform real Electron CDP end-to-end test for Monid 360 Meeting Prep + Second Brain + SSO UI.
 * Launches the real built Electron app (macOS Electron.app or Windows electron.exe) under a strict isolated
 * ASKTOTO_USERDATA profile, drives Settings -> Modes & Coach -> Meeting Prep 360 and Meetings tabs over CDP,
 * and saves PNG screenshots + JSON report.
 *
 * Modes:
 *   - Live mode: set MONID_API_KEY in env to hit real https://api.monid.ai.
 *   - Loopback QA mode (default when MONID_API_KEY is unset, e.g. public CI): starts a local 127.0.0.1 Monid
 *     API server (including a transient 503-then-200 retry test on litescrape) so real Windows/macOS Electron
 *     IPC, Chromium UI, keystore, vault paths, and cache behavior execute end-to-end with zero secrets.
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

const OUT_DIR = process.env.MONID_E2E_OUT || join(tmpdir(), `metis-monid-e2e-out-${Date.now()}`)
const CDP_PORT = Number(process.env.MONID_E2E_CDP_PORT || 9344)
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
  const calls = []

  const server = createServer((req, res) => {
    const auth = req.headers.authorization || ''
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (auth !== `Bearer ${LOOPBACK_GOOD_KEY}`) {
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
      req.on('data', (chunk) => {
        raw += String(chunk)
      })
      req.on('end', () => {
        const parsed = JSON.parse(raw || '{}')
        calls.push(`${parsed.provider}${parsed.endpoint}`)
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
          // Simulate a real transient 503 on the first attempt so we prove the client retry works on Windows too!
          if (litescrapeAttempts === 1) {
            return send(503, { message: 'upstream busy' })
          }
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

  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen))
  const addr = server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    getCalls: () => [...calls],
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
  throw new Error(`CDP did not become ready on ${CDP_URL}: ${lastErr}`)
}

async function findMainPage(browser, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    for (const ctx of browser.contexts()) {
      for (const page of ctx.pages()) {
        try {
          const hasToto = await page.evaluate(() =>
            Boolean(window.toto && typeof window.toto.getSettings === 'function')
          )
          if (hasToto) return page
        } catch {
          // page still loading
        }
      }
    }
    await sleep(300)
  }
  throw new Error('Could not find Metis main renderer page with window.toto')
}

const results = []
function record(name, pass, detail) {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${name} | ${detail}`)
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true })
  const userData = await mkdtemp(join(tmpdir(), 'metis-monid-e2e-ud-'))
  const tempVault = await mkdtemp(join(tmpdir(), 'metis-monid-e2e-vault-'))

  const liveKey = process.env.MONID_API_KEY?.trim() || ''
  const loopback = liveKey ? null : await startLoopbackMonidServer()
  const apiKey = liveKey || LOOPBACK_GOOD_KEY

  console.log(`Platform: ${process.platform} | Mode: ${liveKey ? 'live' : 'loopback-qa'}`)
  console.log(`Isolated userData: ${userData}`)
  console.log(`Isolated tempVault: ${tempVault}`)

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
  const pageErrors = []
  const consoleErrors = []

  try {
    const version = await waitForCdp(45000)
    record('1. Electron Launch & CDP Ready', true, `${version.Browser || 'Electron'} (${process.platform})`)

    browser = await chromium.connectOverCDP(version.webSocketDebuggerUrl || CDP_URL)
    let page = await findMainPage(browser, 25000)
    const attachErrorListeners = (p) => {
      p.on('pageerror', (err) => pageErrors.push(err.message))
      p.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text())
      })
    }
    attachErrorListeners(page)

    const bootInfo = await page.evaluate(async () => {
      const s = await window.toto.getSettings()
      const auth = await window.toto.authStatus()
      const monidKeys = window.toto?.liveCoach?.monidPrep ? Object.keys(window.toto.liveCoach.monidPrep) : []
      return {
        resolvedMeetingsFolder: s.resolvedMeetingsFolder,
        monidPrepEnabled: s.monidPrepEnabled,
        monidAutoSecondBrain: s.monidAutoSecondBrain,
        auth,
        monidKeys
      }
    })
    assert.equal(bootInfo.monidKeys.length, 6, `Expected 6 monidPrep IPC methods, got ${bootInfo.monidKeys}`)
    assert.equal(bootInfo.monidPrepEnabled, false)
    assert.equal(bootInfo.monidAutoSecondBrain, false)
    assert(!bootInfo.resolvedMeetingsFolder.includes('OneDrive'), `Not isolated: ${bootInfo.resolvedMeetingsFolder}`)
    record(
      '2. Isolated Profile, Preload & Defaults',
      true,
      `6 IPC methods; defaults OFF; meetings=${bootInfo.resolvedMeetingsFolder}`
    )

    await page.evaluate(async () => {
      await window.toto.setSettings({
        onboardingDone: true,
        onboardingDoneAt: Date.now(),
        overlayLayout: 'bar',
        microsoftAuth: 'skipped'
      })
      window.toto.onboardingExit?.()
    })
    await sleep(1500)
    page = await findMainPage(browser, 25000)
    attachErrorListeners(page)
    await page.waitForSelector('button[aria-label="Settings"]', { state: 'visible', timeout: 20000 })
    await sleep(500)
    await page.screenshot({ path: join(OUT_DIR, '01-overlay-bar.png') })
    record('3. Main Overlay Bar Loaded', true, '01-overlay-bar.png captured')

    await page.click('button[aria-label="Settings"]')
    await page.waitForSelector('#settings-tab-modes', { timeout: 15000 })
    await page.click('#settings-tab-modes')
    await page.waitForSelector('[data-monid-prep-section]', { timeout: 15000 })
    const monidSection = page.locator('[data-monid-prep-section]')
    await monidSection.scrollIntoViewIfNeeded()
    await sleep(400)
    await page.screenshot({ path: join(OUT_DIR, '02-monid-unconfigured.png') })

    const unconfText = await monidSection.innerText()
    assert(unconfText.includes('Monid API key not set'))
    assert(!unconfText.includes('Managed by your organization'))
    const prepSwitch = page.locator('button[role="switch"][aria-label*="Enrich external pre-meeting recaps"]')
    const brainSwitch = page.locator('button[role="switch"][aria-label*="Feed Second Brain automatically"]')
    assert.equal(await prepSwitch.getAttribute('aria-checked'), 'false')
    assert.equal(await brainSwitch.getAttribute('aria-checked'), 'false')
    assert.equal(await prepSwitch.isDisabled(), true)
    assert.equal(await brainSwitch.isDisabled(), true)
    record('4. Settings Unconfigured State & Defaults', true, 'Switches OFF+disabled, no false managed chip')

    const keyInput = page.locator('input[aria-label="Monid API key"]')
    await keyInput.fill('placeholder-not-a-real-key')
    await monidSection.getByRole('button', { name: 'Save key' }).click()
    await page.waitForFunction(
      () => /rejected/i.test(document.querySelector('[data-monid-prep-section]')?.textContent || ''),
      { timeout: 15000 }
    )
    record('5. Invalid Key Rejection', true, 'Rejected bad key immediately and stayed unconfigured')

    await keyInput.fill(apiKey)
    await monidSection.getByRole('button', { name: 'Save key' }).click()
    await page.waitForFunction(
      () => /Monid connected/i.test(document.querySelector('[data-monid-prep-section]')?.textContent || ''),
      { timeout: 20000 }
    )
    await sleep(300)
    const connText = await monidSection.innerText()
    assert(/Balance \$\d+\.\d{4}/.test(connText), `Missing balance pill: ${connText}`)
    assert.equal(await keyInput.inputValue(), '')
    assert.equal(await prepSwitch.isDisabled(), false)
    assert.equal(await brainSwitch.isDisabled(), false)
    await page.screenshot({ path: join(OUT_DIR, '03-monid-connected.png') })
    record('6. Key Save & Wallet Display', true, `${connText.match(/Balance \$\d+\.\d{4}/)?.[0]} | input cleared`)

    await prepSwitch.click()
    await brainSwitch.click()
    await page.locator('#monid-vault-folder').fill(tempVault)
    await monidSection.getByRole('button', { name: 'Save path' }).click()
    await page.waitForFunction(
      () => /Path saved/i.test(document.querySelector('[data-monid-prep-section]')?.textContent || ''),
      { timeout: 5000 }
    )
    const afterSettings = await page.evaluate(() => window.toto.getSettings())
    assert.equal(afterSettings.monidPrepEnabled, true)
    assert.equal(afterSettings.monidAutoSecondBrain, true)
    assert.equal(afterSettings.monidVaultSyncFolder, tempVault)
    record('7. Toggle & Platform Vault Path Persistence', true, `Persisted ${tempVault}`)

    await page.locator('input[aria-label="Attendee full name"]').fill('Internal Colleague')
    await page.locator('input[aria-label="Attendee work email"]').fill('colleague@amaris.com')
    await monidSection.getByRole('button', { name: 'Run 360 lookup' }).click()
    await page.waitForFunction(
      () => /Internal Mantu/i.test(document.querySelector('[data-monid-prep-test]')?.textContent || ''),
      { timeout: 10000 }
    )
    record('8. Internal Mantu Exclusion', true, 'Blocked @amaris.com lookup at $0 spend')

    await page.locator('input[aria-label="Attendee full name"]').fill('Satya Nadella')
    await page.locator('input[aria-label="Attendee work email"]').fill('')
    await page.locator('input[aria-label="Company name"]').fill('Microsoft')
    await page.locator('input[aria-label="LinkedIn profile URL"]').fill('https://www.linkedin.com/in/satyanadella')
    const lookupStart = Date.now()
    await monidSection.getByRole('button', { name: 'Run 360 lookup' }).click()
    await page.waitForFunction(
      () => /Cost: \$/i.test(document.querySelector('[data-monid-prep-test]')?.textContent || ''),
      { timeout: 45000 }
    )
    await page.locator('[data-monid-prep-test]').scrollIntoViewIfNeeded()
    await sleep(400)
    const liveCardText = await page.locator('[data-monid-prep-test]').innerText()
    assert(liveCardText.includes('Satya Nadella'))
    assert(liveCardText.includes('Microsoft'))
    assert(/Software Development|employees/i.test(liveCardText), `Missing Company 360: ${liveCardText}`)
    assert(!liveCardText.includes('\u2014'))
    if (loopback) {
      assert.equal(loopback.getLitescrapeAttempts(), 2, 'Expected 503 transient retry to fire once and succeed')
    }
    await page.screenshot({ path: join(OUT_DIR, '04-monid-live-lookup.png') })
    record(
      '9. 360 Lookup (Satya Nadella + Microsoft + 503 Retry)',
      true,
      `${((Date.now() - lookupStart) / 1000).toFixed(1)}s | ${liveCardText.match(/Cost: \$\d+\.\d{4}/)?.[0]}${loopback ? ' | 503 retry verified (2 attempts)' : ''}`
    )

    await sleep(1200)
    const inboxDir = join(tempVault, '00_Inbox', 'from-metis', 'meeting-prep')
    const filesAfterAuto = await readdir(inboxDir).catch(() => [])
    assert(filesAfterAuto.length >= 1, `Expected auto-synced note in ${inboxDir}`)
    await monidSection.getByRole('button', { name: 'Save to Second Brain' }).click()
    await page.waitForFunction(
      () =>
        /Saved to Second Brain \(Obsidian vault note\)/i.test(
          document.querySelector('[data-monid-prep-test]')?.textContent || ''
        ),
      { timeout: 10000 }
    )
    const filesAfterManual = (await readdir(inboxDir)).sort()
    assert(filesAfterManual.length >= 2, `Expected -v2 non-overwrite file, got ${JSON.stringify(filesAfterManual)}`)
    const noteBody = await readFile(join(inboxDir, filesAfterManual[0]), 'utf8')
    assert(
      noteBody.includes('source: metis-monid') && noteBody.includes('Satya Nadella') && !noteBody.includes('\u2014')
    )
    await page.screenshot({ path: join(OUT_DIR, '05-monid-saved-brain.png') })
    record('10. Auto + Manual Second Brain Sync (-v2)', true, `Wrote ${filesAfterManual.join(', ')}`)

    const cacheStart = Date.now()
    await monidSection.getByRole('button', { name: 'Run 360 lookup' }).click()
    await page.waitForFunction(
      () => /Cost: \$0\.0000/.test(document.querySelector('[data-monid-prep-test]')?.textContent || ''),
      { timeout: 10000 }
    )
    record('11. 24h Multi-Key Cache Hit ($0.0000)', true, `${Date.now() - cacheStart}ms at Cost: $0.0000`)

    await page.click('#settings-tab-meetings')
    await sleep(500)
    const meetingsText = await page.locator('body').innerText()
    assert(meetingsText.includes('Allowed email domains'), 'Missing multi-domain SSO label on Meetings tab')
    await page.screenshot({ path: join(OUT_DIR, '06-settings-meetings-tab.png') })

    await page.click('#settings-tab-modes')
    await page.waitForSelector('[data-monid-prep-section]', { timeout: 10000 })
    await monidSection.scrollIntoViewIfNeeded()
    await monidSection.getByRole('button', { name: 'Remove' }).click()
    await page.waitForFunction(
      () => /Monid API key not set/i.test(document.querySelector('[data-monid-prep-section]')?.textContent || ''),
      { timeout: 10000 }
    )
    assert.equal(await prepSwitch.isDisabled(), true)
    record(
      '12. Meetings Multi-Domain SSO Tab + Remove Key',
      true,
      'Allowed email domains visible; Remove re-locked toggles'
    )

    assert.equal(pageErrors.length, 0, `pageErrors: ${JSON.stringify(pageErrors)}`)
    const monidConsoleErrors = consoleErrors.filter((e) => /monid|prebrief|settings/i.test(e))
    assert.equal(monidConsoleErrors.length, 0, `monidConsoleErrors: ${JSON.stringify(monidConsoleErrors)}`)
    record('13. Zero Renderer Exceptions', true, `pageErrors=0, monidConsoleErrors=0`)

    await writeFile(
      join(OUT_DIR, 'report.json'),
      JSON.stringify(
        { platform: process.platform, mode: liveKey ? 'live' : 'loopback-qa', passed: true, results },
        null,
        2
      ),
      'utf8'
    )
    console.log(
      `\nALL ${results.length}/${results.length} REAL ELECTRON ${process.platform.toUpperCase()} E2E CHECKS PASSED`
    )
  } finally {
    if (browser) await browser.close().catch(() => undefined)
    if (loopback) await loopback.close().catch(() => undefined)
    child.kill('SIGTERM')
    await sleep(1000)
    if (child.exitCode === null) child.kill('SIGKILL')
    await rm(userData, { recursive: true, force: true }).catch(() => undefined)
    await rm(tempVault, { recursive: true, force: true }).catch(() => undefined)
    if (results.some((r) => !r.pass) || results.length < 13) {
      console.log('--- MAIN PROCESS LOG TAIL ---')
      console.log(mainLogs.join('').slice(-3000))
    }
  }
}

main().catch((err) => {
  console.error('MONID_ELECTRON_E2E_FAILED:', err)
  process.exit(1)
})

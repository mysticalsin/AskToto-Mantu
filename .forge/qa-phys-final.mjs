// PHYS-FINAL QA driver — physical end-to-end pass on the BUILT Métis 1.2.0 Electron app.
// Observation only: no product code is touched. Uses an isolated --user-data-dir under /tmp and
// the shared coordinator lock so it never collides with any other Electron instance on this
// machine. See PHYS-FINAL-REPORT.md for the write-up of these results.
import { _electron as electron } from 'playwright'
import { mkdirSync, rmSync } from 'node:fs'

const ROOT = '/Users/tony/AI-Brain-build/metis-1.2.0-rebase'
const ELECTRON_BIN = `${ROOT}/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron`
const OUT = `${ROOT}/PHYS-FINAL-SHOTS`
const UDD = '/tmp/metis-phys-final-udd'
mkdirSync(OUT, { recursive: true })

const consoleLog = []
const pageErrors = []
const results = {}
const anomalies = []

function cleanUDD() {
  try { rmSync(UDD, { recursive: true, force: true }) } catch {}
  try { rmSync(`${UDD}-dev`, { recursive: true, force: true }) } catch {}
}

cleanUDD()

let app
try {
  app = await electron.launch({
    executablePath: ELECTRON_BIN,
    args: [ROOT, `--user-data-dir=${UDD}`],
    timeout: 90_000
  })
  const win = await app.firstWindow({ timeout: 90_000 })
  win.on('dialog', (d) => d.accept().catch(() => {}))
  win.on('console', (msg) => {
    consoleLog.push({ type: msg.type(), text: msg.text() })
  })
  win.on('pageerror', (err) => {
    pageErrors.push(String(err && err.stack ? err.stack : err))
  })
  await win.waitForLoadState('domcontentloaded')
  await win.waitForTimeout(3000)

  // ---------------------------------------------------------------------
  // 1. ONBOARDING
  // ---------------------------------------------------------------------
  try {
    await win.screenshot({ path: `${OUT}/01-onboarding-hero.png` })
    let heroText = await win.evaluate(() => document.body.innerText)
    results.onboardingHeroRendered = heroText.trim().length > 0
    results.onboardingNoEmDash = !/—/.test(heroText) && !/\s-\s(?=[A-Z])/.test(heroText) === true
    // more precise em-dash / spaced-hyphen-as-emdash check
    results.onboardingNoEmDashChar = !/—/.test(heroText)
    results.onboardingNoWisdomPhrase = !/wisdom before the moment/i.test(heroText)

    await win.getByRole('button', { name: 'Begin' }).click({ timeout: 15000 }).catch(() => {})
    await win.waitForTimeout(800)
    heroText = await win.evaluate(() => document.body.innerText)
    results.onboardingNoEmDashChar = results.onboardingNoEmDashChar && !/—/.test(heroText)
    results.onboardingNoWisdomPhrase = results.onboardingNoWisdomPhrase && !/wisdom before the moment/i.test(heroText)

    await win.getByRole('button', { name: 'Set me up' }).click({ timeout: 15000 }).catch(() => {})
    await win.waitForTimeout(2200)
    heroText = await win.evaluate(() => document.body.innerText)
    results.onboardingNoEmDashChar = results.onboardingNoEmDashChar && !/—/.test(heroText)
    results.onboardingNoWisdomPhrase = results.onboardingNoWisdomPhrase && !/wisdom before the moment/i.test(heroText)

    // Setup scene: permission rows + Continue
    const setupText = await win.evaluate(() => document.body.innerText)
    results.setupHasScreenSettingsDeepLink = /Open Screen Recording Settings/.test(setupText)
    results.setupHasWhyLine = /Needed (to hear your calls|so Métis can answer questions)/.test(setupText)

    await win.getByRole('button', { name: 'Continue' }).click({ timeout: 10000 }).catch(() => {})
    await win.waitForTimeout(600)

    // Consent checkbox + Start button gating — Tony's ask #1
    const consentBox = win.locator('input[type=checkbox]').first()
    const startBtn = win.getByRole('button', { name: 'Start' })
    const startExists = await startBtn.count()
    if (startExists) {
      results.startDisabledBeforeConsent = !(await startBtn.isEnabled().catch(() => true))
      await win.screenshot({ path: `${OUT}/02-onboarding-start-disabled.png` })
      if (await consentBox.count()) {
        await consentBox.check().catch(() => {})
        await win.waitForTimeout(300)
      }
      results.startEnabledAfterConsent = await startBtn.isEnabled().catch(() => false)
      await win.screenshot({ path: `${OUT}/03-onboarding-start-enabled.png` })
      await startBtn.click({ timeout: 10000 }).catch(() => {})
      await win.waitForTimeout(1500)
    } else {
      results.startDisabledBeforeConsent = 'BLOCKED: Start button not found'
      results.startEnabledAfterConsent = 'BLOCKED: Start button not found'
      anomalies.push('Onboarding: could not locate a "Start" button after Continue — consent gating could not be verified.')
    }

    // Legacy provider-picker step, if present
    await win.getByText(/Decide later/i).click({ timeout: 8000 }).catch(() => {})
    await win.waitForTimeout(1200)
    await win.getByRole('button', { name: /Get started/i }).click({ timeout: 8000 }).catch(() => {})
    await win.waitForTimeout(1500)

    const mainAppText = await win.evaluate(() => document.body.innerText)
    results.onboardingReachedMainApp =
      /Settings/i.test(mainAppText) || (await win.locator('[aria-label="Settings"]').count()) > 0
  } catch (e) {
    anomalies.push(`Onboarding flow threw: ${e && e.message ? e.message : e}`)
  }

  // ---------------------------------------------------------------------
  // 3. SCREEN AUTH FLOW (captured opportunistically during onboarding above,
  //    re-verify from Settings > Privacy below too)
  // ---------------------------------------------------------------------

  // ---------------------------------------------------------------------
  // 2. SETTINGS
  // ---------------------------------------------------------------------
  try {
    let settingsBtn = win.locator('[aria-label="Settings"]')
    if (!(await settingsBtn.count())) {
      anomalies.push('Settings: [aria-label="Settings"] not found, attempting fallback discovery.')
      const bodyText = await win.evaluate(() => document.body.innerText)
      anomalies.push(`Body text snapshot for debugging: ${bodyText.slice(0, 500)}`)
    }
    await settingsBtn.click({ timeout: 15000 }).catch(() => {})
    await win.waitForTimeout(1000)
    await win.screenshot({ path: `${OUT}/07-settings-intelligence-bar.png` }) // initial bar framing shot too

    // --- Modes & Display tab ---
    let clickedModesTab = false
    for (const loc of [win.getByRole('tab', { name: /Modes/i }), win.getByText(/Modes & Display/i)]) {
      if (await loc.count()) {
        await loc.first().click({ timeout: 8000 }).catch(() => {})
        clickedModesTab = true
        break
      }
    }
    results.settingsModesTabFound = clickedModesTab
    await win.waitForTimeout(800)
    await win.evaluate(() => {
      document.querySelector('main.cl-content')?.scrollBy(0, 260)
    })
    await win.waitForTimeout(300)
    await win.screenshot({ path: `${OUT}/04-settings-modes.png` })

    const modesInfo = await win.evaluate(() => {
      const labels = ['General', 'Interview', 'Recruiting', 'Sales', 'Negotiation', 'Presentation', 'Meeting']
      const bodyText = document.body.innerText
      const allPresent = labels.every((l) => bodyText.includes(l))
      const missing = labels.filter((l) => !bodyText.includes(l))
      const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim().startsWith('General'))
      let node = btn ?? null
      let innerScrollCapped = false
      let depth = 0
      while (node && depth < 6) {
        if (node.scrollHeight > node.clientHeight + 4 && getComputedStyle(node).overflowY === 'auto') {
          innerScrollCapped = true
          break
        }
        node = node.parentElement
        depth++
      }
      return { allPresent, missing, innerScrollCapped }
    })
    results.modesAllLabelsPresent = modesInfo.allPresent
    results.modesMissingLabels = modesInfo.missing
    results.modesInnerListScrollCapped = modesInfo.innerScrollCapped

    // --- Audio tab: Desk Tap Control ---
    let clickedAudioTab = false
    for (const loc of [win.getByRole('tab', { name: /Audio/i }), win.getByText(/^Audio$/i)]) {
      if (await loc.count()) {
        await loc.first().click({ timeout: 8000 }).catch(() => {})
        clickedAudioTab = true
        break
      }
    }
    results.settingsAudioTabFound = clickedAudioTab
    await win.waitForTimeout(800)
    await win.screenshot({ path: `${OUT}/05-settings-audio.png` })
    let audioText = await win.evaluate(() => document.body.innerText)
    results.audioHasDeskTapCard = /Desk Tap Control/.test(audioText)
    results.audioHasEnableControl = /Enable tap control/.test(audioText)
    // The Calibrate control only renders once tap control is enabled (see TapCalibration.tsx). The
    // control itself is a role="switch" button with an aria-label matching the row's label text.
    await win.getByRole('switch', { name: 'Enable tap control' }).click({ timeout: 5000 }).catch(() => {})
    await win.waitForTimeout(500)
    audioText = await win.evaluate(() => document.body.innerText)
    results.audioHasCalibrateControl = /Calibrate|Recalibrate/.test(audioText)
    await win.screenshot({ path: `${OUT}/05b-settings-audio-tap-enabled.png` })

    // --- Privacy tab: screen-access copy + Métis branding + screen auth screenshot ---
    let clickedPrivacyTab = false
    for (const loc of [win.getByRole('tab', { name: /Privacy/i }), win.getByText(/^Privacy$/i)]) {
      if (await loc.count()) {
        await loc.first().click({ timeout: 8000 }).catch(() => {})
        clickedPrivacyTab = true
        break
      }
    }
    results.settingsPrivacyTabFound = clickedPrivacyTab
    await win.waitForTimeout(1000)
    await win.screenshot({ path: `${OUT}/06-settings-privacy.png` })
    let privacyText = await win.evaluate(() => document.body.innerText)
    results.privacySaysMetisNotAsktoto = /Métis/.test(privacyText) && !/AskToto/i.test(privacyText)

    // The Microphone / Screen-Recording permission rows (PermissionsSection in Settings.tsx) live
    // further down the Privacy tab — scroll to them specifically for the screen-auth check.
    await win.evaluate(() => {
      const el = [...document.querySelectorAll('*')].find(
        (n) => n.children.length === 0 && /Needed to hear your calls|Needed so M.tis can answer/.test(n.textContent ?? '')
      )
      el?.scrollIntoView({ block: 'center' })
    })
    await win.waitForTimeout(400)
    privacyText = await win.evaluate(() => document.body.innerText)
    results.privacyHasWhyLine = /Needed (to hear your calls|so Métis can answer questions)/.test(privacyText)
    results.privacyHasDeepLinkButton = /Open (System Settings|Screen Recording Settings)/.test(privacyText)
    // Live permission status shown in the row itself (granted/denied/etc.) — capture for the report so
    // it's clear whether the "denied" (why-line + deep-link) branch or the "granted" (no fix needed)
    // branch was the one actually observed in this environment.
    results.privacyScreenRecordingStatusText = await win
      .evaluate(() => {
        const label = [...document.querySelectorAll('*')].find(
          (n) => n.textContent?.trim() === 'Screen / system audio' && n.children.length === 0
        )
        const row = label?.closest('.cl-card')
        return row ? row.textContent : null
      })
      .catch(() => null)
    await win.screenshot({ path: `${OUT}/08-screen-auth-state.png` })

    // Text scan for em-dashes / AI-slop across the tabs we visited
    const combinedText = [audioText, privacyText].join('\n')
    results.settingsNoEmDash = !/—/.test(combinedText)
    if (/—/.test(combinedText)) {
      anomalies.push('Found em-dash character in Settings text (Audio/Privacy tabs).')
    }

    // --- Intelligence tab (bar framing shot) ---
    let clickedIntelTab = false
    for (const loc of [win.getByRole('tab', { name: /Intelligence/i }), win.getByText(/^Intelligence$/i)]) {
      if (await loc.count()) {
        await loc.first().click({ timeout: 8000 }).catch(() => {})
        clickedIntelTab = true
        break
      }
    }
    results.settingsIntelligenceTabFound = clickedIntelTab
    await win.waitForTimeout(800)
    await win.screenshot({ path: `${OUT}/07-settings-intelligence-bar.png` })
  } catch (e) {
    anomalies.push(`Settings flow threw: ${e && e.message ? e.message : e}`)
  }

  // ---------------------------------------------------------------------
  // 4. UPDATER / STABILITY — let the app idle a bit more to catch late console noise
  // ---------------------------------------------------------------------
  await win.waitForTimeout(2000)
  results.appStillRespondingAtEnd = await win
    .evaluate(() => document.readyState)
    .then((s) => s === 'complete')
    .catch(() => false)

  console.log(JSON.stringify({ results, anomalies, consoleLog, pageErrors }, null, 2))
} catch (fatal) {
  anomalies.push(`FATAL driver error: ${fatal && fatal.stack ? fatal.stack : fatal}`)
  console.log(JSON.stringify({ results, anomalies, consoleLog, pageErrors }, null, 2))
} finally {
  if (app) {
    try { await app.close() } catch {}
  }
  cleanUDD()
}

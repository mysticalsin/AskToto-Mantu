// Verifies JOB A (Screen Recording permission flow) + JOB B (Modes section no longer needs an inner
// scroll) on a freshly built local app copy. Isolated --user-data-dir so it never collides with the
// coordinator's running instance; auto-accepts any native dialog.
//
// Real Screen Recording TCC state can't be flipped from this headless run (tccutil refuses to run in
// this sandbox, and its bundle id is shared by every dev Electron process anyway) — so this drives the
// dev-only ASKTOTO_QA_FORCE_SCREEN_STATUS_FILE hook added to src/main/platform-perms.ts for this
// verification pass only. That hook is reverted after this script runs; it never ships.
import { _electron as electron } from 'playwright'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'

const ROOT = '/Users/tony/AI-Brain-build/metis-1.2.0-rebase'
const ELECTRON_BIN = `${ROOT}/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron`
const OUT = '/Users/tony/AI-Brain-build/SCREENAUTH-SHOTS'
const UDD = '/tmp/metis-qa-screenauth-udd'
const FORCE_FILE = '/tmp/metis-qa-force-screen-status'
mkdirSync(OUT, { recursive: true })
// Unpackaged runs (this is one) suffix '-dev' onto whatever userData path is current when
// src/main/index.ts's app.setPath runs — since --user-data-dir already set it to UDD by then, the
// app actually persists to `${UDD}-dev`, not UDD itself. Clear both so runs are truly independent.
try { rmSync(UDD, { recursive: true, force: true }) } catch {}
try { rmSync(`${UDD}-dev`, { recursive: true, force: true }) } catch {}
writeFileSync(FORCE_FILE, 'denied')

const app = await electron.launch({
  executablePath: ELECTRON_BIN,
  args: [ROOT, `--user-data-dir=${UDD}`],
  env: { ...process.env, ASKTOTO_QA_FORCE_SCREEN_STATUS_FILE: FORCE_FILE },
  timeout: 90_000
})
const win = await app.firstWindow({ timeout: 90_000 })
win.on('dialog', (d) => d.accept().catch(() => {}))
await win.waitForLoadState('domcontentloaded')
await win.waitForTimeout(3000)

const results = {}

// --- Onboarding: hero -> reveal -> setup scene, screen forced 'denied' ---
await win.getByRole('button', { name: 'Begin' }).click({ timeout: 15000 }).catch(() => {})
await win.waitForTimeout(600)
await win.getByRole('button', { name: 'Set me up' }).click({ timeout: 15000 }).catch(() => {})
await win.waitForTimeout(2200) // let the staggered checklist land
await win.screenshot({ path: `${OUT}/onboarding-setup-needs-permission.png` })

let setupText = await win.evaluate(() => document.body.innerText)
results.setupHasWhyLines = /Lets Métis hear your side of the call|Lets Métis answer questions about what's on your screen/.test(setupText)
results.setupHasScreenSettingsDeepLink = /Open Screen Recording Settings/.test(setupText)
results.setupHasAllowMic = /Allow Microphone/.test(setupText)
results.setupContinueNotBlocked = await win.getByRole('button', { name: 'Continue' }).isEnabled().catch(() => false)

// --- Simulate the user granting it in System Settings mid-scene: rewrite the force file, let the
// ~1s live-poll pick it up, and expect the row to flip to a one-click Restart instead of a bare check.
writeFileSync(FORCE_FILE, 'granted')
await win.waitForTimeout(1800)
await win.screenshot({ path: `${OUT}/onboarding-setup-needs-restart.png` })
setupText = await win.evaluate(() => document.body.innerText)
results.setupDetectsRisingEdgeAndShowsRestart = /Granted\. Restart Métis to finish enabling it\./.test(setupText) && /Restart Métis/.test(setupText)

// Continue past onboarding (mic/screen independence — Continue must not be blocked by either state).
await win.getByRole('button', { name: 'Continue' }).click({ timeout: 10000 }).catch(() => {})
await win.waitForTimeout(500)
const consentBox = win.locator('input[type=checkbox]').first()
if (await consentBox.count()) await consentBox.check().catch(() => {})
await win.getByRole('button', { name: 'Start' }).click({ timeout: 10000 }).catch(() => {})
await win.waitForTimeout(1500)
// Legacy provider-picker step (Onboarding.tsx) runs after the new setup scene finishes — skip it.
await win.getByText(/Decide later/i).click({ timeout: 8000 }).catch(() => {})
await win.waitForTimeout(1500)
await win.getByRole('button', { name: /Get started/i }).click({ timeout: 8000 }).catch(() => {})
await win.waitForTimeout(1500)

// --- Settings: Modes & Display tab, no inner scroll on the mode list ---
await win.locator('[aria-label="Settings"]').click({ timeout: 15000 }).catch(() => {})
await win.waitForTimeout(1000)
for (const loc of [win.getByRole('tab', { name: /Modes/i }), win.getByText(/Modes & Display/i)]) {
  if (await loc.count()) { await loc.first().click({ timeout: 8000 }).catch(() => {}); break }
}
await win.waitForTimeout(800)
// Scroll the tab's own outer scroll (<main class="cl-content">) down so the mode list's lower rows
// (Sales/Negotiation/Presentation) are in frame for the screenshot — this is the outer scroll the fix
// must NOT break; the point being verified is that the list itself has no separate inner scrollbar.
await win.evaluate(() => {
  document.querySelector('main.cl-content')?.scrollBy(0, 260)
})
await win.waitForTimeout(300)
await win.screenshot({ path: `${OUT}/settings-modes.png` })

const modesInfo = await win.evaluate(() => {
  const labels = ['General', 'Interview', 'Recruiting', 'Sales', 'Negotiation', 'Presentation']
  const bodyText = document.body.innerText
  const allPresent = labels.every((l) => bodyText.includes(l))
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
  return { allPresent, innerScrollCapped }
})
results.modesAllBuiltinsVisibleText = modesInfo.allPresent
results.modesInnerListScrollCapped = modesInfo.innerScrollCapped

// --- Settings: Screen Access section, forced back to 'denied' then flipped again to prove the
// Settings-panel Restart path (already-shipped) still works from a fresh permission read too. ---
writeFileSync(FORCE_FILE, 'denied')
for (const loc of [win.getByRole('tab', { name: /Privacy/i }), win.getByText(/^Privacy$/i)]) {
  if (await loc.count()) { await loc.first().click({ timeout: 8000 }).catch(() => {}); break }
}
await win.waitForTimeout(1300)
await win.evaluate(() => {
  const el = [...document.querySelectorAll('*')].find(
    (n) => n.children.length === 0 && /Needed to hear your calls|Needed so M.tis can answer/.test(n.textContent ?? '')
  )
  el?.scrollIntoView({ block: 'center' })
})
await win.waitForTimeout(300)
await win.screenshot({ path: `${OUT}/settings-permissions-needs-permission.png` })
let permText = await win.evaluate(() => document.body.innerText)
results.settingsHasWhyLine = /Needed (to hear your calls|so Métis can answer questions)/.test(permText)
results.settingsHasScreenSettingsDeepLink = /Open System Settings/.test(permText)

writeFileSync(FORCE_FILE, 'granted')
await win.waitForTimeout(1600)
await win.screenshot({ path: `${OUT}/settings-permissions-needs-restart.png` })
permText = await win.evaluate(() => document.body.innerText)
results.settingsDetectsRisingEdgeAndShowsRestart = /Restart Métis to finish enabling it\./.test(permText) && /Restart Métis/.test(permText)

console.log(JSON.stringify(results, null, 2))
if (!results.setupHasAllowMic) {
  console.log('note: setupHasAllowMic is false because this test environment already has Microphone TCC granted (not forceable like screen) — not a failure.')
}

await app.close()
try { rmSync(UDD, { recursive: true, force: true }) } catch {}
try { rmSync(`${UDD}-dev`, { recursive: true, force: true }) } catch {}
try { rmSync(FORCE_FILE, { force: true }) } catch {}

const pass =
  results.setupHasWhyLines &&
  results.setupHasScreenSettingsDeepLink &&
  results.setupContinueNotBlocked &&
  results.setupDetectsRisingEdgeAndShowsRestart &&
  results.modesAllBuiltinsVisibleText &&
  results.modesInnerListScrollCapped === false &&
  results.settingsHasWhyLine &&
  results.settingsHasScreenSettingsDeepLink &&
  results.settingsDetectsRisingEdgeAndShowsRestart

console.log(pass ? '\nPASS' : '\nFAIL')
process.exit(pass ? 0 : 1)

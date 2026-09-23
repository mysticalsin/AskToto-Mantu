// MQA-348 real Electron regression for the interval between a durable onboarding completion save and
// onboarding:exit. The opaque stage must keep owning the display even if a late hover-park IPC arrives.
import { _electron as electron } from 'playwright'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const executablePath = process.env.E2E_APP_EXECUTABLE && resolve(process.env.E2E_APP_EXECUTABLE)
if (!executablePath) throw new Error('Set E2E_APP_EXECUTABLE to the packaged Métis executable.')

const userDataDir = mkdtempSync(join(tmpdir(), 'metis-onboarding-handoff-'))
let app

async function nativeStage() {
  return app.evaluate(({ BrowserWindow, screen }) => {
    const window = BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed() && candidate.isVisible())
    if (!window) throw new Error('No visible onboarding window.')
    const bounds = window.getBounds()
    const displayBounds = screen.getDisplayMatching(bounds).bounds
    return { bounds, displayBounds, background: window.getBackgroundColor(), opacity: window.getOpacity() }
  })
}

function assertOpaqueFullDisplay(state, phase) {
  if (JSON.stringify(state.bounds) !== JSON.stringify(state.displayBounds) ||
      !['#05010a', '#ff05010a'].includes(state.background.toLowerCase()) ||
      state.opacity !== 1) {
    throw new Error(`${phase}: opaque onboarding window lost display ownership: ${JSON.stringify(state)}`)
  }
}

try {
  app = await electron.launch({
    executablePath,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
      ASKTOTO_USERDATA: userDataDir,
      ASKTOTO_LOCAL_KEYSTORE: '1'
    },
    timeout: 30_000
  })
  const page = await app.firstWindow({ timeout: 30_000 })
  await page.waitForFunction(() => typeof window.toto?.getSettings === 'function', undefined, { timeout: 15_000 })
  const first = await page.evaluate(() => window.toto.getSettings())
  if (first.onboardingDone) throw new Error('Disposable profile did not start in onboarding.')
  assertOpaqueFullDisplay(await nativeStage(), 'before completion save')

  // Deliberately do not send onboarding:exit. This is the exact asynchronous handoff state reached
  // by the final Ready action after settings:set resolves but before the old window is replaced.
  await page.evaluate(() => window.toto.setSettings({ onboardingDone: true, onboardingDoneAt: Date.now() }))
  await page.evaluate(() => window.toto.parkAfterHide(true))
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 300))
  assertOpaqueFullDisplay(await nativeStage(), 'after completion save and forced hover park')

  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed() && candidate.isVisible())
    if (!window) throw new Error('No visible onboarding window for late native clamp.')
    const bounds = window.getBounds()
    window.setBounds({ ...bounds, x: bounds.x + 40, width: bounds.width - 80 }, false)
  })
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 300))
  assertOpaqueFullDisplay(await nativeStage(), 'after completion save and late native clamp')
  if (process.env.E2E_SCREENSHOT_PATH) {
    await page.screenshot({ path: resolve(process.env.E2E_SCREENSHOT_PATH), animations: 'disabled' })
  }
  console.log('PASS: saved completion keeps the opaque onboarding window full display until replacement')
} finally {
  if (app) {
    const child = app.process()
    await Promise.race([app.close().catch(() => {}), new Promise((resolveDelay) => setTimeout(resolveDelay, 5_000))])
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
  }
  rmSync(userDataDir, { recursive: true, force: true })
}

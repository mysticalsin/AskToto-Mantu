// R2: measure the packaged Windows app. Same method as the macOS branch of measure-packaged.mjs (audit renderer-ready,
// settle, sample the owned tree), plus window appearance, idle CPU with the bar hidden, main-process stall and frame
// timing while an answer streams. The app runs on a throwaway profile. Bar states are set through the app's own
// renderer bridge over --remote-debugging-port, a Chromium switch no fuse covers; no fuse or app setting is changed
// in the package.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { connect, overlayTarget } from './lib/cdp.mjs'
import { allowNoSsoOnRunner } from './lib/managed-config.mjs'
import { makeCertificate, startMock, trustOnRunner } from './lib/stream-mock.mjs'
import { sampleWindows, startApp, watchWindow } from './lib/windows-host.mjs'
import { sampleIdleWindow, waitForRendererReady } from './measure-packaged.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const SLOW_FRAME_MS = 34

export function summariseStream({ gaps, taskSeconds, seconds, answerGrew }) {
  const problem = !answerGrew
    ? 'the answer text did not grow during the window'
    : !gaps.length || !(seconds > 0)
      ? 'no animation frame was seen while the answer streamed'
      : null
  if (problem) {
    const none = { notMeasured: problem }
    return { streamWorstFrameMs: none, streamSlowFrames: none, streamRendererBusyPercent: none }
  }
  return {
    streamWorstFrameMs: { value: Math.round(Math.max(...gaps)) },
    streamSlowFrames: { value: gaps.filter((gap) => gap > SLOW_FRAME_MS).length },
    streamRendererBusyPercent: { value: Math.round((100 * taskSeconds) / seconds) }
  }
}

/**
 * Idle figures count only on the screen they claim: the collapsed bar, or the hidden overlay. The sign-in wall,
 * onboarding and an open panel all cost something else.
 * @param {Record<string, any>} measurements
 */
export function refuseWrongScreen(measurements, surface, layout) {
  const expected =
    surface.layout === layout && /:bar:idle:/.test(surface.view) && (layout !== 'bar' || surface.ask === true)
  if (expected) return measurements
  const notMeasured = `the ${layout} screen was not showing after the window (view "${surface.view}", layout ${surface.layout})`
  return Object.fromEntries(Object.keys(measurements).map((key) => [key, { notMeasured }]))
}

const SURFACE_PROBE = `window.toto.getSettings().then((s) => ({
  view: document.querySelector('[data-surface-view]')?.getAttribute('data-surface-view') ?? '',
  ask: !!document.querySelector('[aria-label="Ask Métis anything"]'),
  layout: s.overlayLayout
}))`

/** The GitHub job summary table. */
export function summaryMarkdown({ platform, verdict, metrics }) {
  const cell = (value) =>
    String(value)
      .replace(/[\r\n]+/g, ' ')
      .replaceAll('|', '/')
  const rows = Object.entries(metrics).map(
    ([key, m]) =>
      `| ${key}${m.label ? ` (${cell(m.label)})` : ''} | ${cell(m.value ?? m.reason)} | ${m.budget.max} | ${m.status} |`
  )
  return [
    `### Packaged measurements (${platform}): ${verdict}`,
    '',
    '| Metric | Value | Budget | Status |',
    '|---|---|---|---|',
    ...rows,
    ''
  ].join('\n')
}

async function freePort() {
  const server = createServer()
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  return port
}

/** Start the app with the debugging port and hand the connected overlay page to `use`. */
async function withPage(exe, profile, use) {
  const port = await freePort()
  const app = startApp(exe, { profile, args: [`--remote-debugging-port=${port}`] })
  let page = null
  try {
    page = await connect(await overlayTarget(port))
    await page.until('!!window.toto && document.querySelector("#root")?.childElementCount > 0')
    return await use(page, app)
  } finally {
    page?.close()
    await app.stop()
  }
}

export async function setLayout(page, layout) {
  const applied = await page.evaluate(
    `window.toto.setSettings({ onboardingDone: true, overlayLayout: '${layout}' })` +
      '.then((s) => s.onboardingDone + " " + s.overlayLayout)'
  )
  if (applied !== `true ${layout}`) {
    const walled = await page.evaluate('window.toto.authStatus().then((s) => s.enforced)')
    throw new Error(
      walled
        ? "the app did not accept the runner's managed-config.json (sign-in wall still up), so no setting was saved"
        : `the app did not apply the ${layout} layout`
    )
  }
  await sleep(1000)
}

async function coldLaunch(exe, profile, timeoutMs = 90_000) {
  const auditLog = join(profile, 'logs', 'audit.log')
  const watch = await watchWindow(exe, timeoutMs / 1000)
  const spawnedAt = Date.now()
  const app = startApp(exe, { profile })
  try {
    const readyAt = await waitForRendererReady({
      deps: {
        now: () => Date.now(),
        sleep,
        readAudit: () => (existsSync(auditLog) ? readFileSync(auditLog, 'utf8') : '')
      },
      child: app,
      timeoutMs
    })
    const { windowAt, verdict } = await watch.result
    return {
      coldLaunchMs: typeof readyAt === 'string' ? { notMeasured: readyAt } : { value: readyAt - spawnedAt },
      windowVisibleMs:
        windowAt !== null && verdict === 'healthy'
          ? { value: windowAt - spawnedAt }
          : { notMeasured: `no product window appeared (${verdict})` }
    }
  } finally {
    watch.stop()
    await app.stop()
  }
}

function idleDeps(installRoot) {
  return {
    now: () => Date.now(),
    sleep,
    sample: (pid) => sampleWindows({ mainPid: pid, installRoot })
  }
}

// The renderer times a cheap call into the main process. A blocked main event loop shows up as a long round trip.
const stallProbe = (ms) => `(async () => {
  const end = performance.now() + ${ms}
  let worst = 0
  while (performance.now() < end) {
    const t = performance.now()
    await window.toto.getSettings()
    worst = Math.max(worst, performance.now() - t)
    await new Promise((r) => setTimeout(r, 50))
  }
  return Math.round(worst)
})()`

const FRAME_PROBE = `(() => {
  const w = (window.__frames = { gaps: [], last: performance.now(), on: true })
  const tick = (t) => {
    if (!w.on) return
    w.gaps.push(t - w.last)
    w.last = t
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
})()`

// The running window does not pick up settings written behind its back, so seeding and asking are two launches.
async function seedMockProvider(page, mockUrl) {
  await setLayout(page, 'bar')
  await page.evaluate(
    `window.toto.setSettings({ provider: 'custom', customBaseUrl: '${mockUrl}', providerModels: { custom: 'mock' } })` +
      ".then(() => window.toto.setApiKey('custom', 'test-key-for-mock')).then(() => 1)"
  )
  await page.until('window.toto.getSettings().then((s) => s.providerReady)')
  await sleep(1000)
}

async function streamedAnswer(page) {
  await sleep(3000)
  await page.evaluate(`document.querySelector('[aria-label="Ask Métis anything"]').focus()`)
  await page.send('Input.insertText', { text: 'Give me the plan with a table and code' })
  await sleep(200)
  const sentAt = Date.now()
  for (const type of ['keyDown', 'keyUp']) {
    const text = type === 'keyDown' ? '\r' : undefined
    await page.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text })
  }
  await page.until('document.body.innerText.includes("Here is a")', 30_000)
  const firstText = Date.now() - sentAt
  const taskSeconds = async () =>
    (await page.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration').value
  await page.send('Performance.enable')
  await page.evaluate(FRAME_PROBE)
  const from = Date.now()
  const answerLength = () => page.evaluate('document.body.innerText.length')
  const startLength = await answerLength()
  const before = await taskSeconds()
  await sleep(10_000)
  const after = await taskSeconds()
  const answerGrew = (await answerLength()) > startLength
  const gaps = await page.evaluate('((window.__frames.on = false), window.__frames.gaps)')
  return {
    streamFirstTextMs: { value: firstText },
    ...summariseStream({ gaps, taskSeconds: after - before, seconds: (Date.now() - from) / 1000, answerGrew })
  }
}

/** Every phase is independent: one that fails says why for its own metrics and the rest still run. */
export async function measureWindows({ exe, settleMs, windowMs, env = process.env }) {
  const installRoot = dirname(exe)
  const profile = mkdtempSync(join(tmpdir(), 'metis-measure-'))
  const results = {}
  const phase = async (keys, run) => {
    try {
      Object.assign(results, await run())
    } catch (error) {
      const notMeasured = String(error?.message ?? error).slice(0, 300)
      console.error(`[measure-windows] ${keys.join(', ')}: ${notMeasured}`)
      for (const key of keys) results[key] ??= { notMeasured }
    }
  }
  const idle = async (page, app, layout) => {
    await sleep(settleMs)
    const sampled = await sampleIdleWindow({
      deps: idleDeps(installRoot),
      child: app,
      windowMs,
      intervalMs: 5_000
    })
    return refuseWrongScreen(sampled, await page.evaluate(SURFACE_PROBE), layout)
  }
  let removeConfig = () => {}
  try {
    removeConfig = allowNoSsoOnRunner(env)
  } catch (error) {
    console.error(`[measure-windows] no managed-config.json was written, the sign-in wall stays up: ${error.message}`)
  }
  try {
    await phase(['coldLaunchMs', 'windowVisibleMs'], () => coldLaunch(exe, profile))
    await phase(['idleCpuPercent', 'residentMemoryBytes', 'helperProcessCount', 'mainStallMs'], async () => {
      await withPage(exe, profile, (page) => setLayout(page, 'bar'))
      return await withPage(exe, profile, async (page, app) => {
        Object.assign(results, await idle(page, app, 'bar'))
        return { mainStallMs: { value: await page.evaluate(stallProbe(15_000), 60_000) } }
      })
    })
    await phase(['hiddenIdleCpuPercent'], async () => {
      await withPage(exe, profile, (page) => setLayout(page, 'hide'))
      return await withPage(exe, profile, async (page, app) => {
        const hidden = await idle(page, app, 'hide')
        return { hiddenIdleCpuPercent: hidden.idleCpuPercent ?? hidden.residentMemoryBytes }
      })
    })
    const streamKeys = ['streamFirstTextMs', 'streamWorstFrameMs', 'streamSlowFrames', 'streamRendererBusyPercent']
    await phase(streamKeys, async () => {
      const certificate = makeCertificate(profile)
      const untrust = trustOnRunner(certificate, env)
      let mock = null
      try {
        mock = await startMock(certificate)
        await withPage(exe, profile, (page) => seedMockProvider(page, mock.url))
        return await withPage(exe, profile, (page) => streamedAnswer(page))
      } finally {
        mock?.close()
        untrust()
      }
    })
  } finally {
    removeConfig()
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
  }
  return results
}

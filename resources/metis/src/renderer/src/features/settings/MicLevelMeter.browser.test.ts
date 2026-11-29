import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import type { Browser, Page } from 'playwright'
import { build, type Rollup } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * C26 (HIG P1/P5) — Settings → Audio must not open the microphone just because the tab mounted. The meter opens
 * on mount only when access is already granted; a not-determined mic shows "Test Microphone" (the moment of
 * need), which asks, then meters; a denied mic shows the System Settings deep link and never asks.
 */
const HARNESS_ID = '\0mic-level-meter-harness'
const ADMISSION_ID = '\0mic-level-meter-admission'
const rendererSrc = resolve(__dirname, '../..')
const modulePath = (path: string): string => JSON.stringify(resolve(rendererSrc, path).replace(/\\/g, '/'))

const HARNESS = `
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MicLevelMeter } from ${modulePath('features/settings/MicLevelMeter.tsx')}

const state = window.__micState
window.toto = {
  getPermissions: async () => {
    state.reads += 1
    return { microphone: state.microphone, screenRecording: 'granted' }
  },
  requestPermissionsUpfront: async (kind) => {
    state.requests.push(kind ?? null)
    if (state.microphone === 'unknown') state.microphone = state.answer
    return { microphone: state.microphone, screenRecording: 'granted' }
  },
  // C32: the denied row opens the pane through the guided-helper channel (main opens the pane only on macOS).
  openPermissionHelper: async (kind) => {
    state.opened.push(kind)
    return false
  },
  openPermissionSettings: async (kind) => {
    state.opened.push(kind)
  }
}
const root = createRoot(document.getElementById('root'))
root.render(createElement(MicLevelMeter, { deviceId: '', onPermissionGranted: () => { state.granted += 1 } }))
window.__unmountMeter = () => root.unmount()
window.__rerenderMeter = (permissionNonce) => root.render(createElement(MicLevelMeter, { deviceId: '', permissionNonce, onPermissionGranted: () => { state.granted += 1 } }))
`

// The real admission asks main for a lease before getUserMedia; here every open is recorded and served by a
// silent WebAudio stream, so the test sees exactly when the meter opens the microphone.
const ADMISSION_MODULE = `
// The predicates are the real ones: the stub only replaces the lease.
export { isAdmissionRefusal, isHeldByAnotherLease, isTransientAdmissionFailure, isTransientLeaseEnd } from ${modulePath('lib/input-mic-admission.ts')}
export async function acquireInteractiveMic(constraints, purpose, source) {
  const state = window.__micState
  state.opens.push(source)
  if (state.refuse > 0) {
    state.refuse -= 1
    const refusal = state.refusal ?? {}
    const message = refusal.message ?? 'Microphone admission denied: busy'
    // A name makes it a getUserMedia failure; otherwise it is one of the admission's own errors, with its cause.
    if (refusal.name) throw new DOMException(message, refusal.name)
    throw new Error(message, { cause: refusal.cause })
  }
  const ctx = new AudioContext()
  const stream = ctx.createMediaStreamDestination().stream
  return {
    stream,
    admission: (() => {
      const cleanups = []
      let released = false
      return {
        sessionId: 'test',
        revoked: false,
        onRevoke: (cleanup) => { cleanups.push(cleanup); state.revokers.push(cleanup); return () => {} },
        // Like the real release: runs this admission's cleanups once, so a revoke callback that releases
        // inside itself is re-entered exactly as it is in the app.
        release: async () => {
          if (released) return
          released = true
          state.releases += 1
          for (const cleanup of cleanups) cleanup()
        }
      }
    })(),
    stopMedia: () => stream.getTracks().forEach((t) => t.stop())
  }
}
// The real subscription is driven by the real lease map; here the test ends the other lease by hand.
export function onInteractiveLeaseEnded(listener) {
  const state = window.__micState
  state.leaseEnds.push(listener)
  return () => {
    const at = state.leaseEnds.indexOf(listener)
    if (at >= 0) state.leaseEnds.splice(at, 1)
  }
}
`

async function bundleHarness(): Promise<string> {
  const rendererRoot = resolve(rendererSrc, '..')
  const output = (await build({
    root: rendererRoot,
    configFile: false,
    logLevel: 'silent',
    define: { __METIS_FEEDBACK_EMAIL__: '""', __METIS_QA_IDENTITY__: 'false' },
    resolve: { alias: { '@': rendererSrc, '@shared': resolve(rendererRoot, '../shared') } },
    plugins: [
      react(),
      {
        name: 'mic-level-meter-harness',
        enforce: 'pre',
        resolveId: (id: string, importer?: string) => {
          if (id === HARNESS_ID || id === ADMISSION_ID) return id
          if (id === '../../lib/input-mic-admission' && importer?.endsWith('/MicLevelMeter.tsx')) return ADMISSION_ID
          return null
        },
        load: (id: string) => (id === HARNESS_ID ? HARNESS : id === ADMISSION_ID ? ADMISSION_MODULE : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rollupOptions: { input: HARNESS_ID, output: { format: 'iife', inlineDynamicImports: true } }
    }
  })) as Rollup.RollupOutput | Rollup.RollupOutput[]
  return (Array.isArray(output) ? output : [output])
    .flatMap((result) => result.output)
    .filter((file): file is Rollup.OutputChunk => file.type === 'chunk')
    .map((chunk) => chunk.code)
    .join('\n')
}

type MicStatus = 'granted' | 'denied' | 'unknown'
type MicState = {
  microphone: MicStatus
  answer: MicStatus
  reads: number
  requests: (string | null)[]
  opened: string[]
  opens: string[]
  releases: number
  granted: number
  revokers: Array<(reason?: string) => void>
  leaseEnds: Array<(reason?: string) => void>
  refuse: number
  refusal: { message?: string; cause?: string; name?: string } | null
}

declare global {
  interface Window {
    __micState: MicState
    __unmountMeter?: () => void
    __rerenderMeter?: (permissionNonce: number) => void
  }
}

describe('C26 — MicLevelMeter opens the microphone only at the moment of need', () => {
  let browser: Browser
  let page: Page
  let bundle: string

  beforeAll(async () => {
    bundle = await bundleHarness()
    const { chromium } = await import('playwright')
    browser = await chromium.launch({ headless: true })
  }, 120_000)

  beforeEach(async () => {
    page = await browser.newPage()
  })

  afterEach(async () => {
    await page?.evaluate(() => window.__unmountMeter?.()).catch(() => undefined)
    await page?.close()
  })

  afterAll(async () => {
    await browser?.close()
  })

  async function mount(
    microphone: MicStatus,
    answer: MicStatus = 'granted',
    refuse = 0,
    refusal: MicState['refusal'] = null,
    platform = 'MacIntel'
  ): Promise<void> {
    await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>')
    // Pin a non-Windows platform: the Windows branch is covered by the pure micMeterMode table.
    await page.evaluate(
      ({ mic, ans, refuse: refusals, refusal: refused, platform: host }) => {
        Object.defineProperty(navigator, 'platform', { get: () => host })
        window.__micState = {
          microphone: mic,
          answer: ans,
          reads: 0,
          requests: [],
          opened: [],
          opens: [],
          releases: 0,
          granted: 0,
          revokers: [],
          leaseEnds: [],
          refuse: refusals,
          refusal: refused
        }
      },
      { mic: microphone, ans: answer, refuse, refusal, platform }
    )
    await page.addScriptTag({ content: bundle })
    await page.waitForFunction(() => window.__micState.reads > 0)
  }

  // No stylesheet in this harness, so the meter has no height: wait for it to be attached, never visible.
  // The revoke callbacks are functions and cannot cross the evaluate boundary, so the snapshot leaves them out.
  const state = (): Promise<MicState> =>
    page.evaluate(() =>
      structuredClone({
        ...window.__micState,
        revokers: [] as Array<(reason?: string) => void>,
        leaseEnds: [] as Array<(reason?: string) => void>
      })
    )

  // A refusal the meter must treat as final: no hint, no restart, and no lease-end subscription, so a later
  // lease end with no reason (the next voice turn after an unlock or a wake) cannot reopen the microphone.
  async function staysOffAfter(refusal: MicState['refusal']): Promise<void> {
    await mount('granted', 'granted', 1, refusal)
    await page.waitForFunction(() => window.__micState.opens.length === 1)
    // Long enough for the 800 ms restart the meter must not schedule.
    await page
      .waitForFunction(() => window.__micState.opens.length >= 2, undefined, { timeout: 2_500 })
      .catch(() => undefined)
    await page.evaluate(() => {
      for (const ended of [...window.__micState.leaseEnds]) ended()
    })
    await page
      .waitForFunction(() => window.__micState.opens.length >= 2, undefined, { timeout: 2_500 })
      .catch(() => undefined)
    const s = await state()
    expect(s.opens).toEqual(['application-probe'])
    expect(await page.evaluate(() => window.__micState.leaseEnds.length)).toBe(0)
    expect(await page.getByRole('meter', { name: 'Microphone input level' }).count()).toBe(1)
  }

  it('not determined: shows Test Microphone and never opens or asks on mount', async () => {
    await mount('unknown')
    await page.getByRole('button', { name: 'Test Microphone' }).waitFor()
    // Several permission polls later, still nothing opened and nothing asked.
    await page.waitForFunction(() => window.__micState.reads >= 2, undefined, { timeout: 5_000 })
    expect(await state()).toMatchObject({ opens: [], requests: [], opened: [] })
    expect(await page.getByRole('meter').count()).toBe(0)
  })

  it('Test Microphone asks exactly once for the microphone, then the meter opens', async () => {
    await mount('unknown', 'granted')
    await page.getByRole('button', { name: 'Test Microphone' }).click()
    await page.getByRole('meter', { name: 'Microphone input level' }).waitFor({ state: 'attached' })
    await page.waitForFunction(() => window.__micState.opens.length === 1)
    const s = await state()
    expect(s.requests).toEqual(['microphone'])
    expect(s.opens).toEqual(['application-probe'])
    expect(s.granted).toBe(1)
    expect(await page.getByRole('button', { name: 'Test Microphone' }).count()).toBe(0)
  })

  it('a test the person declines opens nothing and turns into the System Settings deep link', async () => {
    await mount('unknown', 'denied')
    await page.getByRole('button', { name: 'Test Microphone' }).click()
    await page.getByRole('button', { name: /Open (System )?Settings/ }).waitFor()
    const s = await state()
    expect(s.requests).toEqual(['microphone'])
    expect(s.opens).toEqual([])
    expect(s.granted).toBe(0)
  })

  it('granted: the meter opens on mount without asking', async () => {
    await mount('granted')
    await page.getByRole('meter', { name: 'Microphone input level' }).waitFor({ state: 'attached' })
    await page.waitForFunction(() => window.__micState.opens.length === 1)
    expect((await state()).requests).toEqual([])
    expect(await page.getByRole('button', { name: 'Test Microphone' }).count()).toBe(0)
  })

  it('denied: no open, no prompt, and the deep link opens the Microphone privacy pane', async () => {
    await mount('denied')
    await page.getByRole('button', { name: /Open (System )?Settings/ }).click()
    await page.waitForFunction(() => window.__micState.opened.length === 1)
    expect(await state()).toMatchObject({ opens: [], requests: [], opened: ['microphone'] })
  })

  it('denied on Linux shows the missing settings page and does not offer to open one', async () => {
    await mount('denied', 'granted', 0, null, 'Linux x86_64')
    await page.getByText('There is no settings page for this on this computer.').waitFor()
    expect(await page.getByRole('button', { name: /Open (System )?Settings/ }).count()).toBe(0)
    expect(await state()).toMatchObject({ opens: [], requests: [], opened: [] })
  })

  it('a grant made in System Settings is picked up when Métis becomes active again', async () => {
    await mount('denied')
    await page.getByRole('button', { name: /Open (System )?Settings/ }).waitFor()
    await page.evaluate(() => {
      window.__micState.microphone = 'granted'
      window.dispatchEvent(new Event('focus'))
    })
    await page.getByRole('meter', { name: 'Microphone input level' }).waitFor({ state: 'attached' })
    await page.waitForFunction(() => window.__micState.opens.length === 1)
    expect((await state()).requests).toEqual([])
  })

  it('comes back after its lease ends under it (a voice turn took the mic, or a device changed)', async () => {
    await mount('granted')
    await page.getByRole('meter', { name: 'Microphone input level' }).waitFor({ state: 'attached' })
    await page.waitForFunction(() => window.__micState.opens.length === 1 && window.__micState.revokers.length === 1)
    // The stale level must not survive the loss: set one, end the lease, read the bar back in the same task.
    const widthAfterLoss = await page.evaluate(() => {
      const bar = document.querySelector('[role="meter"] > div') as HTMLDivElement
      bar.style.width = '55%'
      for (const revoke of window.__micState.revokers) revoke()
      return bar.style.width
    })
    expect(widthAfterLoss).toBe('')
    await page
      .waitForFunction(() => window.__micState.opens.length >= 2, undefined, { timeout: 5_000 })
      .catch(() => undefined)
    const s = await state()
    expect(s.opens).toEqual(['application-probe', 'application-probe'])
    expect(s.releases).toBeGreaterThanOrEqual(1)
    expect(await page.getByRole('meter', { name: 'Microphone input level' }).count()).toBe(1)
  })

  it('stays off after main ends its lease for a hard stop, such as a locked screen', async () => {
    await mount('granted')
    await page.getByRole('meter', { name: 'Microphone input level' }).waitFor({ state: 'attached' })
    await page.waitForFunction(() => window.__micState.opens.length === 1 && window.__micState.revokers.length === 1)
    const widthAfterLoss = await page.evaluate(() => {
      const bar = document.querySelector('[role="meter"] > div') as HTMLDivElement
      bar.style.width = '55%'
      for (const revoke of window.__micState.revokers) revoke('screen-locked')
      return bar.style.width
    })
    expect(widthAfterLoss).toBe('')
    // Long enough for the 800 ms restart the meter must not schedule.
    await page
      .waitForFunction(() => window.__micState.opens.length >= 2, undefined, { timeout: 2_500 })
      .catch(() => undefined)
    const s = await state()
    expect(s.opens).toEqual(['application-probe'])
    expect(s.releases).toBe(1)
    expect(await page.getByRole('meter', { name: 'Microphone input level' }).count()).toBe(1)
  })

  it('comes back after a voice turn preempts its lease', async () => {
    await mount('granted')
    await page.getByRole('meter', { name: 'Microphone input level' }).waitFor({ state: 'attached' })
    await page.waitForFunction(() => window.__micState.opens.length === 1 && window.__micState.revokers.length === 1)
    await page.evaluate(() => {
      for (const revoke of window.__micState.revokers) revoke('arbitration-preempted')
    })
    await page
      .waitForFunction(() => window.__micState.opens.length >= 2, undefined, { timeout: 5_000 })
      .catch(() => undefined)
    expect((await state()).opens).toEqual(['application-probe', 'application-probe'])
  })

  it('waits quietly while another lease holds the microphone, then comes back when that lease ends', async () => {
    await mount('granted', 'granted', 1)
    // Long enough for the 800 ms restart the meter must not schedule on its own.
    await page
      .waitForFunction(() => window.__micState.opens.length >= 2, undefined, { timeout: 2_500 })
      .catch(() => undefined)
    expect(await page.getByRole('meter', { name: 'Microphone input level' }).count()).toBe(1)
    expect((await state()).opens).toEqual(['application-probe'])
    expect(await page.evaluate(() => window.__micState.leaseEnds.length)).toBe(1)
    await page.evaluate(() => {
      for (const ended of [...window.__micState.leaseEnds]) ended()
    })
    await page
      .waitForFunction(() => window.__micState.opens.length >= 2, undefined, { timeout: 5_000 })
      .catch(() => undefined)
    const s = await state()
    expect(s.opens).toEqual(['application-probe', 'application-probe'])
    expect(s.requests).toEqual([])
    expect(await page.evaluate(() => window.__micState.leaseEnds.length)).toBe(0)
    expect(await page.getByRole('meter', { name: 'Microphone input level' }).count()).toBe(1)
  })

  it('a voice turn longer than the restart pause: one busy restart, no hint, back when the turn ends', async () => {
    await mount('granted')
    await page.getByRole('meter', { name: 'Microphone input level' }).waitFor({ state: 'attached' })
    await page.waitForFunction(() => window.__micState.opens.length === 1 && window.__micState.revokers.length === 1)
    await page.evaluate(() => {
      window.__micState.refuse = 1
      for (const revoke of window.__micState.revokers) revoke('arbitration-preempted')
    })
    await page
      .waitForFunction(() => window.__micState.opens.length >= 3, undefined, { timeout: 2_500 })
      .catch(() => undefined)
    expect(await page.getByRole('meter', { name: 'Microphone input level' }).count()).toBe(1)
    expect((await state()).opens).toEqual(['application-probe', 'application-probe'])
    expect(await page.evaluate(() => window.__micState.leaseEnds.length)).toBe(1)
    await page.evaluate(() => {
      for (const ended of [...window.__micState.leaseEnds]) ended()
    })
    await page
      .waitForFunction(() => window.__micState.opens.length >= 3, undefined, { timeout: 5_000 })
      .catch(() => undefined)
    expect((await state()).opens).toEqual(['application-probe', 'application-probe', 'application-probe'])
    expect(await page.getByRole('meter', { name: 'Microphone input level' }).count()).toBe(1)
  })

  it('stays off when the lease that held the microphone ended for a hard stop', async () => {
    await mount('granted', 'granted', 1)
    await page
      .waitForFunction(() => window.__micState.leaseEnds.length === 1, undefined, { timeout: 2_500 })
      .catch(() => undefined)
    expect(await page.getByRole('meter', { name: 'Microphone input level' }).count()).toBe(1)
    await page.evaluate(() => {
      for (const ended of [...window.__micState.leaseEnds]) ended('screen-locked')
    })
    await page
      .waitForFunction(() => window.__micState.opens.length >= 2, undefined, { timeout: 2_500 })
      .catch(() => undefined)
    const s = await state()
    expect(s.opens).toEqual(['application-probe'])
    expect(await page.evaluate(() => window.__micState.leaseEnds.length)).toBe(0)
    expect(await page.getByRole('meter', { name: 'Microphone input level' }).count()).toBe(1)
  })

  it('never comes back after its own lease was hard-stopped while the stream was starting', async () => {
    await staysOffAfter({ message: 'Microphone admission ended during capture startup.', cause: 'screen-locked' })
  })

  it('never comes back after its own lease was hard-stopped while the capture was being confirmed', async () => {
    await staysOffAfter({ message: 'Microphone capture could not be confirmed by main.', cause: 'system-suspend' })
  })

  it('stays off after a window-hidden refusal until a device is picked or the tab is left', async () => {
    await staysOffAfter({ message: 'Microphone admission denied: window_hidden' })
  })

  it('stays off when admission is unavailable for this window', async () => {
    await staysOffAfter({ message: 'Microphone admission is unavailable for this window.' })
  })

  it('a quiet refusal clears the hint an earlier run left', async () => {
    await mount('granted', 'granted', 1, { message: 'Requested device not found', name: 'NotFoundError' })
    await page.waitForFunction(() => window.__micState.opens.length === 1)
    await page
      .getByText('No microphone was found. Connect one and try again.')
      .waitFor({ state: 'attached' })
    await page.evaluate(() => {
      window.__micState.refuse = 1
      window.__micState.refusal = null
      window.__rerenderMeter?.(1)
    })
    await page.waitForFunction(() => window.__micState.opens.length === 2)
    await page
      .getByRole('meter', { name: 'Microphone input level' })
      .waitFor({ state: 'attached', timeout: 2_500 })
      .catch(() => undefined)
    expect(await page.getByRole('meter', { name: 'Microphone input level' }).count()).toBe(1)
    expect(await page.getByText('No microphone was found. Connect one and try again.').count()).toBe(0)
    expect(await page.evaluate(() => window.__micState.leaseEnds.length)).toBe(1)
  })

  it('a quiet refusal after a re-run leaves the bar dark, not frozen at the last level', async () => {
    await mount('granted')
    await page.getByRole('meter', { name: 'Microphone input level' }).waitFor({ state: 'attached' })
    await page.waitForFunction(() => window.__micState.opens.length === 1 && window.__micState.revokers.length === 1)
    await page.evaluate(() => {
      const bar = document.querySelector('[role="meter"] > div') as HTMLDivElement
      bar.style.width = '55%'
      window.__micState.refuse = 1
      window.__rerenderMeter?.(1)
    })
    // The re-render is scheduled, not synchronous: the second open is refused, and nothing ticks after it.
    await page.waitForFunction(() => window.__micState.opens.length === 2)
    const widthAfterRefusal = await page.evaluate(
      () => (document.querySelector('[role="meter"] > div') as HTMLDivElement).style.width
    )
    expect(widthAfterRefusal).toBe('')
    expect(await page.getByRole('meter', { name: 'Microphone input level' }).count()).toBe(1)
    expect((await state()).releases).toBe(1)
  })
})

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import type { Browser, Page } from 'playwright'
import { build, type Rollup } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * The connect card follows a consent that main is still running after Settings was closed and reopened: a status
 * view that reports the wait disables Connect, is read again after a pause, and the chain stops with the flag.
 */
const HARNESS_ID = '\0m365-connect-section-harness'
const rendererSrc = resolve(__dirname, '../..')
const modulePath = (path: string): string => JSON.stringify(resolve(rendererSrc, path).replace(/\\/g, '/'))

const HARNESS = `
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { M365ConnectSection } from ${modulePath('features/settings/M365ConnectSection.tsx')}

const state = window.__m365State
// A fresh object per reply, as the IPC bridge delivers: the card re-arms its read on every new view object.
const view = () => ({ ...(state.replies.length > 1 ? state.replies.shift() : state.replies[0]) })
window.toto = {
  m365: {
    status: async () => {
      state.reads += 1
      return { ok: true, view: view() }
    },
    connect: async () => {
      state.connects += 1
      return { ok: true, view: view() }
    },
    disconnect: async () => ({ ok: true, view: { status: 'not_connected', grantedScopes: [] } }),
    adminConsentUrl: async () => ({ ok: false, error: 'unavailable' })
  }
}
const root = createRoot(document.getElementById('root'))
root.render(createElement(M365ConnectSection))
window.__unmountM365 = () => root.unmount()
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
        name: 'm365-connect-section-harness',
        enforce: 'pre',
        resolveId: (id: string) => (id === HARNESS_ID ? id : null),
        load: (id: string) => (id === HARNESS_ID ? HARNESS : null)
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

type Reply = Record<string, unknown>
type M365State = { replies: Reply[]; reads: number; connects: number }

declare global {
  interface Window {
    __m365State: M365State
    __unmountM365?: () => void
  }
}

const RUNNING: Reply = { status: 'not_connected', grantedScopes: [], connecting: true }
const CONNECTED: Reply = { status: 'connected', grantedScopes: ['User.Read', 'Mail.Read'] }

describe('M365ConnectSection follows a consent running in main', () => {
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
    await page?.evaluate(() => window.__unmountM365?.()).catch(() => undefined)
    await page?.close()
  })

  afterAll(async () => {
    await browser?.close()
  })

  async function mount(replies: Reply[]): Promise<void> {
    await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>')
    await page.evaluate((r) => {
      window.__m365State = { replies: r, reads: 0, connects: 0 }
    }, replies)
    await page.addScriptTag({ content: bundle })
    await page.waitForFunction(() => window.__m365State.reads > 0)
    // The first reply is rendered after the read resolves.
    await page.waitForTimeout(100)
  }

  const state = (): Promise<M365State> => page.evaluate(() => structuredClone(window.__m365State))
  // The two labels of the one Connect button.
  const connectButton = () => page.locator('button', { hasText: /^(Connect|Waiting for)/ })

  it('a reopened card shows the running consent as waiting and follows it to the end', async () => {
    await mount([RUNNING, RUNNING, CONNECTED])
    expect(await connectButton().isDisabled()).toBe(true)
    expect(await connectButton().textContent()).toMatch(/^Waiting for/)
    await page.waitForFunction(() => window.__m365State.reads >= 3, undefined, { timeout: 10_000 })
    await expect.poll(() => page.locator('button', { hasText: 'Disconnect' }).count(), { timeout: 5_000 }).toBe(1)
    expect(await page.locator('text=Allowed: User.Read, Mail.Read').count()).toBe(1)
    expect((await state()).connects).toBe(0)
    // The chain stopped at the first reply without the flag.
    await page.waitForTimeout(2_500)
    expect((await state()).reads).toBe(3)
  })

  it('unmount stops the follow-up reads', async () => {
    await mount([RUNNING])
    await page.waitForTimeout(2_600)
    expect((await state()).reads).toBeGreaterThanOrEqual(2)
    await page.evaluate(() => window.__unmountM365?.())
    const after = (await state()).reads
    await page.waitForTimeout(2_600)
    expect((await state()).reads).toBe(after)
  })

  it('a card with no running consent reads once and offers Connect', async () => {
    await mount([{ status: 'not_connected', grantedScopes: [] }])
    expect(await connectButton().isEnabled()).toBe(true)
    await page.waitForTimeout(2_600)
    expect((await state()).reads).toBe(1)
  })
})

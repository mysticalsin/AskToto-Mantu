/**
 * METIS-SIMPLE-02. Mounts AgendaView in Chromium with a stand-in calendar.
 * A not-configured sign-in must show the shortened sentence. The disclosure must be on screen.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import type { Browser, Page } from 'playwright'
import { build, type Rollup } from 'vite'
import react from '@vitejs/plugin-react'

const HARNESS_ID = '\0agenda-view-harness'
const rendererSrc = resolve(__dirname, '..')
const modulePath = (path: string): string => JSON.stringify(resolve(rendererSrc, path).replace(/\\/g, '/'))

const READ_ONLY_DISCLOSURE = 'Read-only. Métis never changes your calendar.'
const NOT_CONFIGURED = 'This needs your org\u2019s Microsoft sign-in configured first.'

const HARNESS = `
import { createElement } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { AgendaView } from ${modulePath('components/AgendaView.tsx')}

const calls = { calendar: 0, signIn: 0 }
window.toto = {
  getSettings: async () => {
    const mode = window.__agendaMode
    if (mode === 'reject') throw new Error('settings unavailable')
    return mode ?? { microsoftAuth: 'signedOut' }
  },
  calendarToday: async () => {
    calls.calendar += 1
    return { ok: false, needsConsent: true }
  },
  signIn: async () => {
    calls.signIn += 1
    return { ok: false, configured: false }
  }
}
window.__agenda = { inspect: () => ({ calendar: calls.calendar, signIn: calls.signIn }) }
flushSync(() => createRoot(document.getElementById('root')).render(createElement(AgendaView)))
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
        name: 'agenda-view-harness',
        resolveId: (id) => (id === HARNESS_ID ? id : null),
        load: (id) => (id === HARNESS_ID ? HARNESS : null)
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

declare global {
  interface Window {
    __agenda: { inspect(): { calendar: number; signIn: number } }
    __agendaMode?: { microsoftAuth: 'signedOut' | 'skipped' | 'signedIn' } | 'reject'
  }
}

describe('AgendaView not-configured consent (METIS-SIMPLE-02)', () => {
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
    page.on('pageerror', (error) => {
      throw error
    })
  })

  afterEach(async () => {
    await page?.close()
  })

  afterAll(async () => {
    const { closeChromium } = await import('../../../test-helpers/launch-chromium')
    await closeChromium(browser)
  })

  async function mount(mode?: Window['__agendaMode']): Promise<void> {
    await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>')
    if (mode) await page.evaluate((next) => (window.__agendaMode = next), mode)
    await page.addScriptTag({ content: bundle })
  }

  it('renders the shorter read-only disclosure', async () => {
    await mount()
    const connect = page.getByRole('button', { name: 'Connect Outlook calendar', exact: true })
    await connect.waitFor()
    await page.getByText(READ_ONLY_DISCLOSURE, { exact: true }).waitFor({ timeout: 1000 })
  })

  it('shows feedback when the connect click finds Microsoft sign-in is not configured', async () => {
    await mount()
    const connect = page.getByRole('button', { name: 'Connect Outlook calendar', exact: true })
    await connect.waitFor()
    await connect.click()
    await page.getByText(NOT_CONFIGURED, { exact: true }).waitFor({ timeout: 1000 })
    expect(await connect.count()).toBe(0)
    const calls = await page.evaluate(() => window.__agenda.inspect())
    expect(calls.signIn).toBe(1)
    expect(calls.calendar).toBe(1)
  })

  it('shows the enable line and does not read the calendar when sign-in was skipped', async () => {
    await mount({ microsoftAuth: 'skipped' })
    await page.getByText('Sign in to enable', { exact: true }).waitFor({ timeout: 1000 })
    expect(await page.getByRole('button', { name: 'Connect Outlook calendar', exact: true }).count()).toBe(0)
    expect((await page.evaluate(() => window.__agenda.inspect())).calendar).toBe(0)
  })

  it('still offers Connect when settings cannot be read', async () => {
    await mount('reject')
    const connect = page.getByRole('button', { name: 'Connect Outlook calendar', exact: true })
    await connect.waitFor()
    await page.getByText(READ_ONLY_DISCLOSURE, { exact: true }).waitFor({ timeout: 1000 })
    expect((await page.evaluate(() => window.__agenda.inspect())).calendar).toBe(1)
  })
})

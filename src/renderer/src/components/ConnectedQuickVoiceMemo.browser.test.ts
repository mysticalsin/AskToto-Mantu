/**
 * The quick voice memo button in a real Chromium DOM, with a stand-in recorder: after Stop it says it is transcribing
 * until the memo is written, not only until the words are read.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import type { Browser, Page } from 'playwright'
import { build, type Rollup } from 'vite'
import react from '@vitejs/plugin-react'

const HARNESS_ID = '\0voice-memo-harness'
const rendererSrc = resolve(__dirname, '..')
const modulePath = (path: string): string => JSON.stringify(resolve(rendererSrc, path).replace(/\\/g, '/'))
const HARNESS = `
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { ConnectedQuickVoiceMemo } from ${modulePath('components/ConnectedQuickVoiceMemo.tsx')}

window.toto = {
  meetingWorkflows: { createVoiceMemo: () => new Promise((resolve) => { window.__written = resolve }) }
}
createRoot(document.getElementById('root')).render(createElement(ConnectedQuickVoiceMemo))
`
const RECORDER = `
export const createBarSpeakToWriteController = (options) => {
  let state = 'idle'
  const set = (next) => { state = next; options.onStateChange(next) }
  return {
    start: async () => set('listening'),
    stop: () => {
      set('transcribing')
      return new Promise((resolve) => { window.__heard = (text) => { set('idle'); resolve(text) } })
    },
    getState: () => state,
    dispose: () => {}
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
        name: 'voice-memo-harness',
        enforce: 'pre',
        resolveId: (id: string) => (id === HARNESS_ID ? id : null),
        load: (id: string) =>
          id === HARNESS_ID ? HARNESS : /lib[\\/]bar-speak-to-write\.ts$/.test(id) ? RECORDER : null
      }
    ],
    build: {
      write: false,
      minify: false,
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
    __heard: (text: string) => void
    __written: (memo: unknown) => void
  }
}

describe('quick voice memo after Stop', () => {
  let browser: Browser
  let page: Page

  beforeAll(async () => {
    const js = await bundleHarness()
    const { chromium } = await import('playwright')
    browser = await chromium.launch({ headless: true })
    page = await browser.newPage()
    await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>')
    await page.addScriptTag({ content: js })
  }, 120_000)

  afterAll(async () => {
    await browser?.close()
  })

  it('says Transcribing until the memo is written', async () => {
    const working = page.getByRole('status').filter({ hasText: 'Transcribing…' })
    await page.getByRole('button', { name: 'Quick voice memo' }).click()
    await page.getByRole('button', { name: /Stop voice memo/ }).click()
    await working.waitFor()
    await page.evaluate(() => window.__heard('Call the supplier on Monday.'))
    await page.waitForFunction(() => typeof window.__written === 'function')
    expect(await working.count()).toBe(1)
    await page.evaluate(() => window.__written({ id: 'memo' }))
    await page.getByRole('button', { name: 'Voice memo saved' }).waitFor()
  })
})

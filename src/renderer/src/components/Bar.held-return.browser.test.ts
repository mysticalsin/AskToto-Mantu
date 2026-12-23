/**
 * The Ask bar's Return in a real Chromium DOM: Return auto-repeat and the synthetic event's `repeat` flag are browser
 * behaviour, so the real Bar is driven in a real DOM.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import type { Browser, Page } from 'playwright'
import { build, type Rollup } from 'vite'
import react from '@vitejs/plugin-react'

const HARNESS_ID = '\0bar-held-return-harness'
const rendererSrc = resolve(__dirname, '..')
const modulePath = (path: string): string => JSON.stringify(resolve(rendererSrc, path).replace(/\\/g, '/'))

const HARNESS = `
import { createElement, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { Bar } from ${modulePath('components/Bar.tsx')}

const log = []
const noop = () => {}
function Host() {
  const [value, setValue] = useState('')
  // The same contract as App.submit: read the box, send it, clear it in the same event. A blank
  // submit is the "look at my screen" command, so each '' entry here stands for a screen capture.
  const onSubmit = () => { log.push(value); setValue('') }
  return createElement(Bar, {
    value, onChange: setValue, onSubmit, onStop: noop, busy: false, listening: false, onToggleListen: noop,
    paused: false, onTogglePause: noop, onCapture: noop, capturing: false, onSettings: noop, onHistory: noop,
    onMinimize: noop, stealth: true, onToggleStealth: noop, startedAt: 0, panelOpen: false, onTogglePanel: noop,
    canTogglePanel: false, focusSignal: 0, mode: 'general', onSetMode: noop
  })
}
flushSync(() => createRoot(document.getElementById('root')).render(createElement(Host)))
window.__bar = {
  log: () => [...log],
  key: (repeat) => {
    const input = document.querySelector('#root input')
    input.focus()
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, repeat }))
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
    worker: { format: 'es' }, // as in electron.vite.config.ts; the code highlighter runs in a worker
    resolve: {
      alias: {
        '@': rendererSrc,
        '@shared': resolve(rendererRoot, '../shared'),
        '@settings-tabs': resolve(rendererSrc, 'features/settings/settings-tabs-lazy.tsx')
      }
    },
    plugins: [
      react(),
      {
        name: 'bar-held-return-harness',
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

declare global {
  interface Window {
    __bar: { log(): string[]; key(repeat: boolean): void }
  }
}

describe('Ask bar Return (held key)', () => {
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
    await page.setContent(
      '<!doctype html><html><body><div id="root" style="width:880px"></div><script>window.toto = {}</script></body></html>'
    )
    await page.addScriptTag({ content: bundle })
    await page.locator('#root input').waitFor()
  })

  afterEach(async () => {
    await page?.close()
  })

  afterAll(async () => {
    await browser?.close()
  })

  const log = (): Promise<string[]> => page.evaluate(() => window.__bar.log())
  const key = (repeat: boolean): Promise<void> => page.evaluate((r) => window.__bar.key(r), repeat)

  it('a held Return submits the typed question once; a fresh press on the empty box is still the screen ask', async () => {
    await page.locator('#root input').click()
    await page.keyboard.type('what changed?')
    await page.keyboard.down('Enter')
    // A second down while the key is held arrives as a keydown with repeat set, as the OS auto-repeat does.
    await page.keyboard.down('Enter')
    await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
    expect(await log()).toEqual(['what changed?'])
    expect(await page.locator('#root input').inputValue()).toBe('')
    await page.keyboard.press('Enter')
    expect(await log()).toEqual(['what changed?', ''])
  })

  it('the synthetic keydown carries the repeat flag: a repeating Enter never submits, a fresh one submits once', async () => {
    await key(true)
    expect(await log()).toEqual([])
    await key(false)
    expect(await log()).toEqual([''])
    await key(true)
    expect(await log()).toEqual([''])
  })
})

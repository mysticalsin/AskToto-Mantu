/**
 * The popover's Escape ownership, initial focus and focus stability across parent renders are browser behaviour,
 * proven against the real component in Chromium.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import type { Browser, Page } from 'playwright'
import { build, type Rollup } from 'vite'
import react from '@vitejs/plugin-react'

const HARNESS_ID = '\0anchored-popover-harness'
const rendererSrc = resolve(__dirname, '../..')
const modulePath = (path: string): string => JSON.stringify(resolve(rendererSrc, path).replace(/\\/g, '/'))

const HARNESS = `
import { createElement, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { AnchoredPopover } from ${modulePath('features/suggestions/AnchoredPopover.tsx')}

const state = { closes: 0, ladderEscapes: 0, keydownListeners: 0 }
// Stand-in for the overlay's global Escape ladder (bubble phase on window, like useEscapeKeyListener).
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') state.ladderEscapes += 1
})
const add = document.addEventListener.bind(document)
document.addEventListener = (type, ...rest) => {
  if (type === 'keydown') state.keydownListeners += 1
  add(type, ...rest)
}

let bump = () => {}

function Host() {
  const [open, setOpen] = useState(null)
  const [anchor, setAnchor] = useState(null)
  const [tick, setTick] = useState(0)
  bump = () => setTick((t) => t + 1)
  const openWith = (kind) => (event) => {
    setAnchor(event.currentTarget)
    setOpen(kind)
  }
  return createElement('div', null,
    createElement('button', { type: 'button', onClick: openWith('reasons') }, 'Open reasons'),
    createElement('button', { type: 'button', onClick: openWith('edit') }, 'Open edit'),
    createElement('span', null, 'tick ' + tick),
    open === 'reasons'
      ? createElement(AnchoredPopover, { anchor, label: 'Why dismiss', onClose: () => { state.closes += 1; setOpen(null) } },
          createElement('button', { type: 'button' }, 'Not useful'),
          createElement('button', { type: 'button' }, 'Not relevant'),
          createElement('button', { type: 'button' }, 'Already done'))
      : null,
    open === 'edit'
      ? createElement(AnchoredPopover, { anchor, label: 'Edit suggestion', onClose: () => { state.closes += 1; setOpen(null) } },
          createElement('input', { 'aria-label': 'Suggestion title', defaultValue: 'Card 1' }),
          createElement('button', { type: 'button' }, 'Save'),
          createElement('button', { type: 'button' }, 'Cancel'))
      : null
  )
}

const root = createRoot(document.getElementById('root'))
flushSync(() => root.render(createElement(Host)))
window.__popover = { inspect: () => ({ ...state }), rerender: () => flushSync(() => bump()) }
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
        name: 'anchored-popover-harness',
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
    __popover: {
      inspect(): { closes: number; ladderEscapes: number; keydownListeners: number }
      rerender(): void
    }
  }
}

describe('AnchoredPopover keyboard and focus', () => {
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
    await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>')
    await page.addScriptTag({ content: bundle })
    await page.getByRole('button', { name: 'Open reasons' }).waitFor()
  })

  afterEach(async () => {
    await page?.close()
  })

  afterAll(async () => {
    await browser?.close()
  })

  const focusedName = (): Promise<string> => page.evaluate(() => document.activeElement?.textContent ?? '')
  const focusedLabel = (): Promise<string> =>
    page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? '')
  const inspect = (): Promise<{ closes: number; ladderEscapes: number; keydownListeners: number }> =>
    page.evaluate(() => window.__popover.inspect())

  it('Escape closes the reason list, never reaches the overlay Escape ladder, and returns focus to the trigger', async () => {
    await page.getByRole('button', { name: 'Open reasons' }).click()
    const dialog = page.getByRole('dialog', { name: 'Why dismiss' })
    await dialog.waitFor()
    expect(await focusedName()).toBe('Not useful')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    const seen = await inspect()
    expect(seen.closes).toBe(1)
    expect(seen.ladderEscapes).toBe(0)
    expect(await focusedName()).toBe('Open reasons')
  })

  it('Escape from the edit field closes the editor without reaching the ladder', async () => {
    await page.getByRole('button', { name: 'Open edit' }).click()
    const dialog = page.getByRole('dialog', { name: 'Edit suggestion' })
    await dialog.waitFor()
    expect(await focusedLabel()).toBe('Suggestion title')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    const seen = await inspect()
    expect(seen.closes).toBe(1)
    expect(seen.ladderEscapes).toBe(0)
    expect(await focusedLabel()).toBe('Open edit')
  })

  it('a parent re-render leaves focus where the user put it and registers its key listener once', async () => {
    await page.getByRole('button', { name: 'Open reasons' }).click()
    const dialog = page.getByRole('dialog', { name: 'Why dismiss' })
    await dialog.waitFor()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    expect(await focusedName()).toBe('Already done')
    expect((await inspect()).keydownListeners).toBe(1)
    await page.evaluate(() => window.__popover.rerender())
    await page.getByText('tick 1').waitFor()
    expect(await focusedName()).toBe('Already done')
    expect((await inspect()).keydownListeners).toBe(1)
    await page.keyboard.press('Enter')
    expect((await inspect()).closes).toBe(0)
    await dialog.waitFor()
  })

  it('a parent re-render keeps the edit field cursor position', async () => {
    await page.getByRole('button', { name: 'Open edit' }).click()
    await page.getByRole('dialog', { name: 'Edit suggestion' }).waitFor()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    expect(await focusedLabel()).toBe('Cancel')
    await page.evaluate(() => window.__popover.rerender())
    await page.getByText('tick 1').waitFor()
    expect(await focusedLabel()).toBe('Cancel')
  })
})

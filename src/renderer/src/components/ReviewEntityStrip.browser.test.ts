/** ReviewEntityStrip's rename ownership across meetings in a real, isolated Chromium DOM. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import type { Browser, BrowserContext, Page } from 'playwright'
import { build, type Rollup } from 'vite'
import react from '@vitejs/plugin-react'

const HARNESS_ID = '\0review-entity-strip-harness'
const rendererSrc = resolve(__dirname, '..')
const modulePath = (path: string): string => JSON.stringify(resolve(rendererSrc, path).replace(/\\/g, '/'))

const HARNESS = `
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { ReviewEntityStrip } from ${modulePath('components/ReviewEntityStrip.tsx')}

window.IS_REACT_ACT_ENVIRONMENT = true
const extractions = {
  'a.json': {
    account: { name: 'Acme Corp', sector: null, confidence: 'EXTRACTED' },
    people: [{ name: 'Maria Silva', role: null, org: null, confidence: 'EXTRACTED' }],
    deal: null
  },
  'b.json': {
    account: { name: 'Globex', sector: null, confidence: 'EXTRACTED' },
    people: [{ name: 'Jon Snow', role: null, org: null, confidence: 'EXTRACTED' }],
    deal: null
  },
  'c.json': {
    account: null,
    people: [{ name: 'Noa Berg', role: null, org: null, confidence: 'EXTRACTED' }],
    deal: null
  }
}
const read = {
  people: [
    { id: 'maria-silva', name: 'Maria Silva', aliases: [] },
    { id: 'jon-snow', name: 'Jon Snow', aliases: [] },
    { id: 'noa-berg', name: 'Noa Bergh', aliases: ['Noa Berg'] }
  ],
  accounts: [
    { id: 'acme-corp', name: 'Acme Corp', aliases: [] },
    { id: 'globex', name: 'Globex', aliases: [] }
  ],
  deals: []
}
const state = { resolveRename: null, renames: [] }
window.toto = {
  brainStatus: async () => ({ enabled: true }),
  brainMeetingExtraction: async (file) => extractions[file] ?? null,
  brainRead: async () => read,
  brainEntityRename: (kind, id, newName, alsoFixAsr) => {
    state.renames.push({ kind, id, newName, alsoFixAsr })
    return new Promise((resolve) => { state.resolveRename = resolve })
  }
}
const root = createRoot(document.getElementById('root'))
window.__strip = {
  ready: () => true,
  show: async (file) => {
    await act(async () => {
      root.render(createElement(ReviewEntityStrip, { file }))
    })
  },
  renamePending: () => Boolean(state.resolveRename),
  renames: () => state.renames,
  resolveRename: async (r) => {
    const resolve = state.resolveRename
    state.resolveRename = null
    await act(async () => {
      resolve(r)
      await Promise.resolve()
    })
  },
  chipNames: () =>
    Array.from(document.querySelectorAll('button[title^="Correct "]')).map((b) => b.textContent)
}
`

async function bundleHarness(): Promise<string> {
  const rendererRoot = resolve(rendererSrc, '..')
  const output = (await build({
    root: rendererRoot,
    configFile: false,
    mode: 'development',
    logLevel: 'silent',
    define: {
      'process.env.NODE_ENV': '"development"',
      __METIS_FEEDBACK_EMAIL__: '""',
      __METIS_QA_IDENTITY__: 'false'
    },
    resolve: { alias: { '@': rendererSrc, '@shared': resolve(rendererRoot, '../shared') } },
    plugins: [
      react(),
      {
        name: 'review-entity-strip-harness',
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
    __strip: {
      ready(): boolean
      show(file: string): Promise<void>
      renamePending(): boolean
      renames(): { kind: string; id: string; newName: string; alsoFixAsr: boolean }[]
      resolveRename(result: { ok: boolean }): Promise<void>
      chipNames(): (string | null)[]
    }
  }
}

describe('ReviewEntityStrip rename ownership across meetings', () => {
  let browser: Browser
  let context: BrowserContext
  let page: Page
  let bundle: string

  const chip = (name: string) => page.locator('button[title^="Correct "]', { hasText: name })
  const editorCount = (): Promise<number> => page.locator('input:not([type="checkbox"])').count()
  const startRename = async (from: string, to: string): Promise<void> => {
    await chip(from).click()
    await page.locator('input:not([type="checkbox"])').fill(to)
    await page.getByRole('button', { name: 'Save' }).click()
    await page.waitForFunction(() => window.__strip.renamePending())
  }

  beforeAll(async () => {
    bundle = await bundleHarness()
    const { chromium } = await import('playwright')
    browser = await chromium.launch({ headless: true })
  }, 120_000)

  beforeEach(async () => {
    context = await browser.newContext({ offline: true, serviceWorkers: 'block' })
    await context.route('**/*', (route) => route.abort())
    page = await context.newPage()
    await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>')
    await page.addScriptTag({ content: bundle })
    await page.waitForFunction(() => window.__strip.ready())
  })

  afterEach(async () => {
    await context?.close()
  })

  afterAll(async () => {
    await browser?.close()
  })

  it("a rename that resolves after the user opened another meeting leaves the new meeting's chips alone", async () => {
    await page.evaluate(() => window.__strip.show('a.json'))
    await chip('Maria Silva').waitFor()
    await startRename('Maria Silva', 'Maria Souza')
    await page.evaluate(() => window.__strip.show('b.json'))
    await chip('Jon Snow').waitFor()
    expect(await chip('Maria Silva').count()).toBe(0)
    await page.evaluate(() => window.__strip.resolveRename({ ok: true }))
    expect(await page.evaluate(() => window.__strip.chipNames())).toEqual(['Globex', 'Jon Snow'])
    expect(await editorCount()).toBe(0)
  })

  it('a corrected name is what the meeting shows when it is opened again', async () => {
    await page.evaluate(() => window.__strip.show('c.json'))
    await page.locator('button[title^="Correct "]').first().waitFor()
    expect(await page.evaluate(() => window.__strip.chipNames())).toEqual(['Noa Bergh'])
  })

  it('a rename that resolves on the same meeting still updates its chip and closes the editor', async () => {
    await page.evaluate(() => window.__strip.show('a.json'))
    await chip('Maria Silva').waitFor()
    await startRename('Maria Silva', 'Maria Souza')
    await page.evaluate(() => window.__strip.resolveRename({ ok: true }))
    expect(await page.evaluate(() => window.__strip.chipNames())).toEqual(['Acme Corp', 'Maria Souza'])
    expect(await editorCount()).toBe(0)
    expect(await page.evaluate(() => window.__strip.renames())).toEqual([
      { kind: 'person', id: 'maria-silva', newName: 'Maria Souza', alsoFixAsr: true }
    ])
  })
})

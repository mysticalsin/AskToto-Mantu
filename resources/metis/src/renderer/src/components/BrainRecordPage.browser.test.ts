/** The record page's correction controls after a rejected brain invoke, in a real Chromium DOM. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import type { Browser, BrowserContext, Page } from 'playwright'
import { build, type Rollup } from 'vite'
import react from '@vitejs/plugin-react'
import { closeChromium } from '../../../test-helpers/launch-chromium'

const HARNESS_ID = '\0brain-record-page-harness'
const rendererSrc = resolve(__dirname, '..')
const modulePath = (path: string): string => JSON.stringify(resolve(rendererSrc, path).replace(/\\/g, '/'))

const HARNESS = `
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { BrainRecordPage } from ${modulePath('components/BrainRecordPage.tsx')}
import { AccountEntitySchema } from '@shared/brain'

const state = { errors: [], calls: [] }
const rejecting = (name) => () => {
  state.calls.push(name)
  return Promise.reject(new Error('wiki locked'))
}
window.toto = {
  brainEntityRename: rejecting('rename'),
  brainEntityMerge: rejecting('merge'),
  brainEntityUpdateField: rejecting('field')
}
const data = {
  index: {},
  graph: {},
  people: [],
  accounts: [
    AccountEntitySchema.parse({ id: 'acme-corp', name: 'Acme Corp' }),
    AccountEntitySchema.parse({ id: 'globex', name: 'Globex' })
  ],
  deals: [],
  meetings: []
}
createRoot(document.getElementById('root')).render(
  createElement(BrainRecordPage, {
    recordRef: { kind: 'account', id: 'acme-corp' },
    data,
    recentMerge: null,
    onOpenRecord: () => {},
    onRefresh: async () => {},
    onError: (message) => { state.errors.push(message) },
    onMerged: () => {}
  })
)
window.__brainRecordPage = {
  ready: () => document.querySelector('[aria-label="Rename"]') != null,
  inspect: () => ({ errors: [...state.errors], calls: [...state.calls] })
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
        name: 'brain-record-page-harness',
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
    __brainRecordPage: {
      ready(): boolean
      inspect(): { errors: (string | null)[]; calls: string[] }
    }
  }
}

describe('BrainRecordPage after a rejected correction invoke', () => {
  let browser: Browser
  let context: BrowserContext
  let page: Page
  let bundle: string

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
    await page.waitForFunction(() => window.__brainRecordPage.ready())
  })

  afterEach(async () => {
    await context?.close()
  })

  afterAll(async () => {
    await closeChromium(browser ?? undefined)
  })

  it('a rejected rename re-enables Save and Cancel and shows the error', async () => {
    await page.getByRole('button', { name: 'Rename' }).click()
    await page.getByRole('textbox').fill('Acme Corporation')
    await page.getByRole('button', { name: 'Save' }).click()
    await expect.poll(() => page.evaluate(() => window.__brainRecordPage.inspect().calls)).toEqual(['rename'])
    await expect.poll(() => page.getByRole('button', { name: 'Save' }).isDisabled({ timeout: 2000 })).toBe(false)
    expect(await page.getByRole('button', { name: 'Cancel' }).isDisabled({ timeout: 2000 })).toBe(false)
    expect(await page.locator('#root').textContent()).toContain('wiki locked')
  })

  it('a rejected merge re-enables Confirm merge and Back and shows the error', async () => {
    await page.getByRole('button', { name: 'Merge into another account' }).click()
    await page.getByRole('button', { name: 'Globex' }).click()
    await page.getByRole('button', { name: 'Confirm merge' }).click()
    await expect.poll(() => page.evaluate(() => window.__brainRecordPage.inspect().calls)).toEqual(['merge'])
    await expect
      .poll(() => page.getByRole('button', { name: 'Confirm merge' }).isDisabled({ timeout: 2000 }))
      .toBe(false)
    expect(await page.getByRole('button', { name: 'Back' }).isDisabled({ timeout: 2000 })).toBe(false)
    expect(await page.locator('#root').textContent()).toContain('wiki locked')
  })

  it('a rejected field save brings the Edit pencil back and reports the error to the owner', async () => {
    await page.getByRole('button', { name: 'Edit Sector' }).click()
    await page.getByRole('button', { name: 'Save' }).click()
    await expect.poll(() => page.evaluate(() => window.__brainRecordPage.inspect().calls)).toEqual(['field'])
    await expect.poll(() => page.getByRole('button', { name: 'Edit Sector' }).count()).toBe(1)
    expect(await page.evaluate(() => window.__brainRecordPage.inspect().errors)).toEqual(['wiki locked'])
  })
})

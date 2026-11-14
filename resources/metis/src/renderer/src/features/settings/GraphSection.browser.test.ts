import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import type { Browser, Page } from 'playwright'
import { build, type Rollup } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * Settings, Mantu Intelligence: the knowledge graph card reads main's build flag, which main never pushes.
 * While a snapshot reports a build the card must read again until the build ends, and stop at unmount.
 */
const HARNESS_ID = '\0graph-section-harness'
const rendererSrc = resolve(__dirname, '../..')
const modulePath = (path: string): string => JSON.stringify(resolve(rendererSrc, path).replace(/\\/g, '/'))

const HARNESS = `
import { createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { GraphSection } from ${modulePath('features/settings/IntelligenceTab.tsx')}

const state = window.__graphState
const reply = (s) => ({ enabled: true, installed: true, backend: 'claude-cli', error: null, ...s })
window.toto = {
  graphifyStatus: async () => {
    state.reads += 1
    const next = state.replies.length > 1 ? state.replies.shift() : state.replies[0]
    return reply(next)
  },
  graphifyRebuild: async () => {
    state.rebuilds += 1
    return reply(state.rebuildReply)
  },
  graphifyOpenGraph: async () => ''
}
const settings = { graphifyEnabled: true, graphifyAutoRebuild: true, graphifyBackend: 'auto', managedKeys: [] }
const root = createRoot(document.getElementById('root'))
root.render(createElement(GraphSection, { settings, patch: () => {} }))
window.__unmountGraph = () => root.unmount()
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
        name: 'graph-section-harness',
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

type GraphState = {
  replies: Array<Record<string, unknown>>
  rebuildReply: Record<string, unknown>
  reads: number
  rebuilds: number
}

declare global {
  interface Window {
    __graphState: GraphState
    __unmountGraph?: () => void
  }
}

const BUILDING = { building: true, hasGraph: false }
const IDLE_SMALL = { building: false, hasGraph: true, nodes: 5, edges: 9 }
const IDLE_LARGE = { building: false, hasGraph: true, nodes: 12, edges: 30 }

describe('knowledge graph card follows the build on main', () => {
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
    await page?.evaluate(() => window.__unmountGraph?.()).catch(() => undefined)
    await page?.close()
  })

  afterAll(async () => {
    await browser?.close()
  })

  async function mount(
    replies: Array<Record<string, unknown>>,
    rebuildReply: Record<string, unknown> = BUILDING
  ): Promise<void> {
    await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>')
    await page.evaluate(
      (s) => {
        window.__graphState = { ...s, reads: 0, rebuilds: 0 }
      },
      { replies, rebuildReply }
    )
    await page.addScriptTag({ content: bundle })
    await page.waitForFunction(() => window.__graphState.reads > 0)
  }
  const reads = (): Promise<number> => page.evaluate(() => window.__graphState.reads)
  const cardText = (): Promise<string> => page.evaluate(() => document.body.textContent ?? '')
  const rebuildButton = () => page.getByRole('button', { name: 'Rebuild now' })

  // Waits for the condition for up to `ms` and then returns, so the assertion after it is what fails.
  async function settle(condition: () => Promise<boolean>, ms: number): Promise<void> {
    const until = Date.now() + ms
    while (Date.now() < until) {
      if (await condition()) return
      await new Promise((r) => setTimeout(r, 200))
    }
  }

  it('a build that was running when the tab opened ends on the card', async () => {
    await mount([BUILDING, IDLE_LARGE])
    expect(await cardText()).toContain('Building the graph')
    expect(await rebuildButton().isDisabled()).toBe(true)
    await settle(async () => (await cardText()).includes('12 nodes · 30 links'), 8_000)
    expect(await cardText()).toContain('12 nodes · 30 links')
    expect(await rebuildButton().isDisabled()).toBe(false)
    expect(await reads()).toBeGreaterThanOrEqual(2)
  })

  it("Rebuild during an automatic build shows that build's result when it ends", async () => {
    await mount([IDLE_SMALL, IDLE_LARGE], BUILDING)
    expect(await cardText()).toContain('5 nodes · 9 links')
    await rebuildButton().click()
    await page.waitForFunction(() => window.__graphState.rebuilds === 1)
    await settle(async () => (await cardText()).includes('12 nodes · 30 links'), 8_000)
    expect(await cardText()).toContain('12 nodes · 30 links')
    expect(await rebuildButton().isDisabled()).toBe(false)
  })

  it('the re-read runs while a build is reported and stops at unmount', async () => {
    await mount([BUILDING])
    await settle(async () => (await reads()) >= 2, 8_000)
    expect(await reads()).toBeGreaterThanOrEqual(2)
    const before = await reads()
    await page.evaluate(() => window.__unmountGraph?.())
    await page.waitForTimeout(4_000)
    expect(await reads()).toBe(before)
  })
})

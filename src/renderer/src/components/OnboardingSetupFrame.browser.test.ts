import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import { chromium, type Browser } from 'playwright'
import type { ViteDevServer } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { loadTestPage, startTestServer } from '../../../test-helpers/vite-test-server'

/**
 * "Your setup" must fit without scrolling: at 1280x720 and up Continue is fully inside the viewport, the rows
 * are one compact line each, and there is exactly one AI row ("Connect CLI"), never separate Claude Code and
 * Codex cards. The real frame, row class, AI card and stylesheet are mounted with the six production rows' content.
 */
describe('onboarding setup scene layout', () => {
  let server: ViteDevServer
  let browser: Browser
  let url: string

  beforeAll(async () => {
    const rendererRoot = resolve(__dirname, '../..')
    const started = await startTestServer(
      {
        root: rendererRoot,
        configFile: false,
        // Test files run in parallel; a shared dependency cache lets one server delete another's chunks.
        cacheDir: '../../node_modules/.vite-tests/setup-frame',
        logLevel: 'silent',
        plugins: [
          {
            name: 'setup-frame-test-entry',
            configureServer(vite) {
              vite.middlewares.use('/__setup_frame_test', async (_req, res) => {
                const html = `<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div>
                <script type="module">
                import React from 'react'
                import { createRoot } from 'react-dom/client'
                import { SetupFrame, SetupRows, SetupFooter, SETUP_ROW_CLASS } from '/src/components/OnboardingSetupFrame.tsx'
                import { AiConnectCard } from '/src/components/AiConnectCard.tsx'
                import '/src/styles.css'
                const h = React.createElement
                const found = [
                  { key: 'claude-cli', label: 'Claude Code', installed: true, signedIn: true, askProvider: 'claude-cli', installHow: '' },
                  { key: 'codex-cli', label: 'Codex', installed: true, signedIn: true, askProvider: 'codex-cli', installHow: '' },
                  {
                    key: 'cursor-cli',
                    label: 'Cursor agent',
                    installed: true,
                    signedIn: true,
                    askProvider: null,
                    installHow: ''
                  }
                ]
                window.toto = { aiClisDetect: async () => found, aiClisConnect: async () => ({ found, selected: 'claude-cli' }) }
                const settings = { lastClickedCli: 'claude-cli', cliConnected: { 'claude-cli': true }, allowedProviders: null, managedKeys: [] }
                const row = (key, label, detail, extra) =>
                  h('div', { key, className: SETUP_ROW_CLASS, 'data-row': key },
                    h('div', { className: 'min-w-0 flex-1' },
                      h('div', { className: 'flex items-baseline gap-2' },
                        h('p', { className: 'm-0 shrink-0 text-[13px]' }, label),
                        h('p', { className: 'm-0 min-w-0 truncate text-[11px]' }, detail)),
                      extra))
                const app = h(SetupFrame, null,
                  h(SetupRows, null,
                    row('brain', 'Your brain', 'stays on this Mac'),
                    row('asr', 'Speech', 'ready'),
                    row('mic', 'Microphone', 'ready'),
                    row('access', 'Accessibility', 'ready'),
                    row('screen', 'Meeting audio & screen', '', h('div', { className: 'mt-1.5' }, h('span', { className: 'text-[11px]' }, 'Lets Métis hear the other side of calls and see your screen.'), h('button', { type: 'button', className: 'rounded-full px-2.5 py-1 text-[11px]' }, 'Allow'))),
                    row('ai', 'AI', 'ready', h('div', { className: 'mt-1.5' }, h(AiConnectCard, { settings, patch: async () => settings, variant: 'onboarding' })))),
                  h('p', { className: 'm-0 text-center text-[11px]' }, 'Métis listens only when you press Listen. Only usage and health go to your organisation.'),
                  h(SetupFooter, null, h('button', { type: 'button', className: 'onboard-cta no-drag focus-ring' }, 'Continue')))
                createRoot(document.getElementById('root')).render(app)
                </script></body></html>`
                res.setHeader('content-type', 'text/html; charset=utf-8')
                res.end(await vite.transformIndexHtml('/__setup_frame_test', html))
              })
            }
          },
          react(),
          tailwindcss()
        ],
        resolve: { alias: { '@shared': resolve(__dirname, '../../../shared') } }
      },
      ['/src/components/OnboardingSetupFrame.tsx', '/src/components/AiConnectCard.tsx', '/src/styles.css']
    )
    server = started.server
    url = `${started.origin}/__setup_frame_test`
    browser = await chromium.launch({ headless: true })
  }, 180_000)

  const openFrame = (page: import('playwright').Page): Promise<void> =>
    loadTestPage(page, url, async () => {
      await page.waitForLoadState('load')
      await page.waitForFunction(() => (document.getElementById('root')?.childElementCount ?? 0) > 0, null, {
        timeout: 14_000
      })
    })

  afterAll(async () => {
    await browser?.close()
    await server?.close()
  }, 30_000)

  for (const [width, height] of [
    [1280, 720],
    [1440, 900],
    [1920, 1080]
  ] as const) {
    it(`Continue is inside the ${width}x${height} viewport with no page scroll`, async () => {
      const page = await browser.newPage({ viewport: { width, height } })
      try {
        await openFrame(page)
        const cont = page.getByRole('button', { name: 'Continue', exact: true })
        await cont.waitFor({ state: 'visible' })
        await page.locator('[data-ai-cli]').first().waitFor()
        const box = await cont.boundingBox()
        expect(box).not.toBeNull()
        expect(box!.y).toBeGreaterThanOrEqual(0)
        expect(box!.y + box!.height).toBeLessThanOrEqual(height)
        expect(box!.x + box!.width).toBeLessThanOrEqual(width)
        expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true)
        // Only one AI row, one button for it, and no separate Claude Code / Codex connect cards.
        expect(await page.locator('[data-row="ai"]').count()).toBe(1)
        expect(await page.locator('[data-ai-connect]').count()).toBe(1)
        expect(await page.getByRole('button', { name: 'Connect CLI', exact: true }).count()).toBe(1)
        expect(await page.getByText(/Connect (Claude Code|Codex)/).count()).toBe(0)
      } finally {
        await page.close()
      }
    }, 30_000)
  }

  it('a window too short for every row keeps Continue on screen and scrolls the rows instead', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 420 } })
    try {
      await openFrame(page)
      const cont = page.getByRole('button', { name: 'Continue', exact: true })
      await cont.waitFor({ state: 'visible' })
      const box = await cont.boundingBox()
      expect(box!.y + box!.height).toBeLessThanOrEqual(420)
    } finally {
      await page.close()
    }
  }, 30_000)
})

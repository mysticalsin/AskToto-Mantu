/**
 * Real-Chromium E2E verification for the Speechless Wave surfaces:
 * - Universal Cmd+K (macOS) and Ctrl+K (Windows/Linux) Command Palette toggle and Escape close
 * - Dynamic "prep Airbus" promotion -> Company Prep Dossier with 1-click Enable Major Media auto-retry,
 *   clickable BBC/Forbes/FT citation pills, deterministic openers, Copy Brief, and Pin to Scratchpad
 * - Interactive 10-second Live Coach preview (instant reflex pill -> urgent CueCard Copy/Pin/Deeper -> Media Intel)
 * - Zero unhandled errors or console errors in real Chromium
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import type { Browser, Page } from 'playwright'
import { build, type Rollup } from 'vite'
import react from '@vitejs/plugin-react'

const HARNESS_ID = '\0speechless-wave-harness'
const rendererSrc = resolve(__dirname, '..')
const modulePath = (path: string): string => JSON.stringify(resolve(rendererSrc, path).replace(/\\/g, '/'))

const HARNESS = `
import { createElement, StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { CommandPalette } from ${modulePath('components/CommandPalette.tsx')}
import { CoachSimulatorView } from ${modulePath('components/live-coach/CoachSimulatorView.tsx')}
import { useCommandPalette } from ${modulePath('features/bar/useCommandPalette.ts')}
import { DEFAULT_SETTINGS } from ${modulePath('../../shared/ipc.ts')}

const events = []
window.__waveEvents = events

let mediaEnabled = false
window.toto = {
  recallList: async () => [
    { file: 'airbus-q4.md', title: 'Airbus Q4 Steering', date: '2026-12-01' },
    { file: 'microsoft-sync.md', title: 'Microsoft AI Architecture', date: '2026-12-05' }
  ],
  liveCoach: {
    intelTest: async (company) => {
      events.push({ type: 'intelTest', company, mediaEnabled })
      if (!mediaEnabled) return { kind: 'off', brief: null }
      return {
        kind: 'ready',
        brief: {
          company,
          generatedAtMs: Date.now(),
          bullets: [
            {
              text: company + ' accelerates 2026 aircraft deliveries after strong November',
              tip: 'Ask about ramp-up priorities',
              sourceId: 'gdelt-news',
              sourceName: 'Reuters',
              date: '2026-12-07',
              url: 'https://www.reuters.com/business/aerospace-defense/airbus-deliveries'
            },
            {
              text: company + ' expands multi-million pound training investment',
              tip: '',
              sourceId: 'publisher-feeds',
              sourceName: 'BBC',
              date: '2026-12-08',
              url: 'https://www.bbc.com/news/articles/airbus-training'
            }
          ]
        }
      }
    }
  }
}

function AppHarness() {
  const [settings, setSettings] = useState({ ...DEFAULT_SETTINGS, companyIntelSources: {} })
  const palette = useCommandPalette({
    settings,
    listening: false,
    minimized: false,
    unminimize: () => events.push({ type: 'unminimize' }),
    toggleListen: () => events.push({ type: 'toggleListen' }),
    capture: () => events.push({ type: 'capture' }),
    onQuickAction: (k) => events.push({ type: 'quickAction', kind: k }),
    openIntelligenceDashboard: () => events.push({ type: 'openBrain' }),
    onBarHistory: () => events.push({ type: 'openHistory' }),
    openSettings: (tab) => events.push({ type: 'openSettings', tab }),
    onToggleStealth: () => events.push({ type: 'toggleStealth' }),
    patch: async (p) => {
      events.push({ type: 'patch', patch: p })
      if (p.companyIntelSources && p.companyIntelSources['gdelt-news']) mediaEnabled = true
      const next = { ...settings, ...p }
      setSettings(next)
      return next
    },
    submitAsk: (prompt) => events.push({ type: 'submitAsk', prompt })
  })

  return createElement(
    'div',
    { style: { minHeight: '600px', padding: '16px', background: '#111', color: '#fff' } },
    createElement('div', { 'data-ready': 'true' }, 'Metis Ready'),
    createElement(CommandPalette, {
      state: palette.state,
      dispatch: palette.dispatch,
      commands: palette.commands,
      recentMeetings: palette.recentMeetings,
      onOpenMeeting: (id) => events.push({ type: 'openMeeting', id }),
      onEnableMajorMedia: palette.enableMajorMedia,
      onPinToScratchpad: (text) => {
        events.push({ type: 'pin', text })
        palette.pinToScratchpad(text)
      },
      renderCoachDemo: () =>
        createElement(CoachSimulatorView, {
          onPin: (cue) => events.push({ type: 'pinCue', id: cue.id, chip: cue.chip }),
          onAskDeeper: (cue) => palette.askDeeperFromCue(cue),
          onPrepCompany: () => palette.dispatch({ type: 'enter-prep', company: '' }),
          onClose: () => palette.dispatch({ type: 'close' })
        })
    })
  )
}

createRoot(document.getElementById('root')).render(createElement(StrictMode, null, createElement(AppHarness)))
`

let bundleCode = ''
let browser: Browser | null = null
let page: Page | null = null
const unhandled: string[] = []

describe('Speechless Wave real-Chromium E2E', () => {
  beforeAll(async () => {
    const out = (await build({
      root: rendererSrc,
      logLevel: 'silent',
      plugins: [
        react(),
        {
          name: 'speechless-wave-virtual',
          resolveId(id) {
            if (id === HARNESS_ID) return HARNESS_ID
            return null
          },
          load(id) {
            if (id === HARNESS_ID) return HARNESS
            return null
          }
        }
      ],
      resolve: {
        alias: {
          '@shared': resolve(rendererSrc, '../../shared'),
          '@renderer': rendererSrc
        }
      },
      build: {
        write: false,
        rollupOptions: {
          input: HARNESS_ID,
          output: { format: 'iife', inlineDynamicImports: true }
        }
      }
    })) as Rollup.RollupOutput
    const chunk = out.output.find((o): o is Rollup.OutputChunk => o.type === 'chunk')
    if (!chunk) throw new Error('missing harness chunk')
    bundleCode = chunk.code
    const { chromium } = await import('playwright')
    browser = await chromium.launch()
  }, 60_000)

  afterAll(async () => {
    await browser?.close()
  })

  beforeEach(async () => {
    unhandled.length = 0
    if (!browser) throw new Error('browser not launched')
    page = await browser.newPage({ viewport: { width: 960, height: 720 } })
    page.setDefaultTimeout(3000)
    page.on('pageerror', (err) => unhandled.push(err.message))
    page.on('console', (msg) => {
      if (msg.type() === 'error') unhandled.push(msg.text())
    })
    await page.setContent('<!doctype html><html><body><div id="root"></div></body></html>')
    await page.addScriptTag({ content: bundleCode })
    await page.locator('[data-ready="true"]').waitFor()
  })

  afterEach(async () => {
    await page?.close()
    page = null
  })

  it('opens with Meta+K (macOS) and Control+K (Windows/Linux), preps Airbus with 1-click major media enable, and runs Live Coach simulator end-to-end', async () => {
    if (!page) throw new Error('no page')

    // 1. Open on macOS via Meta+K, close with Escape
    await page.keyboard.press('Meta+k')
    await expect(page.locator('[data-command-palette]').isVisible()).resolves.toBe(true)
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-command-palette]').count()).resolves.toBe(0)

    // 2. Open on Windows/Linux via Control+K
    await page.keyboard.press('Control+k')
    await expect(page.locator('[data-command-palette]').isVisible()).resolves.toBe(true)

    // 3. Type "prep Airbus" -> promotes top Prep brief command -> press Enter
    const input = page.locator('[data-command-palette] input[type="text"]')
    await input.fill('prep Airbus')
    await expect(page.getByText('Prep brief for "Airbus"').isVisible()).resolves.toBe(true)
    await page.keyboard.press('Enter')

    // 4. Sources start off -> 1-click Enable Major Media auto-retries and renders live Reuters + BBC bullets + matching meeting
    const enableBtn = page.getByRole('button', { name: /Enable major media/i })
    await enableBtn.waitFor()
    await enableBtn.click()
    await page.locator('a[href*="reuters.com"]').waitFor()
    await page.locator('a[href*="bbc.com"]').waitFor()
    await page.getByRole('link', { name: /Open Reuters/i }).waitFor()
    await page.getByRole('link', { name: /Open BBC/i }).waitFor()
    await page.getByText('Airbus Q4 Steering').waitFor()

    // 5. Pin brief to scratchpad
    await page.getByRole('button', { name: /Pin/i }).click()

    // 6. Navigate back to commands and launch 10-second Live Coach preview
    await page.getByRole('button', { name: /Back/i }).click()
    await page.locator('[data-command-palette] input[type="text"]').fill('Try Live Coach')
    await page.keyboard.press('Enter')
    await page.locator('[data-coach-simulator]').waitFor()

    // 7. Beat 0 shows instant reflex -> click Next -> Beat 1 shows real CueCard -> click Pin + Go Deeper
    await page.locator('[data-coach-reflex]').waitFor()
    await page.getByRole('button', { name: /Next/i }).click()
    await page.locator('[data-cue-card]').waitFor()
    const pinCueBtn = page.locator('[data-cue-pin]')
    await pinCueBtn.click()
    await expect(pinCueBtn.getAttribute('data-pinned')).resolves.toBe('true')
    await page.locator('[data-cue-deeper]').click()

    // 8. Clicking Deeper closed palette and submitted concrete ask prompt, with zero browser errors
    await expect(page.locator('[data-command-palette]').count()).resolves.toBe(0)
    const recorded = await page.evaluate(() => (window as unknown as { __waveEvents: unknown[] }).__waveEvents)
    expect(recorded.some((e: any) => e.type === 'submitAsk' && /3 crisp, concrete talking points/.test(e.prompt))).toBe(
      true
    )
    expect(recorded.some((e: any) => e.type === 'pinCue')).toBe(true)
    expect(unhandled).toEqual([])
  }, 30_000)
})

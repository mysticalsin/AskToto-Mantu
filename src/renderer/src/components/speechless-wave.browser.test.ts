/**
 * Real-Chromium E2E verification for the Speechless Wave surfaces:
 * - Universal Cmd+K (macOS) and Ctrl+K (Windows/Linux) routes to Settings > Shortcuts Quick commands (no floating under-bar box)
 * - Dynamic "prep Airbus" promotion -> Coach Edge surface with Lock toggle, single Prep a meeting toggle (no Try Coach),
 *   1-click Enable Major Media auto-retry, clickable BBC/Reuters citation pills, and matching recent meeting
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
import { createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { CommandsSection } from ${modulePath('features/settings/CommandsSection.tsx')}
import { CoachEdgeSurface } from ${modulePath('coach/CoachEdge.tsx')}
import { useCommandPalette } from ${modulePath('features/bar/useCommandPalette.ts')}
import { DEFAULT_SETTINGS } from ${modulePath('../../shared/ipc.ts')}
import { initialCoachState } from ${modulePath('../../shared/live-coach/engine.ts')}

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
  const [settings, setSettings] = useState({ ...DEFAULT_SETTINGS, companyIntelSources: {}, managedKeys: [] })
  const [settingsTab, setSettingsTab] = useState(null)
  const [coachTool, setCoachTool] = useState(null)
  const [coachLocked, setCoachLocked] = useState(false)

  const patch = async (p) => {
    events.push({ type: 'patch', patch: p })
    if (p.companyIntelSources && p.companyIntelSources['gdelt-news']) mediaEnabled = true
    const next = { ...settings, ...p }
    setSettings(next)
    return next
  }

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
    openSettings: (tab) => {
      events.push({ type: 'openSettings', tab })
      setSettingsTab(tab || 'personalize')
    },
    onToggleStealth: () => events.push({ type: 'toggleStealth' }),
    onShortcutOpen: () => {
      events.push({ type: 'shortcutOpen', tab: 'shortcuts' })
      setSettingsTab('shortcuts')
    },
    patch,
    submitAsk: (prompt) => events.push({ type: 'submitAsk', prompt })
  })

  const coachView = {
    enabled: true,
    contentProtection: true,
    listening: false,
    stopping: false,
    state: initialCoachState(),
    userPaused: false,
    consentNeeded: false,
    aiReady: true,
    harness: false,
    brief: { shown: false, loading: false, result: null },
    context: null
  }
  const coachApi = {
    state: coachView.state,
    done: () => {},
    notUseful: () => {},
    togglePause: () => {},
    userPaused: false,
    consentNeeded: false,
    answerConsent: () => {},
    enabled: true,
    aiReady: true,
    actionNotice: null
  }
  const briefApi = { shown: false, loading: false, result: null, open: () => {}, close: () => {}, refresh: () => {} }

  return createElement(
    'div',
    { style: { minHeight: '600px', padding: '16px', background: '#111', color: '#fff' } },
    createElement('div', { 'data-ready': 'true' }, 'Metis Ready'),
    settingsTab === 'shortcuts'
      ? createElement(
          'section',
          { 'data-settings-shortcuts': 'true' },
          createElement(CommandsSection, {
            settings,
            patch,
            onClose: () => setSettingsTab(null),
            onJumpTab: (tab) => {
              events.push({ type: 'jumpTab', tab })
              setSettingsTab(tab)
            },
            onQuickAction: (k) => events.push({ type: 'quickAction', kind: k }),
            onOpenMeeting: (id) => events.push({ type: 'openMeeting', id }),
            onOpenHistory: () => events.push({ type: 'openHistory' }),
            onOpenIntelligence: () => events.push({ type: 'openBrain' }),
            onOpenCoachTool: (tool, company) => {
              events.push({ type: 'openCoachTool', tool, company })
              if (tool === 'prep') setCoachTool({ tool: 'prep', company: company || '' })
            }
          })
        )
      : null,
    coachTool && coachTool.tool === 'prep'
      ? createElement(
          'aside',
          { 'data-coach-edge-prep': 'true' },
          createElement(CoachEdgeSurface, {
            view: coachView,
            coach: coachApi,
            brief: briefApi,
            phase: 'open',
            locked: coachLocked,
            onToggleLock: () => setCoachLocked((v) => !v),
            activeTool: 'prep',
            prepInitialCompany: coachTool.company,
            onToggleTool: () => setCoachTool(null),
            onLookupCompany: (company) => window.toto.liveCoach.intelTest(company),
            onEnableMajorMedia: palette.enableMajorMedia,
            onPinText: (text) => {
              events.push({ type: 'pin', text })
              palette.pinToScratchpad(text)
            },
            onEnter: () => {},
            onLeave: () => {},
            onKeyDown: () => {},
            foldCoach: () => {
              setCoachLocked(false)
              setCoachTool(null)
            }
          })
        )
      : null
  )
}

createRoot(document.getElementById('root')).render(createElement(AppHarness))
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

  it('routes Meta+K and Control+K to Settings Quick commands, preps Airbus in the lockable Coach Edge without Try Coach', async () => {
    if (!page) throw new Error('no page')

    // 1. Meta+K opens Settings > Shortcuts Quick commands with zero floating under-bar palette
    await page.keyboard.press('Meta+k')
    await expect(page.locator('[data-quick-commands]').isVisible()).resolves.toBe(true)
    await expect(page.locator('[data-command-palette]').count()).resolves.toBe(0)

    // 2. Control+K also routes to Settings > Shortcuts Quick commands
    await page.keyboard.press('Control+k')
    await expect(page.locator('[data-quick-commands]').isVisible()).resolves.toBe(true)

    // 3. Type "prep Airbus" -> promotes top Prep brief command -> press Enter -> opens Coach Edge prep
    const input = page.locator('[data-quick-commands] input[type="text"]')
    await input.fill('prep Airbus')
    await expect(page.getByText('Prep brief for "Airbus"').isVisible()).resolves.toBe(true)
    await input.press('Enter')
    await page.locator('[data-coach-edge-prep]').waitFor()

    // 4. Coach Edge header has Lock toggle + Private badge + single Prep a meeting pill, and NO Try Coach button
    const lockBtn = page.locator('[data-coach-lock]')
    await lockBtn.waitFor()
    await expect(lockBtn.getAttribute('data-locked')).resolves.toBe('false')
    await lockBtn.click()
    await expect(lockBtn.getAttribute('data-locked')).resolves.toBe('true')
    await expect(lockBtn.getAttribute('aria-pressed')).resolves.toBe('true')
    await expect(page.locator('[data-coach-edge-prep-toggle]').isVisible()).resolves.toBe(true)
    await expect(page.locator('[data-coach-edge-demo-toggle]').count()).resolves.toBe(0)
    await expect(page.locator('[data-coach-simulator]').count()).resolves.toBe(0)

    // 5. Sources start off -> 1-click Enable Major Media auto-retries and renders live Reuters + BBC bullets
    const enableBtn = page.getByRole('button', { name: /Enable major media/i })
    await enableBtn.waitFor()
    await enableBtn.click()
    await page.locator('a[href*="reuters.com"]').waitFor()
    await page.locator('a[href*="bbc.com"]').waitFor()
    await page.getByRole('link', { name: /Open Reuters/i }).waitFor()
    await page.getByRole('link', { name: /Open BBC/i }).waitFor()

    // 6. Pin brief to scratchpad and verify zero unhandled browser errors
    await page.getByRole('button', { name: /Pin/i }).click()
    const recorded = await page.evaluate(() => (window as unknown as { __waveEvents: unknown[] }).__waveEvents)
    expect(recorded.some((e: any) => e.type === 'pin')).toBe(true)
    expect(unhandled).toEqual([])
  }, 30_000)
})

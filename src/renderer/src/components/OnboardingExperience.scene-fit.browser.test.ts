import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import { chromium, type Browser, type Page } from 'playwright'
import type { ViteDevServer } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { loadTestPage, startTestServer } from '../../../test-helpers/vite-test-server'

/**
 * 1280x720 onboarding layout. Continue and both coach choices stay inside the viewport and
 * receive the hit. Scene hosts stay clear over the kinetic bed. Cards keep an opaque fill.
 */
describe('onboarding scene fit at 1280x720', () => {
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
        cacheDir: '../../node_modules/.vite-tests/scene-fit',
        logLevel: 'silent',
        plugins: [
          {
            name: 'scene-fit-test-entry',
            configureServer(vite) {
              vite.middlewares.use(async (req, res, next) => {
                const path = req.url?.split('?')[0]
                if (path !== '/__scene_fit' && path !== '/__ready_explain') return next()
                const html = path === '/__ready_explain' ? readyPage() : scenePage()
                res.setHeader('content-type', 'text/html; charset=utf-8')
                res.end(await vite.transformIndexHtml(path, html))
              })
            }
          },
          react(),
          tailwindcss()
        ],
        resolve: { alias: { '@shared': resolve(__dirname, '../../../shared') } }
      },
      [
        '/src/components/OnboardingCoachScene.tsx',
        '/src/components/OnboardingAppearance.tsx',
        '/src/components/OnboardingOperatorName.tsx',
        '/src/components/OnboardingPersonaCard.tsx',
        '/src/components/onboarding/KineticGrid.tsx',
        '/src/components/OnboardingSetupFrame.tsx',
        '/src/components/OnboardingExperience.tsx',
        '/src/lib/persona-vibe.ts',
        '/src/styles.css'
      ]
    )
    server = started.server
    url = started.origin
    browser = await launchChromium()
  }, 180_000)

  afterAll(async () => {
    await Promise.race([
      (async () => {
        await browser?.close()
        await server?.close()
      })(),
      new Promise((resolve) => setTimeout(resolve, 12_000))
    ])
  }, 20_000)

  it('a rejected relaunch renders the Ready error line', async () => {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' })
    try {
      await loadTestPage(page, `${url}/__ready_explain`, () =>
        page.waitForFunction(() => document.body.dataset.readyBoot === '1' || document.body.dataset.readyError, null, {
          timeout: 60_000
        })
      )
      expect(await page.evaluate(() => document.body.dataset.readyError || '')).toBe('')
      await page.getByRole('button', { name: 'Get started', exact: true }).click()
      await page.getByRole('button', { name: 'Restart Métis', exact: true }).waitFor({ timeout: 16_000 })
      await page.getByRole('button', { name: 'Restart Métis', exact: true }).click()
      const alert = page.locator('[role="alert"]').filter({ hasText: 'relaunch refused' })
      await alert.waitFor({ state: 'visible', timeout: 8_000 })
      expect(await alert.innerText()).toContain('relaunch refused')
    } finally {
      await page.close()
    }
  }, 150_000)

  it('keeps Continue and both coach choices inside the viewport and uncovered', async () => {
    const problems: string[] = []
    for (const scene of ['coach', 'appearance', 'setup', 'surfaces'] as const) {
      const page = await openScene(browser, `${url}/__scene_fit?scene=${scene}`)
      try {
        problems.push(...(await page.evaluate(sceneProblems, scene)))
      } finally {
        await page.close()
      }
    }
    expect(problems).toEqual([])
  }, 240_000)
})

async function launchChromium(): Promise<Browser> {
  try {
    return await chromium.launch({ headless: true })
  } catch {
    return await chromium.launch({ headless: true, channel: 'chrome' })
  }
}

async function openScene(browser: Browser, target: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' })
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text())
  })
  await loadTestPage(
    page,
    target,
    async () => {
      await page.waitForFunction(
        () => document.body.dataset.sceneReady === '1' || document.body.dataset.sceneError,
        null,
        { timeout: 90_000 }
      )
      const sceneError = await page.evaluate(() => document.body.dataset.sceneError || '')
      if (sceneError) throw new Error(sceneError)
      if (errors.length > 0) throw new Error(errors.join('\n'))
    },
    errors
  )
  return page
}

function sceneProblems(scene: string): string[] {
  const problems: string[] = []
  const alphaOf = (el: Element): number => {
    const color = getComputedStyle(el).backgroundColor
    const match = /rgba?\(([^)]+)\)/.exec(color)
    if (!match) return 1
    const parts = match[1].split(',').map((part) => Number(part.trim()))
    return parts.length < 4 || Number.isNaN(parts[3]) ? 1 : parts[3]
  }
  const pad = 40
  const viewH = window.innerHeight
  const viewW = window.innerWidth
  const grid = document.querySelector('.onboard-kinetic-grid')
  const layer = document.querySelector('.onboard-scene-layer')
  if (!grid || !layer) {
    problems.push(`${scene}: missing grid or scene layer`)
  } else {
    const gridStyle = getComputedStyle(grid)
    const layerStyle = getComputedStyle(layer)
    if (gridStyle.position !== 'absolute') problems.push(`${scene}: grid position ${gridStyle.position}`)
    if (gridStyle.pointerEvents !== 'none') problems.push(`${scene}: grid pointer ${gridStyle.pointerEvents}`)
    if (Number(gridStyle.zIndex) >= Number(layerStyle.zIndex)) {
      problems.push(`${scene}: grid z ${gridStyle.zIndex} is not behind scene z ${layerStyle.zIndex}`)
    }
  }
  const wanted =
    scene === 'coach' ? ['Turn on later', 'Turn on now', 'Continue'] : scene === 'surfaces' ? [] : ['Continue']
  for (const label of wanted) {
    const button = [...document.querySelectorAll('button')].find((el) => (el.textContent || '').trim() === label)
    if (!button) {
      problems.push(`${scene}: missing ${label}`)
      continue
    }
    const rect = button.getBoundingClientRect()
    const inside = rect.top >= -1 && rect.left >= -1 && rect.bottom <= viewH + 1 && rect.right <= viewW + 1
    if (!inside) problems.push(`${scene}: ${label} outside viewport`)
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
    if (hit !== button && !(hit && button.contains(hit))) problems.push(`${scene}: ${label} covered`)
  }
  const hosts = [...document.querySelectorAll('[data-setup-scene], .onboard-tour-slot > *')]
  for (const el of hosts) {
    const rect = el.getBoundingClientRect()
    if (rect.width < 8 || rect.height < 8) continue
    if (el.hasAttribute('data-setup-scene')) {
      if (rect.left < pad - 1 || rect.right > viewW - pad + 1) {
        problems.push(`${scene}: ${el.className} escapes scene padding`)
      }
    }
    if (alphaOf(el) > 0.02) problems.push(`${scene}: scene host alpha ${alphaOf(el)}`)
  }
  const opaque = [
    ...document.querySelectorAll(
      [
        '.onboard-persona',
        '.onboard-tell-card',
        '.overlay-chrome-card',
        '.onboard-interview-card',
        '.onboard-interview-chip',
        '[data-testid="coach-edge-preview"]',
        '[data-setup-scene] .glass-strong',
        '.onboard-coach-choice',
        '.overlay-chrome-diagram',
        '.onboard-appearance-preview__bar'
      ].join(',')
    )
  ]
  const darkPurple = (el: Element): boolean => {
    const match = /rgba?\(([^)]+)\)/.exec(getComputedStyle(el).backgroundColor)
    if (!match) return false
    const parts = match[1].split(',').map((part) => Number(part.trim()))
    const alpha = parts.length < 4 || Number.isNaN(parts[3]) ? 1 : parts[3]
    if (alpha < 0.45) return false
    const red = parts[0] ?? 0
    const green = parts[1] ?? 0
    const blue = parts[2] ?? 0
    return blue > green && red < 120 && blue > 30 && green < 90
  }
  const darkImage = (el: Element): boolean =>
    /58,\s*11,\s*107|26,\s*6,\s*48|42,\s*24,\s*64|52,\s*32,\s*80|61,\s*36,\s*104|36,\s*22,\s*47/.test(
      getComputedStyle(el).backgroundImage
    )
  for (const el of document.querySelectorAll('.onboard-root *')) {
    if (darkImage(el)) problems.push(`${scene}: dark gradient ${el.className}`)
  }
  for (const el of opaque) {
    const rect = el.getBoundingClientRect()
    if (rect.left < pad - 1 || rect.right > viewW - pad + 1) {
      problems.push(`${scene}: ${el.className} escapes scene padding`)
    }
    if (darkPurple(el) || darkImage(el)) problems.push(`${scene}: ${el.className} darker purple`)
  }
  const input = document.querySelector('input')
  if (scene === 'surfaces' && input && darkPurple(input)) {
    problems.push(`${scene}: name input darker purple`)
  }
  const row = document.querySelector('.onboard-persona-row')
  const tell = document.querySelector('.onboard-tell-card')
  if (row && tell && tell.getBoundingClientRect().top < row.getBoundingClientRect().bottom - 1) {
    problems.push(`${scene}: persona cards slide under Tell the room`)
  }
  const note = document.querySelector('.onboard-setup-speech')
  const cont = [...document.querySelectorAll('button')].find((el) => (el.textContent || '').trim() === 'Continue')
  if (note && cont) {
    const a = note.getBoundingClientRect()
    const b = cont.getBoundingClientRect()
    const hit = a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1
    if (hit) problems.push(`${scene}: speech note crosses Continue`)
  }
  const desc = [...document.querySelectorAll('.overlay-chrome-card__desc')].find((el) =>
    (el.textContent || '').includes('The bar stays')
  )
  if (desc) {
    const text = (desc.textContent || '').trim()
    if (text !== 'The bar stays on screen.') problems.push(`${scene}: bar description ${text}`)
    if (getComputedStyle(desc).whiteSpace === 'nowrap') problems.push(`${scene}: bar description does not wrap`)
    if (desc.scrollHeight > desc.clientHeight + 1 || desc.scrollWidth > desc.clientWidth + 1) {
      problems.push(`${scene}: bar description clipped`)
    }
  }
  return problems
}

function scenePage(): string {
  return `<!doctype html><html><head><meta charset="utf-8"></head><body>
    <div id="root"></div>
    <script type="module">
    document.body.dataset.sceneStage = 'boot'
    try {
    const React = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { OnboardingCoachScene } = await import('/src/components/OnboardingCoachScene.tsx')
    const { OnboardingAppearance } = await import('/src/components/OnboardingAppearance.tsx')
    const { OnboardingOperatorName } = await import('/src/components/OnboardingOperatorName.tsx')
    const { OnboardingPersonaCard } = await import('/src/components/OnboardingPersonaCard.tsx')
    const { ONBOARDING_PERSONAS } = await import('/src/lib/persona-vibe.ts')
    const { KineticGrid } = await import('/src/components/onboarding/KineticGrid.tsx')
    const setup = await import('/src/components/OnboardingSetupFrame.tsx')
    const { SetupFrame, SetupRows, SetupFooter } = setup
    await import('/src/styles.css')
    const h = React.createElement
    const scene = new URLSearchParams(location.search).get('scene') || 'coach'
    const rootClass = 'onboard-root relative z-10 flex h-full w-full flex-col items-center ' +
      'overflow-hidden px-10 text-center'
    const chromeClass = 'onboard-tour-chrome onboard-scene-layer flex h-9 shrink-0 items-center justify-center pt-3'
    const slotClass = 'onboard-tour-slot onboard-scene-layer flex min-h-0 w-full flex-1 flex-col items-center gap-6'
    const shell = (child) => h('div', { className: 'onboard-stage' },
      h('div', { className: rootClass },
        h(KineticGrid),
        h('div', { className: chromeClass }),
        h('div', { className: slotClass }, child)))
    const note = 'On-device speech is downloading, 33%. You can continue; Listen starts when it is ready.'
    let child = null
    if (scene === 'coach') child = h(OnboardingCoachScene, { onContinue: () => {} })
    if (scene === 'appearance') {
      child = h(OnboardingAppearance, { value: 'bar', locked: false, onChange: () => {}, onContinue: () => {} })
    }
    if (scene === 'setup') {
      child = h(SetupFrame, null,
        h(SetupRows, null,
          h('div', { className: 'glass-strong rounded-[10px] px-3 py-1.5 text-left text-[13px]' }, 'On-device speech')),
        h('p', { className: 'onboard-setup-speech fade-up m-0 text-[11px] leading-snug' }, note),
        h(SetupFooter, null, h('button', { type: 'button', className: 'onboard-cta no-drag focus-ring' }, 'Continue')))
    }
    if (scene === 'surfaces') {
      child = h('div', { className: 'onboard-act4 flex flex-col items-center' },
        h(OnboardingOperatorName, { name: 'Ada', onName: () => {} }),
        h('div', { className: 'onboard-persona-row' }, ONBOARDING_PERSONAS.map((persona) =>
          h(OnboardingPersonaCard, {
            key: persona.id, persona, selected: persona.id === 'general', onPick: () => {}
          }))),
        h('div', { className: 'onboard-tell-stack flex flex-col items-center gap-4' },
          h('div', { className: 'onboard-tell-card' }, h('h3', null, 'Tell the room')),
          h('button', { type: 'button', className: 'onboard-cta' }, 'Continue')),
        h('button', { type: 'button', className: 'onboard-interview-chip' }, 'Consulting'),
        h('div', { className: 'onboard-interview-card' }, 'Workshop lead'))
    }
    createRoot(document.getElementById('root')).render(shell(child))
    document.body.dataset.sceneReady = '1'
    } catch (error) {
      document.body.dataset.sceneError = error instanceof Error ? error.message : 'load failed'
    }
    </script></body></html>`
}

function readyPage(): string {
  return `<!doctype html><html><head><meta charset="utf-8"></head><body>
    <div id="root"></div>
    <script type="module">
    document.body.dataset.readyStage = 'boot'
    try {
      window.toto = { relaunch: () => Promise.reject(new Error('relaunch refused')) }
      const React = await import('react')
      const { createRoot } = await import('react-dom/client')
      await import('/src/styles.css')
      const mod = await import('/src/components/OnboardingExperience.tsx')
      if (typeof mod.ActReady !== 'function') {
        document.body.dataset.readyError = 'missing'
      } else {
        createRoot(document.getElementById('root')).render(React.createElement(mod.ActReady, {
          mode: 'general',
          onFinish: () => new Promise(() => {}),
          asrReady: true,
          aiReady: true,
          asrHint: '',
          showAsrRetry: false,
          onRetryAsr: () => {},
          authReady: true,
          operatorName: 'Ada'
        }))
        document.body.dataset.readyBoot = '1'
      }
    } catch (error) {
      document.body.dataset.readyError = error instanceof Error ? error.message : 'load failed'
    }
    </script></body></html>`
}

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import { chromium, type Browser, type Page } from 'playwright'
import { createServer, type ViteDevServer } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

/**
 * 1280x720 onboarding layout. Continue and both coach choices stay inside the viewport and
 * receive the hit. Scene cards keep an opaque fill so the kinetic tiles cannot sit on them.
 */
describe('onboarding scene fit at 1280x720', () => {
  let server: ViteDevServer
  let browser: Browser
  let url: string

  beforeAll(async () => {
    const rendererRoot = resolve(__dirname, '../..')
    server = await createServer({
      root: rendererRoot,
      configFile: false,
      logLevel: 'silent',
      server: { host: '127.0.0.1', port: 0 },
      plugins: [
        {
          name: 'scene-fit-test-entry',
          configureServer(vite) {
            vite.middlewares.use(async (req, res, next) => {
              const path = req.url?.split('?')[0]
              if (path !== '/__scene_fit' && path !== '/__ready_explain') return next()
              const html =
                path === '/__ready_explain' ? readyPage() : scenePage()
              res.setHeader('content-type', 'text/html; charset=utf-8')
              res.end(await vite.transformIndexHtml(path, html))
            })
          }
        },
        react(),
        tailwindcss()
      ],
      resolve: { alias: { '@shared': resolve(__dirname, '../../../shared') } }
    })
    await server.listen()
    const address = server.httpServer?.address()
    if (!address || typeof address === 'string') throw new Error('scene fit test did not bind a port')
    url = `http://127.0.0.1:${address.port}`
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
      await page.goto(`${url}/__ready_explain`, { waitUntil: 'domcontentloaded', timeout: 60_000 })
      await page.waitForFunction(
        () => document.body.dataset.readyBoot === '1' || document.body.dataset.readyError,
        null,
        { timeout: 90_000 }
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
  await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await page.waitForFunction(
    () => document.body.dataset.sceneReady === '1' || document.body.dataset.sceneError,
    null,
    { timeout: 90_000 }
  )
  const sceneError = await page.evaluate(() => document.body.dataset.sceneError || '')
  if (sceneError) throw new Error(sceneError)
  if (errors.length > 0) throw new Error(errors.join('\n'))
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
    scene === 'coach' ? ['Turn on later', 'Turn on now', 'Continue'] : ['Continue']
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
  const opaque = [
    ...document.querySelectorAll(
      [
        '.onboard-persona',
        '.overlay-chrome-card',
        '.onboard-interview-card',
        '.onboard-interview-chip',
        '.onboard-coach-choice'
      ].join(',')
    )
  ]
  if (scene === 'coach') {
    for (const label of ['Turn on later', 'Turn on now']) {
      const choice = [...document.querySelectorAll('button')].find((el) => (el.textContent || '').trim() === label)
      if (!choice) problems.push(`${scene}: missing ${label}`)
    }
  }
  for (const el of opaque) {
    const name = String(el.className)
    const rect = el.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) continue
    if (rect.left < pad - 1 || rect.right > viewW - pad + 1) {
      problems.push(`${scene}: ${name} escapes scene padding`)
    }
    const frost =
      name.includes('onboard-persona--choice') ||
      name.includes('onboard-tell-card') ||
      name.includes('overlay-chrome-card') ||
      name.includes('onboard-coach-choice') ||
      name.includes('onboard-interview-chip')
    if (!frost && alphaOf(el) < 0.92) problems.push(`${scene}: ${name} alpha ${alphaOf(el)}`)
  }
  if (scene === 'surfaces') {
    const slot = document.querySelector('.onboard-tour-slot')
    if (slot && slot.scrollHeight > slot.clientHeight + 1) problems.push(`${scene}: tour scrolls`)
    const labels = [...document.querySelectorAll('.onboard-persona-label')].map((el) => (el.textContent || '').trim())
    const expected = [
      'General',
      'Meeting',
      'Sales',
      'Cold Calling',
      'Interview',
      'Recruiting',
      'Negotiation',
      'Presentation',
      'Support'
    ]
    if (labels.join(',') !== expected.join(',')) problems.push(`${scene}: choices ${labels.join(',')}`)
    const cont = [...document.querySelectorAll('button')].find((el) => (el.textContent || '').trim() === 'Continue')
    if (cont) {
      const rect = cont.getBoundingClientRect()
      if (rect.bottom > viewH + 1 || rect.top < -1) problems.push(`${scene}: Continue outside viewport`)
    }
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
    const { onboardingModeChoices } = await import('/src/lib/persona-vibe.ts')
    const tell = await import('/src/lib/onboarding-tell-the-room.ts')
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
      child = h(React.Fragment, null,
        h(OnboardingOperatorName, { name: 'Ada', onName: () => {} }),
        h('div', { className: 'onboard-act4 flex flex-col items-center' },
          h('div', { className: 'onboard-act4-heading flex flex-col items-center gap-2' },
            h('p', { className: 'onboard-act4-kicker' }, 'Last one'),
            h('h2', { className: 'onboard-act4-title' }, 'How should Métis show up?'),
            h('p', { className: 'onboard-act4-lead' }, 'One pick shapes how it listens and what it says next.')),
          h('div', { className: 'onboard-persona-row' }, onboardingModeChoices('general').map((persona) =>
            h(OnboardingPersonaCard, {
              key: persona.id, persona, selected: persona.id === 'general', choice: true, onPick: () => {}
            }))),
          h('div', { className: 'onboard-tell-stack flex flex-col items-center gap-4' },
            h('div', { className: 'onboard-glass onboard-tell-card' },
              h('h3', null, tell.TELL_THE_ROOM_TITLE),
              h('p', null, tell.TELL_THE_ROOM_LEAD),
              h('p', { className: 'onboard-tell-quote' }, tell.TELL_THE_ROOM_QUOTE),
              h('p', { className: 'onboard-tell-why' }, tell.TELL_THE_ROOM_WHY),
              h('label', { className: 'onboard-tell-check' }, tell.TELL_THE_ROOM_CHECKBOX)),
            h('button', { type: 'button', className: 'onboard-cta no-drag focus-ring' }, 'Continue'))))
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

import { mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { join, resolve } from 'node:path'
import { chromium, type Browser, type Page } from 'playwright'
import sharp from 'sharp'
import type { ViteDevServer } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { loadTestPage, startTestServer } from '../../../test-helpers/vite-test-server'

/**
 * Tony 2026-11-29: the animated kinetic bed stays visible. Scene roots and the cards
 * on them stay clear, so no darker purple plate covers the bed. Meeting-audio layout
 * and speech wrapping stay as proved at 1280x720.
 */
const SHOTS = join(tmpdir(), 'metis-onboarding-setup-visual', 'screenshots')
const EVIDENCE = join(tmpdir(), 'metis-onboarding-setup-visual', 'evidence')
const VIEW = { width: 1280, height: 720 }
const PLATES = [
  'hero',
  'problem',
  'reveal',
  'coach',
  'appearance',
  'setup',
  'personalize',
  'interview',
  'license',
  'ready'
] as const

describe('onboarding setup visual at 1280x720', () => {
  let server: ViteDevServer
  let browser: Browser
  let url: string

  beforeAll(async () => {
    mkdirSync(SHOTS, { recursive: true })
    mkdirSync(EVIDENCE, { recursive: true })
    const rendererRoot = resolve(__dirname, '../..')
    const started = await startTestServer(
      {
        root: rendererRoot,
        configFile: false,
        // Test files run in parallel; a shared dependency cache lets one server delete another's chunks.
        cacheDir: '../../node_modules/.vite-tests/setup-visual',
        logLevel: 'silent',
        plugins: [
          {
            name: 'setup-visual-entry',
            configureServer(vite) {
              vite.middlewares.use(async (req, res, next) => {
                const path = req.url?.split('?')[0]
                if (path !== '/__setup_visual') return next()
                res.setHeader('content-type', 'text/html; charset=utf-8')
                res.end(await vite.transformIndexHtml(path, visualPage()))
              })
            }
          },
          react(),
          tailwindcss()
        ],
        resolve: { alias: { '@shared': resolve(__dirname, '../../../shared') } }
      },
      [
        '/src/components/onboarding/KineticGrid.tsx',
        '/src/components/OnboardingCoachScene.tsx',
        '/src/components/OnboardingAppearance.tsx',
        '/src/components/OnboardingExperience.tsx',
        '/src/components/OnboardingOperatorName.tsx',
        '/src/components/OnboardingPersonaCard.tsx',
        '/src/components/CaptureRightRow.tsx',
        '/src/components/OnboardingSetupFrame.tsx',
        '/src/lib/persona-vibe.ts',
        '/src/styles.css'
      ]
    )
    server = started.server
    url = `${started.origin}/__setup_visual`
    browser = await launchChromium()
  }, 180_000)

  afterAll(async () => {
    await Promise.race([
      (async () => {
        await browser?.close()
        await server?.close()
      })(),
      new Promise((done) => setTimeout(done, 12_000))
    ])
  }, 20_000)

  it('lets the kinetic grid show through every scene root', async () => {
    const problems: string[] = []
    for (const scene of PLATES) {
      const page = await openVisual(browser, `${url}?kind=plate&scene=${scene}`)
      try {
        problems.push(...(await plateStyleProblems(page)).map((item) => `${scene}: ${item}`))
        const wide = await page.evaluate(() => {
          const root = document.querySelector('.onboard-tour-slot > *')
          return root ? root.getBoundingClientRect().width : 0
        })
        if (wide >= 400) {
          await page.waitForFunction(() => {
            const canvas = document.querySelector('.onboard-kinetic-grid canvas')
            if (!(canvas instanceof HTMLCanvasElement) || canvas.width < 10) return false
            const ctx = canvas.getContext('2d')
            if (!ctx) return false
            const x = Math.floor(canvas.width / 2)
            const y = Math.floor(canvas.height * 0.35)
            return ctx.getImageData(x, y, 1, 1).data[2] > 20
          })
        }
        await page.screenshot({ path: `${SHOTS}/plate-${scene}.png` })
        if (scene === 'personalize') {
          await page.setViewportSize({ width: VIEW.width, height: 1400 })
          await page.waitForFunction(() => {
            const canvas = document.querySelector('.onboard-kinetic-grid canvas')
            return canvas instanceof HTMLCanvasElement && canvas.height >= 1200
          })
        }
        await page.screenshot({ path: `${EVIDENCE}/onboarding-polish-3-${scene}.png` })
        if (scene === 'personalize') await page.setViewportSize(VIEW)
        const bleed = await gridBleed(page)
        if (wide >= 400 && bleed === 0) {
          problems.push(`${scene}: kinetic grid is hidden behind a ${Math.round(wide)}px scene root`)
        }
      } finally {
        await page.close()
      }
    }
    expect(problems).toEqual([])
  }, 240_000)

  it('lays the meeting-audio card out as one block', async () => {
    const page = await openVisual(browser, `${url}?kind=audio`)
    try {
      await page.screenshot({ path: `${SHOTS}/meeting-audio.png` })
      await page.screenshot({ path: `${EVIDENCE}/onboarding-polish-3-meeting-audio.png` })
      expect(await page.evaluate(audioProblems)).toEqual([])
    } finally {
      await page.close()
    }
  }, 120_000)

  it('wraps on-device speech status instead of ellipsizing it', async () => {
    const page = await openVisual(browser, `${url}?kind=speech`)
    try {
      await page.screenshot({ path: `${SHOTS}/speech-status.png` })
      await page.screenshot({ path: `${EVIDENCE}/onboarding-polish-3-speech-status.png` })
      expect(await page.evaluate(speechProblems)).toEqual([])
    } finally {
      await page.close()
    }
  }, 120_000)

  it('personalize step is one plate at 1280x720', async () => {
    const names = ['Ada', '', '   ', 'A'.repeat(80), 'Ada <note>']
    const problems: string[] = []
    for (const name of names) {
      const page = await openVisual(browser, `${url}?kind=plate&scene=personalize&name=${encodeURIComponent(name)}`)
      try {
        const found = await page.evaluate(personalizeLayoutProblems, name)
        problems.push(...found.map((item) => `name=${JSON.stringify(name)}: ${item}`))
      } finally {
        await page.close()
      }
    }
    expect(problems).toEqual([])
  }, 180_000)
})

async function launchChromium(): Promise<Browser> {
  try {
    return await chromium.launch({ headless: true })
  } catch {
    return await chromium.launch({ headless: true, channel: 'chrome' })
  }
}

async function openVisual(browser: Browser, target: string): Promise<Page> {
  const page = await browser.newPage({ viewport: VIEW, deviceScaleFactor: 1, reducedMotion: 'reduce' })
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  try {
    await loadTestPage(
      page,
      target,
      async () => {
        // Read sceneError inside waitForFunction, so that no reload can come between the wait and the read.
        const readyHandle = await page.waitForFunction(
          () => {
            const ready = document.body?.dataset.sceneReady === '1'
            const sceneError = document.body?.dataset.sceneError || ''
            if (!ready && !sceneError) return false
            return { sceneError }
          },
          null,
          { timeout: 90_000 }
        )
        const { sceneError } = (await readyHandle.jsonValue()) as { sceneError: string }
        await readyHandle.dispose()
        if (sceneError) throw new Error(sceneError)
        if (errors.length > 0) throw new Error(errors.join('\n'))
      },
      errors
    )
    await page.evaluate(() => document.fonts.ready)
    if (target.includes('kind=plate')) {
      await page.waitForFunction(
        () => {
          const canvas = document.querySelector('.onboard-kinetic-grid canvas')
          return canvas instanceof HTMLCanvasElement && canvas.width > 10
        },
        null,
        { timeout: 20_000 }
      )
    }
    return page
  } catch (error) {
    await page.close().catch(() => {})
    throw error
  }
}

async function plateStyleProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = []
    const alphaOf = (el: Element): number => {
      const match = /rgba?\(([^)]+)\)/.exec(getComputedStyle(el).backgroundColor)
      if (!match) return 1
      const parts = match[1].split(',').map((part) => Number(part.trim()))
      return parts.length < 4 || Number.isNaN(parts[3]) ? 1 : parts[3]
    }
    const kids = [...document.querySelectorAll('.onboard-tour-slot > *')]
    if (kids.length === 0) problems.push('scene root missing')
    for (const el of kids) {
      const rect = el.getBoundingClientRect()
      if (rect.width < 8 || rect.height < 8) continue
      const alpha = alphaOf(el)
      if (alpha > 0.02) problems.push(`scene root alpha ${alpha}`)
    }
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
    const cards = document.querySelectorAll(
      [
        '.onboard-persona',
        '.onboard-coach-choice',
        '[data-setup-scene] .glass-strong',
        '.onboard-tell-card',
        '.overlay-chrome-card',
        '.overlay-chrome-diagram',
        '.onboard-appearance-preview__bar'
      ].join(',')
    )
    for (const card of cards) {
      if (darkPurple(card) || darkImage(card)) problems.push(`darker purple ${card.className}`)
    }
    for (const el of document.querySelectorAll('.onboard-root *')) {
      if (darkImage(el)) problems.push(`dark gradient ${el.className}`)
    }
    const tell = document.querySelector('.onboard-tell-card')
    if (tell) {
      if (alphaOf(tell) > 0.02) problems.push(`tell card alpha ${alphaOf(tell)}`)
      const tellStyle = getComputedStyle(tell)
      const tellBlur = `${tellStyle.backdropFilter} ${tellStyle.getPropertyValue('-webkit-backdrop-filter')}`
      if (tellBlur.includes('blur')) problems.push('tell card blurs the bed')
    }
    const heading = document.querySelector('.onboard-act4-heading')
    if (heading && getComputedStyle(heading, '::before').content !== 'none') {
      problems.push('heading backdrop')
    }
    const card = document.querySelector('[data-setup-scene] .glass-strong')
    if (card) {
      const style = getComputedStyle(card)
      if (style.backgroundImage !== 'none') problems.push('setup card is not a solid fill')
      const blur = `${style.backdropFilter} ${style.getPropertyValue('-webkit-backdrop-filter')}`
      if (blur.includes('blur')) problems.push('setup card blurs the bed')
      if (darkPurple(card)) problems.push('setup card darker purple')
    }
    return problems
  })
}

async function gridBleed(page: Page): Promise<number> {
  const rects = await page.evaluate(() =>
    [...document.querySelectorAll('.onboard-tour-slot > *')]
      .map((el) => {
        const rect = el.getBoundingClientRect()
        return { x: rect.x, y: rect.y, w: rect.width, h: rect.height }
      })
      .filter((rect) => rect.w >= 8 && rect.h >= 8)
  )
  const withGrid = await rgba(await page.screenshot({ type: 'png' }))
  await page.evaluate(() => {
    const grid = document.querySelector('.onboard-kinetic-grid')
    if (grid instanceof HTMLElement) grid.style.visibility = 'hidden'
  })
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(0)))))
  const bare = await rgba(await page.screenshot({ type: 'png' }))
  let changed = 0
  for (const rect of rects) changed += diffCount(withGrid, bare, rect)
  return changed
}

async function rgba(png: Buffer): Promise<{ data: Buffer; width: number; height: number }> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height }
}

function diffCount(
  a: { data: Buffer; width: number; height: number },
  b: { data: Buffer; width: number; height: number },
  rect: { x: number; y: number; w: number; h: number }
): number {
  if (a.width !== b.width || a.height !== b.height) return 1
  const inset = 3
  const x0 = Math.max(0, Math.floor(rect.x) + inset)
  const y0 = Math.max(0, Math.floor(rect.y) + inset)
  const x1 = Math.min(a.width, Math.ceil(rect.x + rect.w) - inset)
  const y1 = Math.min(a.height, Math.ceil(rect.y + rect.h) - inset)
  let changed = 0
  for (let y = y0; y < y1; y += 2) {
    for (let x = x0; x < x1; x += 2) {
      const i = (y * a.width + x) * 4
      const delta = Math.max(
        Math.abs(a.data[i] - b.data[i]),
        Math.abs(a.data[i + 1] - b.data[i + 1]),
        Math.abs(a.data[i + 2] - b.data[i + 2])
      )
      if (delta > 24) changed += 1
    }
  }
  return changed
}

function audioProblems(): string[] {
  const problems: string[] = []
  const box = (el: Element): DOMRect => el.getBoundingClientRect()
  const card = document.querySelector('[data-audio-card]')
  const root = card?.querySelector('[data-capture-right]')
  if (!card || !root) return ['meeting-audio card missing']
  const dot = root.querySelector('span[aria-hidden="true"]')
  const status = [...root.querySelectorAll('span')].find((el) => (el.textContent || '').trim() === 'Needs your OK')
  const hint = root.querySelector('[data-capture-hint]')
  const button = [...root.querySelectorAll('button')].find(
    (el) => (el.textContent || '').trim() === 'Open System Settings'
  )
  const toggle = card.querySelector('[data-screen-toggle]')
  if (!dot || !status || !hint || !button || !toggle) return ['meeting-audio pieces missing']
  const dotBox = box(dot)
  const statusBox = box(status)
  const hintBox = box(hint)
  const buttonBox = box(button)
  const toggleBox = box(toggle)
  if (Math.abs(dotBox.top + dotBox.height / 2 - (statusBox.top + statusBox.height / 2)) > 6) {
    problems.push('status dot is not on the Needs your OK line')
  }
  if (statusBox.left > dotBox.right + 20) problems.push('Needs your OK floats away from its dot')
  if (Math.abs(hintBox.left - statusBox.left) > 2) problems.push('instruction is not aligned with Needs your OK')
  if (hintBox.top < statusBox.bottom - 1) problems.push('instruction overlaps the status line')
  if (buttonBox.top < hintBox.bottom - 1) problems.push('button overlaps the instruction')
  const gapStatus = hintBox.top - statusBox.bottom
  const gapButton = buttonBox.top - hintBox.bottom
  if (gapStatus < 2 || gapButton < 2 || Math.abs(gapStatus - gapButton) > 4) {
    problems.push(`uneven gaps status ${gapStatus} button ${gapButton}`)
  }
  if (toggleBox.top < buttonBox.bottom - 1) problems.push('screen toggle overlaps the button')
  if (hint.scrollWidth > hint.clientWidth + 1 || hint.scrollHeight > hint.clientHeight + 1) {
    problems.push('instruction text is clipped')
  }
  const empty = document.querySelector('[data-audio-empty]')
  const emptyStatus = [...(empty?.querySelectorAll('span') || [])].find(
    (el) => (el.textContent || '').trim() === 'Needs your OK'
  )
  const emptyButton = empty?.querySelector('button')
  if (emptyStatus && emptyButton) {
    const hole = box(emptyButton).top - box(emptyStatus).bottom
    if (hole > 16) problems.push(`empty hint leaves a ${hole}px hole`)
  }
  const settings = document.querySelector('[data-settings-row]')
  const settingsLabel = [...(settings?.querySelectorAll('span') || [])].find(
    (el) => (el.textContent || '').trim() === 'Screen'
  )
  const settingsStatus = [...(settings?.querySelectorAll('span') || [])].find(
    (el) => (el.textContent || '').trim() === 'Needs your OK'
  )
  const labelBox = settingsLabel?.getBoundingClientRect()
  const statusEdge = settingsStatus?.getBoundingClientRect().left ?? 0
  if (!settingsLabel || !settingsStatus || !labelBox || statusEdge < labelBox.right) {
    problems.push('settings row no longer keeps its status on the right')
  }
  return problems
}

function personalizeLayoutProblems(expectedName: string): string[] {
  const boxOf = (el: Element) => {
    const rect = el.getBoundingClientRect()
    return { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left, height: rect.height }
  }
  const above = (upper: LayoutBox, lower: LayoutBox) =>
    upper.bottom <= lower.top + 1 && upper.right > lower.left + 1 && upper.left < lower.right - 1
  const overlaps = (a: LayoutBox, b: LayoutBox) =>
    a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1
  const problems: string[] = []
  const slot = document.querySelector('.onboard-tour-slot')
  if (!slot) return ['tour slot missing']
  const gap = getComputedStyle(slot).rowGap
  if (gap !== '24px') problems.push(`slot gap ${gap}`)
  const plates = [...slot.children].filter((el) => {
    const rect = el.getBoundingClientRect()
    return rect.width >= 8 && rect.height >= 8
  })
  if (plates.length !== 1) problems.push(`plates ${plates.length}`)
  const plate = plates[0]
  if (plate) {
    const match = /rgba?\(([^)]+)\)/.exec(getComputedStyle(plate).backgroundColor)
    const parts = match ? match[1].split(',').map((part) => Number(part.trim())) : []
    const alpha = parts.length < 4 || Number.isNaN(parts[3]) ? 1 : parts[3]
    if (alpha > 0.02) problems.push(`plate alpha ${alpha}`)
  }
  const captions = [...slot.querySelectorAll('span')].filter((el) => (el.textContent || '').trim() === 'Your name')
  if (captions.length !== 1) problems.push(`name captions ${captions.length}`)
  const input = slot.querySelector('input')
  if (!(input instanceof HTMLInputElement) || input.value !== expectedName) {
    const seen = input instanceof HTMLInputElement ? JSON.stringify(input.value) : 'missing'
    problems.push(`name value ${seen}`)
  }
  const caption = captions[0]
  const heading = slot.querySelector('.onboard-act4-heading')
  const row = slot.querySelector('.onboard-persona-row')
  const card = slot.querySelector('.onboard-persona')
  if (!heading || !row || !card || !caption || !plate) {
    problems.push('name, heading, or card missing')
    return problems
  }
  if (!plate.contains(caption) || !plate.contains(heading) || !plate.contains(card)) {
    problems.push('name, heading, and card are not on one plate')
  }
  const headingStyle = getComputedStyle(heading)
  if (headingStyle.backgroundColor !== 'rgba(0, 0, 0, 0)' && headingStyle.backgroundColor !== 'transparent') {
    problems.push(`heading fill ${headingStyle.backgroundColor}`)
  }
  const light = getComputedStyle(heading, '::before')
  if (light.content !== 'none') problems.push(`heading backdrop ${light.content}`)
  const title = heading.querySelector('.onboard-act4-title')
  if (title && (title.scrollWidth > title.clientWidth + 1 || title.scrollHeight > title.clientHeight + 1)) {
    problems.push('heading title clipped')
  }
  const captionBox = boxOf(caption)
  const headingBox = boxOf(heading)
  const cardBox = boxOf(row)
  if (captionBox.height < 8 || headingBox.height < 8 || cardBox.height < 8) {
    problems.push('name, heading, or card has no box')
  }
  if (!above(captionBox, headingBox)) problems.push('name caption is not fully above the heading')
  if (!above(headingBox, cardBox)) problems.push('heading is not fully above the mode cards')
  if (overlaps(captionBox, headingBox) || overlaps(captionBox, cardBox) || overlaps(headingBox, cardBox)) {
    problems.push('name caption, heading, or mode cards overlap')
  }
  const act = slot.querySelector('.onboard-act4')
  if (act && getComputedStyle(act).transform !== 'none') problems.push('act 4 is shifted over the name')
  if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) problems.push('reduced motion was not applied')
  return problems
}

type LayoutBox = { top: number; right: number; bottom: number; left: number; height: number }

function speechProblems(): string[] {
  const problems: string[] = []
  const full = 'Ready. Listening works on this computer, offline too.'
  const nodes = [...document.querySelectorAll('[data-setup-status]')]
  if (nodes.length < 3) problems.push(`expected three status lines, saw ${nodes.length}`)
  const owner = nodes.find((el) => (el.textContent || '').includes(full))
  if (!owner) problems.push('on-device speech status is missing its full sentence')
  for (const el of nodes) {
    const style = getComputedStyle(el)
    const text = (el.textContent || '').trim()
    if (style.textOverflow === 'ellipsis' || style.whiteSpace === 'nowrap') {
      problems.push(`ellipsis on ${text.slice(0, 32)}`)
    }
    if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) {
      problems.push(`clipped ${text.slice(0, 32)}`)
    }
    const card = el.closest('[data-row]')
    if (card && el.getBoundingClientRect().right > card.getBoundingClientRect().right + 1) {
      problems.push(`overflows the card ${text.slice(0, 32)}`)
    }
  }
  const short = nodes.find((el) => (el.textContent || '').trim() === 'ready')
  if (short && short.getBoundingClientRect().height > 22) problems.push('a short status wrapped onto extra lines')
  return problems
}

function visualPage(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    html, body, #root { margin: 0; height: 100%; background: #05010a; }
    *, *::before, *::after { animation: none !important; transition: none !important; }
  </style></head><body><div id="root"></div><script type="module">
    const params = new URLSearchParams(location.search)
    const kind = params.get('kind') || 'plate'
    const scene = params.get('scene') || 'coach'
    try {
      const React = await import('react')
      const { createRoot } = await import('react-dom/client')
      const h = React.createElement
      await import('/src/styles.css')
      const { KineticGrid } = await import('/src/components/onboarding/KineticGrid.tsx')
      const rootClass = 'onboard-root relative flex h-full w-full flex-col items-center ' +
        'overflow-hidden px-10 text-center'
      const slotClass = 'onboard-tour-slot onboard-scene-layer flex min-h-0 w-full flex-1 ' +
        'flex-col items-center gap-6'
      const shell = (child) => h('div', { className: 'onboard-stage' },
        h('div', { className: rootClass }, h(KineticGrid), h('div', { className: slotClass }, child)))
      let child = null
      if (kind === 'plate') child = await plateChild(h, scene)
      if (kind === 'audio') child = await audioChild(h)
      if (kind === 'speech') child = await speechChild(h)
      createRoot(document.getElementById('root')).render(shell(child))
      document.body.dataset.sceneReady = '1'
    } catch (error) {
      document.body.dataset.sceneError = error instanceof Error ? error.message : 'load failed'
      document.body.dataset.sceneReady = '1'
    }

    async function plateChild(h, scene) {
      if (scene === 'hero') {
        return h('div', { className: 'hero-welcome flex flex-col items-center gap-5' },
          h('h1', { className: 'hero-wordmark' }, 'Métis'),
          h('p', { className: 'hero-tagline' }, 'Your on-device meeting copilot.'),
          h('button', { type: 'button', className: 'onboard-cta' }, 'Next'))
      }
      if (scene === 'problem') {
        return h('div', { className: 'onboard-post-lady flex flex-col items-center gap-8' },
          h('p', { className: 'm-0 text-[22px]' }, "You're in the meeting."),
          h('button', { type: 'button', className: 'onboard-cta' }, 'Continue'))
      }
      if (scene === 'reveal') {
        return h('div', { className: 'flex min-h-0 w-full max-w-[880px] flex-col items-center gap-4' },
          h('h2', { className: 'm-0 text-[24px]' }, 'Here is what that looks like.'),
          h('p', { className: 'm-0 text-[13px]' }, 'Scripted example. No recording or desktop actions.'))
      }
      if (scene === 'coach') {
        const { OnboardingCoachScene } = await import('/src/components/OnboardingCoachScene.tsx')
        return h(OnboardingCoachScene, { onContinue: () => {} })
      }
      if (scene === 'appearance') {
        const { OnboardingAppearance } = await import('/src/components/OnboardingAppearance.tsx')
        return h(OnboardingAppearance, { value: 'bar', locked: false, onChange: () => {}, onContinue: () => {} })
      }
      if (scene === 'setup') return setupSurface(h)
      if (scene === 'personalize') return personalizeSurface(h)
      if (scene === 'interview') {
        return h('div', { className: 'onboard-interview flex flex-col items-center gap-5' },
          h('h2', { className: 'onboard-act4-title' }, 'What do you do?'),
          h('p', { className: 'onboard-act4-lead' }, '1 of 4'))
      }
      if (scene === 'license') {
        return h('div', { className: 'scene-enter flex flex-col items-center gap-6' },
          h('h2', { className: 'm-0 text-[22px]' }, 'Activate your license'),
          h('p', { className: 'm-0 max-w-[380px] text-[13px]' }, 'Paste the key you were given.'))
      }
      const mod = await import('/src/components/OnboardingExperience.tsx')
      window.toto = { relaunch: () => Promise.resolve() }
      return h(mod.ActReady, {
        mode: 'general', onFinish: () => new Promise(() => {}), asrReady: true, aiReady: true, asrHint: '',
        showAsrRetry: false, onRetryAsr: () => {}, authReady: true, operatorName: 'Ada'
      })
    }

    function setupSurface(h) {
      const privacy = 'Metis only starts listening when you press Listen and tell the room. ' +
        'Nothing is captured before that.'
      return h('div', {
        className: 'scene-enter flex max-h-[calc(100vh-72px)] w-full max-w-[440px] flex-col items-center gap-2',
        'data-setup-scene': ''
      },
        h('h2', { className: 'm-0 text-[20px] font-semibold' }, 'Your setup'),
        h('div', { className: 'glass-strong w-full rounded-[10px] px-3 py-1.5 text-left text-[13px]' },
          'On-device speech'),
        h('p', { className: 'm-0 text-center text-[11px] leading-snug' }, privacy),
        h('button', { type: 'button', className: 'onboard-cta' }, 'Continue'))
    }

    async function personalizeSurface(h) {
      const { OnboardingOperatorName } = await import('/src/components/OnboardingOperatorName.tsx')
      const { OnboardingPersonaCard } = await import('/src/components/OnboardingPersonaCard.tsx')
      const { ONBOARDING_PERSONAS } = await import('/src/lib/persona-vibe.ts')
      const { TellTheRoomCard } = await import('/src/components/OnboardingExperience.tsx')
      const name = params.get('name') ?? 'Ada'
      return h('div', { className: 'scene-enter onboard-act4 flex flex-col items-center' },
        h(OnboardingOperatorName, { name, onName: () => {}, showDefinition: true }),
        h('div', { className: 'onboard-act4-heading flex flex-col items-center gap-2' },
          h('p', { className: 'onboard-act4-kicker' }, 'Last one'),
          h('h2', { className: 'onboard-act4-title' }, 'How should Métis show up?')),
        h('div', { className: 'onboard-persona-row' },
          ...ONBOARDING_PERSONAS.map((persona) => h(OnboardingPersonaCard, {
            persona, selected: persona.id === 'general', onPick: () => {}
          }))),
        h('div', { className: 'onboard-tell-stack flex flex-col items-center gap-4' },
          h(TellTheRoomCard, { consent: false, onConsent: () => {} }),
          h('button', { type: 'button', className: 'onboard-cta' }, 'Continue')))
    }

    async function audioChild(h) {
      const { CaptureRightRowView } = await import('/src/components/CaptureRightRow.tsx')
      const { SetupFrame } = await import('/src/components/OnboardingSetupFrame.tsx')
      const row = {
        kind: 'screen', label: 'Screen', status: 'needs-ok', statusText: 'Needs your OK', fix: 'open-settings',
        buttonLabel: 'Open System Settings', hint: 'Turn on Metis, then come back.'
      }
      const empty = { ...row, hint: null }
      const settings = { ...row, label: 'Screen' }
      const toggleText = 'Let Metis see your screen when you ask (on by default, your call).'
      const card = (extra, body) => h('div', {
        className: 'w-full rounded-[10px] px-3 py-1.5 text-left ' + extra.className,
        ...extra.attr
      }, h('p', { className: 'm-0 text-[13px]' }, 'Meeting audio & screen'), body)
      return h(SetupFrame, null,
        card(
          { className: '', attr: { 'data-audio-card': '' } },
          h('div', null,
            h(CaptureRightRowView, {
              row, busy: false, onFix: () => {}, variant: 'onboarding', hideLabel: true, stacked: true
            }),
            h('div', {
              'data-screen-toggle': '',
              className: 'mt-1.5 flex items-center justify-between gap-2 border-t border-white/10 pt-1.5'
            },
              h('span', { className: 'text-[11px] leading-snug' }, toggleText),
              h('span', { className: 'h-5 w-9 shrink-0 rounded-full bg-white/20' })))
        ),
        h('div', { 'data-audio-empty': '', className: 'w-full' },
          h(CaptureRightRowView, {
            row: empty, busy: false, onFix: () => {}, variant: 'onboarding', hideLabel: true, stacked: true
          })),
        h('div', { 'data-settings-row': '', className: 'w-full' },
          h(CaptureRightRowView, { row: settings, busy: false, onFix: () => {}, variant: 'settings' })))
    }

    async function speechChild(h) {
      const frame = await import('/src/components/OnboardingSetupFrame.tsx')
      if (typeof frame.SetupStatusLine !== 'function') throw new Error('SetupStatusLine missing')
      const { SetupFrame, SetupRows, SETUP_ROW_CLASS, SetupStatusLine } = frame
      const full = 'Ready. Listening works on this computer, offline too.'
      const token = 'Ready. Listeningworksonthiscomputerwithoutspacesofflinetoo'
      const row = (key, label, detail) => h('div', { className: SETUP_ROW_CLASS, 'data-row': key },
        h('span', { className: 'mt-0.5 inline-block h-4 w-4 shrink-0' }),
        h('div', { className: 'min-w-0 flex-1' }, h(SetupStatusLine, { label, detail })),
        h('span', { className: 'mt-0.5 inline-block h-4 w-4 shrink-0' }))
      return h(SetupFrame, null, h(SetupRows, null,
        row('asr', 'On-device speech', full),
        row('token', 'On-device speech', token),
        row('mic', 'Microphone', 'ready')))
    }
  </script></body></html>`
}

describe('personalize step is one plate in source', () => {
  const experienceExt = 'ts' + 'x'
  const experience = readFileSync(new URL(`./OnboardingExperience.${experienceExt}`, import.meta.url), 'utf8')
  const css = readFileSync(new URL('../styles/onboarding-scenes.css', import.meta.url), 'utf8')

  it('nests the name field inside the act 4 plate, above the heading', () => {
    const personalize = experience.slice(experience.indexOf("scene === 'personalize'"))
    const block = personalize.slice(0, personalize.indexOf("scene === 'interview'"))
    const openAt = block.indexOf('onboard-act4 ')
    const nameAt = block.indexOf('<OnboardingOperatorName')
    const headingAt = block.indexOf('onboard-act4-heading')
    expect(openAt).toBeGreaterThan(-1)
    expect(nameAt).toBeGreaterThan(openAt)
    expect(headingAt).toBeGreaterThan(nameAt)
    expect(block.split('<OnboardingOperatorName').length - 1).toBe(1)
    const slotStart = experience.indexOf('onboard-tour-slot onboard-scene-layer')
    const between = experience.slice(slotStart, experience.indexOf("scene === 'personalize'"))
    expect(between).toContain("scene !== 'personalize'")
    expect(between).toContain('<OnboardingOperatorName')
  })

  it('does not paint a heading backdrop behind act 4', () => {
    expect(css).not.toMatch(/\.onboard-act4-heading::before/)
    const start = css.indexOf('.onboard-act4-heading {')
    const headingRule = css.slice(start, css.indexOf('}', start))
    expect(headingRule).not.toMatch(/background\s*:/)
    expect(headingRule).not.toMatch(/overflow:\s*(hidden|clip)/)
  })

  it('keeps sign-in chrome, the coach slide, and the speech-pack fail-open', () => {
    const controls = experience.match(/<OnboardingWindowControls \/>/g) ?? []
    expect(controls).toHaveLength(2)
    const coachAt = experience.indexOf("scene === 'coach'")
    const coach = experience.slice(coachAt)
    const sceneAt = coach.indexOf('<OnboardingCoachScene')
    const slideAt = coach.indexOf('<OnboardingCoachShowcase />')
    expect(sceneAt).toBeGreaterThan(-1)
    expect(slideAt).toBeGreaterThan(sceneAt)
    expect(experience).toContain("scene === 'coach' ? ' onboard-root--coach'")
    expect(experience).toContain('onBack={() => setScene(sceneBeforeReveal())}')
    expect(experience).toContain('speech pack bridge missing')
    expect(experience).toMatch(/Promise\.resolve\(\)\s*\.then/)
    const readAt = experience.indexOf('window.toto?.speechPackState')
    const guardAt = experience.indexOf("typeof read !== 'function'")
    expect(readAt).toBeGreaterThan(-1)
    expect(guardAt).toBeGreaterThan(readAt)
    expect(experience).not.toMatch(/window\.toto\s*\.speechPackState\s*\(/)
    expect(experience).toContain('clearTimeout(timeout)')
    const joined =
      'className="onboard-root relative z-10 flex h-full w-full select-none flex-col ' +
      'items-center overflow-hidden px-10 text-center"'
    expect(experience).not.toContain(joined)
    expect(css).toContain('.onboard-window-controls {')
    expect(css).toContain('.onboard-mute.onboard-window-btn {')
    const mute = css.slice(css.indexOf('.onboard-mute {'), css.indexOf('.onboard-mute:hover'))
    expect(mute).toContain('right: 172px;')
  })
})

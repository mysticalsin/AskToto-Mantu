/**
 * The close control sits in the window's top-left corner on every onboarding step.
 */
import { createServer, type ViteDevServer } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { chromium, type Browser, type Page } from 'playwright'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const rendererRoot = resolve(__dirname, '../..')
const html = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0">
<div id="root"></div>
<script type="module">
import React from 'react'
import { createRoot } from 'react-dom/client'
import { HeroWelcome } from '/src/components/OnboardingWelcomeScene.tsx'
import { OnboardingClose } from '/src/components/OnboardingClose.tsx'
import { signedInProfileStep } from '/src/components/OnboardingProfileConfirm.tsx'
import { OnboardingSetMeUp } from '/src/components/OnboardingSetMeUp.tsx'
import { SignInWall } from '/src/components/SignInWall.tsx'
import '/src/styles.css'
const screen = new URLSearchParams(location.search).get('screen')
const stage = (child) => React.createElement('div', { className: 'onboard-stage onboard-stage--portal-open' }, child)
const welcome = stage(React.createElement(React.Fragment, null,
  React.createElement(HeroWelcome, { onBegin: () => {} }),
  React.createElement(OnboardingClose, { bindEscape: false, onClose: () => {} })))
const confirm = stage(signedInProfileStep({
  confirmed: false,
  setConfirmed: () => {},
  settings: { profile: { name: 'Ada Example', role: 'Guide', company: '', resume: '', jobDescription: '', notes: '' } },
  accountName: 'Ada Example',
  signedIn: true,
  patch: async (next) => next
}))
const setup = stage(React.createElement(React.Fragment, null,
  React.createElement(OnboardingClose, { bindEscape: false, onClose: () => {} }),
  React.createElement(OnboardingSetMeUp, { onFinished: () => {} })))
const wall = stage(React.createElement(SignInWall, {
  status: { configured: true, signedIn: false, enforced: true, domain: 'example.com', orgLock: false },
  allowSkip: true,
  onSignIn: async () => ({ ok: false, configured: true })
}))
const view = { welcome, confirm, setup, wall }[screen]
createRoot(document.getElementById('root')).render(view)
</script></body></html>`

describe('close control stays in the window corner', () => {
  let server: ViteDevServer
  let browser: Browser
  let url: string

  beforeAll(async () => {
    server = await createServer({
      root: rendererRoot,
      configFile: false,
      server: { host: '127.0.0.1', port: 0 },
      plugins: [
        {
          name: 'close-layout',
          configureServer(vite) {
            vite.middlewares.use('/close-layout', async (req, res) => {
              res.setHeader('content-type', 'text/html; charset=utf-8')
              res.end(await vite.transformIndexHtml(req.url || '/close-layout', html))
            })
          }
        },
        react(),
        tailwindcss()
      ],
      resolve: { alias: { '@shared': resolve(rendererRoot, '../shared') } }
    })
    await server.listen()
    const address = server.httpServer?.address()
    if (!address || typeof address === 'string') throw new Error('close layout server did not bind')
    url = `http://127.0.0.1:${address.port}/close-layout`
    browser = await chromium.launch({ headless: true })
  }, 30_000)

  afterAll(async () => {
    await browser?.close()
    await server?.close()
  })

  async function corner(page: Page): Promise<{ x: number; y: number }> {
    const box = await page.locator('[aria-label="Close onboarding"]').boundingBox()
    expect(box).toBeTruthy()
    return { x: box!.x, y: box!.y }
  }

  it.each(['welcome', 'confirm', 'setup', 'wall'])('%s close is within 48 px of the top-left', async (screen) => {
    const page = await browser.newPage({ viewport: { width: 900, height: 640 } })
    try {
      await page.goto(`${url}?screen=${screen}`)
      await page.locator('[aria-label="Close onboarding"]').waitFor({ state: 'visible' })
      const box = await corner(page)
      expect(box.x).toBeLessThanOrEqual(48)
      expect(box.y).toBeLessThanOrEqual(48)
    } finally {
      await page.close()
    }
  })
})

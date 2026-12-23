/**
 * One way to serve a browser test's page from Vite: its dependencies are found up front, the server has settled before
 * a page asks, and a page load that fails gets one fresh try. Never an assertion.
 */
import { resolve } from 'node:path'
import type { Page } from 'playwright'
import { createServer, type InlineConfig, type ViteDevServer } from 'vite'

/** The renderer build's aliases. Without all of them the dependency scan stops and finds nothing. */
const ALIASES = {
  '@shared': resolve(__dirname, '../shared'),
  '@settings-tabs': resolve(__dirname, '../renderer/src/features/settings/settings-tabs-lazy.tsx')
}

/** What the pages written inside the tests import themselves. */
const PAGE_DEPENDENCIES = ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime']

/** Failures of the transport or the server while a page loads. */
const LOAD_FAILURE =
  /Failed to fetch dynamically imported module|Outdated Optimize Dep|Execution context was destroyed|net::ERR_|Timeout \d+ms exceeded/

/** `modules` are the source files the test's page imports, as the page names them ('/src/...'). */
export async function startTestServer(
  config: InlineConfig,
  modules: readonly string[]
): Promise<{ server: ViteDevServer; origin: string }> {
  const server = await createServer({
    ...config,
    resolve: { alias: ALIASES },
    // The test writes its page itself, so Vite cannot find these imports alone: a late find reloads the page.
    optimizeDeps: {
      entries: modules.filter((module) => !module.endsWith('.css')).map((module) => module.slice(1)),
      include: PAGE_DEPENDENCIES
    },
    server: { host: '127.0.0.1', port: 0, hmr: false, watch: null }
  })
  await server.listen()
  await server.environments.client.depsOptimizer?.scanProcessing
  await Promise.all(modules.map((module) => server.warmupRequest(module)))
  await server.waitForRequestsIdle()
  const address = server.httpServer?.address()
  if (!address || typeof address === 'string') throw new Error('the test server did not bind a port')
  return { server, origin: `http://127.0.0.1:${address.port}` }
}

/**
 * Opens `target` and waits until it is ready. `ready` only waits and reports load errors; it asserts nothing.
 * `errors`, when given, is emptied before the second try.
 */
export async function loadTestPage(
  page: Page,
  target: string,
  ready: () => Promise<unknown>,
  errors: string[] = []
): Promise<void> {
  const load = async (): Promise<void> => {
    await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    await ready()
  }
  try {
    await load()
  } catch (error) {
    if (!LOAD_FAILURE.test(error instanceof Error ? error.message : String(error))) throw error
    errors.length = 0
    await load()
  }
}

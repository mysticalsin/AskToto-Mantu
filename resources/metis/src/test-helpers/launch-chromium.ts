import type { Browser, LaunchOptions } from 'playwright'

export type ChromiumLaunch = (options?: LaunchOptions) => Promise<Browser>

const FALLBACK_CHANNELS = ['chrome', 'msedge'] as const

/** True when Playwright has no browser build for this revision in the configured cache. */
export function missingChromiumExecutable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return message.includes("Executable doesn't exist")
}

/**
 * Launch headless Chromium. CI installs Playwright's pinned build. A sandbox whose cache has no
 * revision falls back to an installed Chrome or Edge channel, and still fails if neither exists.
 */
export async function launchChromium(
  options: LaunchOptions = {},
  launch?: ChromiumLaunch,
  channels: readonly (typeof FALLBACK_CHANNELS)[number][] = process.platform === 'win32'
    ? ['chrome', 'msedge']
    : ['chrome']
): Promise<Browser> {
  const launchImpl = launch ?? (await defaultLaunch())
  const requested: LaunchOptions = { headless: true, ...options }
  try {
    return await launchImpl(requested)
  } catch (error) {
    if (requested.channel || !missingChromiumExecutable(error)) throw error
    let last = error
    for (const channel of channels) {
      try {
        return await launchImpl({ ...requested, channel })
      } catch (fallbackError) {
        last = fallbackError
        if (!missingChromiumExecutable(fallbackError)) throw fallbackError
      }
    }
    const first = error instanceof Error ? error.message : String(error)
    const second = last instanceof Error ? last.message : String(last)
    throw new Error(`Chromium launch failed.\n${first}\nBrowser channel fallback failed.\n${second}`)
  }
}

async function defaultLaunch(): Promise<ChromiumLaunch> {
  const { chromium } = await import('playwright')
  return (options) => chromium.launch(options)
}

type BrowserProcess = { kill: (signal: NodeJS.Signals) => boolean }
type BrowserWithProcess = Browser & { process?: () => BrowserProcess | null }

/** Close a launched browser. A stuck Chrome channel is killed so the suite hook cannot hang. */
export async function closeChromium(browser: Browser | undefined, killAfterMs = 5_000): Promise<void> {
  if (!browser) return
  const proc = (browser as BrowserWithProcess).process?.() ?? null
  let killed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const closing = Promise.resolve()
    .then(() => browser.close())
    .then(
      () => undefined,
      (error: unknown) => {
        if (killed) return
        throw error
      }
    )
  const force = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      killed = true
      try {
        proc?.kill('SIGKILL')
      } catch {
        // The process already exited.
      }
      resolve()
    }, killAfterMs)
  })
  try {
    await Promise.race([closing, force])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readModuleSource } from '../test-helpers/module-source'

vi.mock('electron')
vi.mock('./store', () => ({ getSettings: () => ({ contentProtection: true }) }))

async function drain(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve))
}

describe('intelligence.ts wires window.open through the overlay allow-list', () => {
  it('calls openExternalLink and drops the https-only regex', () => {
    const text = readModuleSource(__dirname, './intelligence').text
    expect(text).toContain('openExternalLink(url')
    expect(text).toMatch(/action:\s*'deny'/)
    expect(text).not.toContain('/^https:\\/\\/')
  })
})

describe('Intelligence window.open (MF-98)', () => {
  let bundle = ''
  let previousResources: string | undefined
  let openHandler: ((details: { url: string }) => { action: string }) | null = null
  let navigate: ((event: { preventDefault(): void }) => void) | null = null

  beforeEach(async () => {
    vi.resetModules()
    openHandler = null
    navigate = null
    const electron = await import('electron')
    vi.mocked(electron.shell.openExternal).mockClear()
    vi.mocked(electron.shell.openExternal).mockResolvedValue(undefined)
    bundle = mkdtempSync(join(tmpdir(), 'asktoto-intel-links-'))
    mkdirSync(join(bundle, 'intelligence'), { recursive: true })
    writeFileSync(join(bundle, 'intelligence', 'index.html'), '<!doctype html>', 'utf8')
    previousResources = process.resourcesPath
    ;(process as { resourcesPath?: string }).resourcesPath = bundle
    ;(electron.app as { getAppPath?: () => string }).getAppPath = () => bundle
    ;(electron.BrowserWindow as unknown as ReturnType<typeof vi.fn>).mockImplementation(function () {
      return {
        isDestroyed: () => false,
        destroy: vi.fn(),
        setContentProtection: vi.fn(),
        show: vi.fn(),
        focus: vi.fn(),
        on: vi.fn(),
        loadFile: vi.fn(() => Promise.resolve()),
        webContents: {
          setWindowOpenHandler: (handler: typeof openHandler): void => {
            openHandler = handler
          },
          on: (event: string, fn: (event: { preventDefault(): void }) => void): void => {
            if (event === 'will-navigate') navigate = fn
          },
          getURL: () => pathToFileURL(join(bundle, 'intelligence', 'index.html')).href
        }
      }
    })
  })

  afterEach(() => {
    const proc = process as { resourcesPath?: string }
    if (previousResources === undefined) delete proc.resourcesPath
    else proc.resourcesPath = previousResources
    if (bundle) rmSync(bundle, { recursive: true, force: true })
  })

  async function openWindow(): Promise<(details: { url: string }) => { action: string }> {
    const intel = await import('./intelligence')
    expect(intel.openIntelligenceWindow()).toEqual({ ok: true })
    if (!openHandler) throw new Error('window open handler was not installed')
    return openHandler
  }

  it.each([
    'https://u:p@example.com',
    'https://user@example.com',
    'https://:p@example.com',
    'https://user:@example.com',
    'https://example.com%2f@evil.example/x',
    'https://good.example@evil.example/x',
    'https://user:pass@[::1]/a',
    'HTTPS://U:P@Example.COM/a',
    'https://%00@example.com',
    'https://example.com\t@evil.com'
  ])('window.open(%s) opens nothing', async (url) => {
    const open = await openWindow()
    const electron = await import('electron')
    expect(open({ url })).toEqual({ action: 'deny' })
    await drain()
    expect(electron.shell.openExternal).not.toHaveBeenCalled()
  })

  it('javascript:, file: and http: open nothing; a plain https link opens once', async () => {
    const open = await openWindow()
    const electron = await import('electron')
    for (const url of [
      'javascript:alert(1)',
      'file:///tmp/note.txt',
      'http://example.com/a',
      'data:text/html,x',
      'ms-msdt:x'
    ]) {
      expect(open({ url })).toEqual({ action: 'deny' })
    }
    expect(open({ url: 'https://example.com/a' })).toEqual({ action: 'deny' })
    await drain()
    expect(electron.shell.openExternal).toHaveBeenCalledTimes(1)
    expect(electron.shell.openExternal).toHaveBeenCalledWith('https://example.com/a')
  })

  it('opens one mailto link and strips body, cc and bcc', async () => {
    const open = await openWindow()
    const electron = await import('electron')
    expect(open({ url: 'mailto:a@example.com?subject=Hi&body=draft&cc=b@example.com' })).toEqual({ action: 'deny' })
    await drain()
    expect(electron.shell.openExternal).toHaveBeenCalledTimes(1)
    expect(electron.shell.openExternal).toHaveBeenCalledWith('mailto:a@example.com?subject=Hi')
  })

  it('opens a double-slash mailto the allow-list already accepts', async () => {
    const open = await openWindow()
    const electron = await import('electron')
    expect(open({ url: 'mailto://a@example.com' })).toEqual({ action: 'deny' })
    await drain()
    expect(electron.shell.openExternal).toHaveBeenCalledTimes(1)
    expect(electron.shell.openExternal).toHaveBeenCalledWith('mailto://a@example.com')
  })

  it('opens a plain https link in its normalized form', async () => {
    const open = await openWindow()
    const electron = await import('electron')
    expect(open({ url: 'https://example.com' })).toEqual({ action: 'deny' })
    await drain()
    expect(electron.shell.openExternal).toHaveBeenCalledTimes(1)
    expect(electron.shell.openExternal).toHaveBeenCalledWith('https://example.com/')
  })

  it('opens an https IPv6 literal that has no userinfo', async () => {
    const open = await openWindow()
    const electron = await import('electron')
    expect(open({ url: 'https://[::1]/a' })).toEqual({ action: 'deny' })
    await drain()
    expect(electron.shell.openExternal).toHaveBeenCalledTimes(1)
    expect(electron.shell.openExternal).toHaveBeenCalledWith('https://[::1]/a')
  })

  it('does not open a scheme-only or line-broken https url', async () => {
    const open = await openWindow()
    const electron = await import('electron')
    for (const url of ['https://', 'https://example.com\n.evil', 'https://example.com\0.evil']) {
      expect(open({ url })).toEqual({ action: 'deny' })
    }
    await drain()
    expect(electron.shell.openExternal).not.toHaveBeenCalled()
  })

  it('still opens an https link whose query contains an at-sign', async () => {
    const open = await openWindow()
    const electron = await import('electron')
    expect(open({ url: 'https://example.com/a?ref=u@h' })).toEqual({ action: 'deny' })
    await drain()
    expect(electron.shell.openExternal).toHaveBeenCalledTimes(1)
    expect(electron.shell.openExternal).toHaveBeenCalledWith('https://example.com/a?ref=u@h')
  })

  it('still denies every renderer navigation', async () => {
    await openWindow()
    expect(navigate).toEqual(expect.any(Function))
    const event = { preventDefault: vi.fn() }
    navigate!(event)
    expect(event.preventDefault).toHaveBeenCalledTimes(1)
  })
})

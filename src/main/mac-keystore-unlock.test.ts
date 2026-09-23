import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { EventEmitter } from 'node:events'
import { createCipheriv } from 'node:crypto'
import { macEmbeddedCloudflareSeedRequiresVisibleUnlock, macOperatorSeedRequiresVisibleUnlock, macProfileRequiresVisibleUnlock, macUnlockHandoffIsParked, retireUnlockWindowAfterMainPaint, unlockAfterFirstPaint } from './mac-keystore-unlock'

describe('macOS Keychain unlock bootstrap', () => {
  const dirs: string[] = []
  const profile = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'metis-keychain-boot-'))
    dirs.push(dir)
    return dir
  }
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('only requests a visible unlock for wrapped file keys or legacy Keychain settings', () => {
    const dir = profile()
    expect(macProfileRequiresVisibleUnlock(dir)).toBe(false)
    writeFileSync(join(dir, 'secret-key.bin'), Buffer.alloc(32))
    writeFileSync(join(dir, 'settings.json'), Buffer.from('ATKENC2\nfixture'))
    expect(macProfileRequiresVisibleUnlock(dir)).toBe(false)

    rmSync(join(dir, 'secret-key.bin'))
    expect(macProfileRequiresVisibleUnlock(dir)).toBe(true)

    writeFileSync(join(dir, 'secret-key.bin'), Buffer.from('wrapped-key'))
    expect(macProfileRequiresVisibleUnlock(dir)).toBe(true)
    rmSync(join(dir, 'secret-key.bin'))
    writeFileSync(join(dir, 'settings.json'), Buffer.from('ATKENC1\nfixture'))
    expect(macProfileRequiresVisibleUnlock(dir)).toBe(true)
  })

  it('MQA-362 inspects recovery settings before a pre-paint Keychain read', () => {
    const dir = profile()
    const recovered = join(dir, 'settings.json.recovered')
    writeFileSync(recovered, Buffer.from('ATKENC1\nlegacy-recovery'))
    expect(macProfileRequiresVisibleUnlock(dir)).toBe(true)

    writeFileSync(join(dir, 'secret-key.bin'), Buffer.alloc(32))
    writeFileSync(join(dir, 'settings.json'), Buffer.from('ATKENC2\nlive-file'))
    expect(macProfileRequiresVisibleUnlock(dir)).toBe(true)

    writeFileSync(recovered, Buffer.from('ATKENC2\nfile-recovery'))
    expect(macProfileRequiresVisibleUnlock(dir)).toBe(false)
    rmSync(join(dir, 'settings.json'))
    expect(macProfileRequiresVisibleUnlock(dir)).toBe(true)
  })

  it('MQA-362 covers legacy provider keys that boot reads before the main window', () => {
    const dir = profile()
    writeFileSync(join(dir, 'secret-key.bin'), Buffer.alloc(32))
    writeFileSync(join(dir, 'settings.json'), Buffer.from('ATKENC2\nfixture'))
    expect(macProfileRequiresVisibleUnlock(dir)).toBe(false)

    for (const provider of ['cloudflare', 'dust']) {
      const key = join(dir, `key-${provider}.bin`)
      writeFileSync(key, Buffer.from('legacy-safe-storage-blob'))
      expect(macProfileRequiresVisibleUnlock(dir)).toBe(true)
      writeFileSync(key, Buffer.from('ATKAES1\n')) // getApiKey treats a header-only blob as unmarked
      expect(macProfileRequiresVisibleUnlock(dir)).toBe(true)
      writeFileSync(key, Buffer.from('ATKAES1\nfile-key-blob'))
      expect(macProfileRequiresVisibleUnlock(dir)).toBe(false)
    }
  })

  it('MQA-368 covers an unmarked Dust OAuth refresh file before startup can read Keychain', () => {
    const dir = profile()
    writeFileSync(join(dir, 'secret-key.bin'), Buffer.alloc(32))
    writeFileSync(join(dir, 'settings.json'), Buffer.from('ATKENC2\nfixture'))
    const refresh = join(dir, 'dust-refresh.bin')
    expect(macProfileRequiresVisibleUnlock(dir)).toBe(false)

    writeFileSync(refresh, Buffer.from('legacy-safe-storage-blob'))
    expect(macProfileRequiresVisibleUnlock(dir)).toBe(true)
    writeFileSync(refresh, Buffer.from('ATKAES1\n'))
    expect(macProfileRequiresVisibleUnlock(dir)).toBe(true)
    writeFileSync(refresh, Buffer.from('ATKAES1\nfile-refresh-blob'))
    expect(macProfileRequiresVisibleUnlock(dir)).toBe(false)
  })

  it('MQA-368 only requests a visible unlock when managed Operator values will be seeded', () => {
    const env = {
      METIS_OPERATOR_URL: 'https://operator.example.test',
      METIS_OPERATOR_INGEST_SECRET: 'fixture-secret'
    }
    expect(macOperatorSeedRequiresVisibleUnlock({ operatorUrl: '', operatorIngestSecret: '' }, env)).toBe(true)
    expect(macOperatorSeedRequiresVisibleUnlock({ operatorUrl: env.METIS_OPERATOR_URL, operatorIngestSecret: env.METIS_OPERATOR_INGEST_SECRET }, env)).toBe(false)
    expect(macOperatorSeedRequiresVisibleUnlock({ operatorUrl: '', operatorIngestSecret: 'existing' }, { METIS_OPERATOR_URL: 'http://unsafe.example.test' })).toBe(false)
    expect(macOperatorSeedRequiresVisibleUnlock({ operatorUrl: 'existing', operatorIngestSecret: '' }, { METIS_OPERATOR_INGEST_SECRET: 'fixture-secret' })).toBe(true)
  })

  it('MQA-368 decides on a pending Operator seed before the neutral cover, not after a pre-window save', () => {
    const source = readFileSync(join(__dirname, 'index.ts'), 'utf8')
    const boot = source.slice(source.indexOf('app.whenReady().then(async () =>'))
    const decide = boot.indexOf('macOperatorSeedRequiresVisibleUnlock(')
    const cover = boot.indexOf('unlockAfterFirstPaint(')
    const seed = boot.indexOf('setSettings({ operatorUrl:')
    expect(decide).toBeGreaterThan(-1)
    expect(decide).toBeLessThan(cover)
    expect(cover).toBeLessThan(seed)
  })

  it('MQA-371 covers an optional embedded Cloudflare seed before it writes to Keychain', () => {
    const dir = profile()
    const resources = profile()
    expect(macEmbeddedCloudflareSeedRequiresVisibleUnlock(dir, resources)).toBe(false)
    mkdirSync(join(resources, 'cloudflare-embed'))
    writeFileSync(join(resources, 'cloudflare-embed', 'key.json'), '{}')
    expect(macEmbeddedCloudflareSeedRequiresVisibleUnlock(dir, resources)).toBe(true)
    writeFileSync(join(dir, '.cloudflare-key-seeded'), 'already seeded')
    expect(macEmbeddedCloudflareSeedRequiresVisibleUnlock(dir, resources)).toBe(false)
  })

  it('MQA-371 makes the embedded-key preflight decision before the neutral cover and seed', () => {
    const source = readFileSync(join(__dirname, 'index.ts'), 'utf8')
    const boot = source.slice(source.indexOf('app.whenReady().then(async () =>'))
    const decide = boot.indexOf('macEmbeddedCloudflareSeedRequiresVisibleUnlock(')
    const cover = boot.indexOf('unlockAfterFirstPaint(')
    const seed = boot.indexOf('importEmbeddedCloudflareKey()')
    expect(decide).toBeGreaterThan(-1)
    expect(decide).toBeLessThan(cover)
    expect(cover).toBeLessThan(seed)
  })

  it('MQA-363: keeps a raw-AES auth and license cache on the fast startup path', () => {
    const dir = profile()
    const key = Buffer.alloc(32, 7)
    const encrypt = (plain: string): Buffer => {
      const iv = Buffer.alloc(12, 3)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), ciphertext])
    }
    writeFileSync(join(dir, 'secret-key.bin'), key)
    writeFileSync(join(dir, 'auth-session.bin'), encrypt('{"at":1}'))
    writeFileSync(join(dir, 'license-cache.bin'), encrypt('{"jws":"fixture"}'))

    expect(macProfileRequiresVisibleUnlock(dir)).toBe(false)
  })

  it('MQA-363: shows the unlock surface for either OS-wrapped cache even when settings and the file key are raw-AES', () => {
    const dir = profile()
    writeFileSync(join(dir, 'secret-key.bin'), Buffer.alloc(32, 7))
    writeFileSync(join(dir, 'settings.json'), Buffer.from('ATKENC2\nfixture'))
    writeFileSync(join(dir, 'auth-session.bin'), Buffer.from('keychain:session-fixture'))
    expect(macProfileRequiresVisibleUnlock(dir)).toBe(true)

    rmSync(join(dir, 'auth-session.bin'))
    writeFileSync(join(dir, 'license-cache.bin'), Buffer.from('keychain:license-fixture'))
    expect(macProfileRequiresVisibleUnlock(dir)).toBe(true)

    rmSync(join(dir, 'secret-key.bin'))
    expect(macProfileRequiresVisibleUnlock(dir)).toBe(true)
  })

  it('paints the neutral window before the first protected read', async () => {
    const events: string[] = []
    const window = new EventEmitter() as EventEmitter & {
      loadURL: (url: string) => Promise<void>
      show: () => void
      webContents: { executeJavaScript: (script: string) => Promise<boolean> }
    }
    window.loadURL = async () => { events.push('load'); window.emit('ready-to-show') }
    window.show = () => { events.push('show') }
    window.webContents = { executeJavaScript: async (script) => {
      expect(script).toContain('requestAnimationFrame')
      events.push('paint')
      return true
    } }

    const unlocked = await unlockAfterFirstPaint(window, 'data:text/html,fixture', () => {
      events.push('keychain')
    }, async () => false)

    expect(unlocked).toBe(true)
    expect(events).toEqual(['load', 'show', 'paint', 'keychain'])
  })

  it('does not start onboarding or change encrypted bytes when unlock fails', async () => {
    const dir = profile()
    const keyPath = join(dir, 'secret-key.bin')
    const settingsPath = join(dir, 'settings.json')
    writeFileSync(keyPath, Buffer.from('wrapped-key'))
    writeFileSync(settingsPath, Buffer.from('ATKENC2\nfixture'))
    const originalKey = readFileSync(keyPath)
    const originalSettings = readFileSync(settingsPath)
    const normalBoot = vi.fn()
    const events: string[] = []
    const window = new EventEmitter() as EventEmitter & {
      loadURL: (url: string) => Promise<void>
      show: () => void
      webContents: { executeJavaScript: (script: string) => Promise<boolean> }
    }
    window.loadURL = async () => { window.emit('ready-to-show') }
    window.show = () => { events.push('show') }
    window.webContents = { executeJavaScript: async () => { events.push('paint'); return true } }

    const unlocked = await unlockAfterFirstPaint(window, 'data:text/html,fixture', () => {
      events.push('keychain')
      throw new Error('Keychain unavailable')
    }, async () => { events.push('quit'); return false })
    if (unlocked) normalBoot()

    expect(unlocked).toBe(false)
    expect(normalBoot).not.toHaveBeenCalled()
    expect(events).toEqual(['show', 'paint', 'keychain', 'quit'])
    expect(readFileSync(keyPath)).toEqual(originalKey)
    expect(readFileSync(settingsPath)).toEqual(originalSettings)
  })

  it('keeps the unlock cover until the normal renderer has painted', async () => {
    const events: string[] = []
    const loaded = new EventEmitter() as EventEmitter & {
      isLoadingMainFrame: () => boolean
      executeJavaScript: (script: string) => Promise<boolean>
    }
    loaded.isLoadingMainFrame = () => true
    loaded.executeJavaScript = async () => { events.push('main-paint'); return true }
    const cover = { isDestroyed: () => false, close: () => { events.push('cover-close') } }

    const failed = vi.fn()
    retireUnlockWindowAfterMainPaint({ isVisible: () => true, webContents: loaded }, cover, false, failed)
    expect(events).toEqual([])
    loaded.emit('did-finish-load')
    await vi.waitFor(() => expect(events).toEqual(['main-paint', 'cover-close']))
    expect(failed).not.toHaveBeenCalled()
  })

  it('reports a main renderer that never paints instead of leaving the cover stuck forever', async () => {
    vi.useFakeTimers()
    try {
      const loaded = new EventEmitter() as EventEmitter & {
        isLoadingMainFrame: () => boolean
        executeJavaScript: (script: string) => Promise<boolean>
      }
      loaded.isLoadingMainFrame = () => true
      loaded.executeJavaScript = async () => true
      const cover = { isDestroyed: () => false, close: vi.fn() }
      const failed = vi.fn()
      retireUnlockWindowAfterMainPaint({ isVisible: () => true, webContents: loaded }, cover, false, failed)

      await vi.advanceTimersByTimeAsync(10_000)
      expect(failed).toHaveBeenCalledOnce()
      expect(cover.close).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('retires the cover for an intentionally parked Hide/Island or right-edge tab without waiting on throttled RAF', async () => {
    const loaded = new EventEmitter() as EventEmitter & {
      isLoadingMainFrame: () => boolean
      executeJavaScript: (script: string) => Promise<boolean>
    }
    loaded.isLoadingMainFrame = () => true
    loaded.executeJavaScript = vi.fn(async () => new Promise<boolean>(() => {}))
    const cover = { isDestroyed: () => false, close: vi.fn() }
    const failed = vi.fn()
    retireUnlockWindowAfterMainPaint({ isVisible: () => false, webContents: loaded }, cover, true, failed)

    loaded.emit('did-finish-load')
    expect(cover.close).toHaveBeenCalledOnce()
    expect(loaded.executeJavaScript).not.toHaveBeenCalled()
    expect(failed).not.toHaveBeenCalled()
  })

  it('recognizes saved Hide, Island and right-edge rest without misclassifying fullscreen onboarding', () => {
    expect(macUnlockHandoffIsParked(true, 'hide', 8, 52)).toBe(true)
    expect(macUnlockHandoffIsParked(true, 'island', 220, 52)).toBe(true)
    expect(macUnlockHandoffIsParked(true, 'bar', 52, 52)).toBe(true) // legacy right-edge preference
    expect(macUnlockHandoffIsParked(true, 'bar', 880, 52)).toBe(false)
    expect(macUnlockHandoffIsParked(false, 'hide', 8, 52)).toBe(false)
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { EventEmitter } from 'node:events'

vi.mock('electron')

const describeMac = process.platform === 'darwin' ? describe : describe.skip
const PREFIX = 'keychain:'

describeMac('signed macOS file-keystore upgrade', () => {
  let userData: string
  let originalOverride: string | undefined

  async function boot(forcedLocal: boolean, keychainAvailable = true): Promise<typeof import('electron')> {
    vi.resetModules()
    if (forcedLocal) process.env.ASKTOTO_LOCAL_KEYSTORE = '1'
    else delete process.env.ASKTOTO_LOCAL_KEYSTORE
    const electron = await import('electron')
    ;(electron.app as unknown as { isPackaged: boolean }).isPackaged = true
    ;(electron.app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
      name === 'userData' ? userData : join(userData, name)
    )
    ;(electron.safeStorage.isEncryptionAvailable as ReturnType<typeof vi.fn>).mockReturnValue(keychainAvailable)
    ;(electron.safeStorage.encryptString as ReturnType<typeof vi.fn>).mockImplementation((value: string) =>
      Buffer.from(PREFIX + value)
    )
    ;(electron.safeStorage.decryptString as ReturnType<typeof vi.fn>).mockImplementation((value: Buffer) => {
      if (!keychainAvailable || !value.toString().startsWith(PREFIX)) throw new Error('Keychain unavailable')
      return value.toString().slice(PREFIX.length)
    })
    return electron
  }

  beforeEach(() => {
    originalOverride = process.env.ASKTOTO_LOCAL_KEYSTORE
    userData = mkdtempSync(join(tmpdir(), 'metis-mac-keystore-upgrade-'))
  })

  afterEach(() => {
    if (originalOverride === undefined) delete process.env.ASKTOTO_LOCAL_KEYSTORE
    else process.env.ASKTOTO_LOCAL_KEYSTORE = originalOverride
    vi.restoreAllMocks()
    rmSync(userData, { recursive: true, force: true })
  })

  async function seedFileProfile(): Promise<Buffer> {
    await boot(true)
    const { setApiKey, setSettings } = await import('./store')
    setSettings({ temperature: 0.42 })
    setApiKey('openai', 'fixture-secret')
    const key = readFileSync(join(userData, 'secret-key.bin'))
    expect(key).toHaveLength(32)
    return key
  }

  it('reads an existing file-encrypted profile before first paint without probing or wrapping Keychain', async () => {
    const original = await seedFileProfile()
    const electron = await boot(false)
    const { getApiKey, getSettings } = await import('./store')

    expect(getSettings().temperature).toBe(0.42)
    expect(getApiKey('openai')).toBe('fixture-secret')
    expect(readFileSync(join(userData, 'secret-key.bin'))).toEqual(original)
    expect(electron.safeStorage.isEncryptionAvailable).not.toHaveBeenCalled()
    expect(electron.safeStorage.encryptString).not.toHaveBeenCalled()
    expect(electron.safeStorage.decryptString).not.toHaveBeenCalled()
  })

  it('reads the existing encrypted license cache without a pre-paint Keychain attempt', async () => {
    await boot(true)
    const { writeLicenseCache } = await import('./license/secret-store')
    writeLicenseCache({ jws: 'fixture-jws', cachedAt: 1, kid: 'fixture-kid', edition: 'pro', source: 'cache' })

    const electron = await boot(false)
    const { readLicenseCache } = await import('./license/secret-store')
    expect(readLicenseCache()?.jws).toBe('fixture-jws')
    expect(electron.safeStorage.decryptString).not.toHaveBeenCalled()
  })

  it('restores the existing file-encrypted sign-in session without a pre-paint Keychain attempt', async () => {
    await boot(true)
    const { encryptSecret } = await import('./secrets')
    writeFileSync(join(userData, 'auth-session.bin'), encryptSecret(JSON.stringify({
      email: 'fixture@example.test', domain: 'example.test', tid: 'fixture-tenant', at: Date.now()
    })))

    const electron = await boot(false)
    const { authStatus } = await import('./auth')
    expect(authStatus().signedIn).toBe(true)
    expect(electron.safeStorage.isEncryptionAvailable).not.toHaveBeenCalled()
    expect(electron.safeStorage.decryptString).not.toHaveBeenCalled()
    expect(electron.safeStorage.encryptString).not.toHaveBeenCalled()
  })

  it('wraps the same file key only when the user saves, without losing existing settings or API keys', async () => {
    const original = await seedFileProfile()
    await boot(false)
    const { getApiKey, getSettings, setSettings } = await import('./store')
    expect(getSettings().temperature).toBe(0.42)

    setSettings({ recordingConsent: true })

    expect(readFileSync(join(userData, 'secret-key.bin')).toString()).toBe(PREFIX + original.toString('base64'))
    expect(getSettings().temperature).toBe(0.42)
    expect(getSettings().recordingConsent).toBe(true)
    expect(getApiKey('openai')).toBe('fixture-secret')
  })

  it('refuses a save when Keychain is unavailable and preserves the existing file key and settings bytes', async () => {
    const original = await seedFileProfile()
    const priorSettings = readFileSync(join(userData, 'settings.json'))
    await boot(false, false)
    const { setSettings } = await import('./store')

    expect(() => setSettings({ recordingConsent: true })).toThrow(/encrypted profile|Keychain|encryption/i)
    expect(readFileSync(join(userData, 'secret-key.bin'))).toEqual(original)
    expect(readFileSync(join(userData, 'settings.json'))).toEqual(priorSettings)
  })

  it('retries a failed Keychain wrap before accepting a later save', async () => {
    const original = await seedFileProfile()
    const electron = await boot(false)
    const encrypt = electron.safeStorage.encryptString as ReturnType<typeof vi.fn>
    encrypt.mockImplementationOnce(() => { throw new Error('Keychain denied') })
    const { setSettings } = await import('./store')

    expect(() => setSettings({ recordingConsent: true })).toThrow(/encrypted profile|Keychain/i)
    expect(readFileSync(join(userData, 'secret-key.bin'))).toEqual(original)

    setSettings({ recordingConsent: true })
    expect(readFileSync(join(userData, 'secret-key.bin')).toString()).toBe(PREFIX + original.toString('base64'))
  })

  it('does not create a raw master key for a fresh signed profile without Keychain', async () => {
    await boot(false, false)
    const { setSettings } = await import('./store')

    expect(() => setSettings({ recordingConsent: true })).toThrow(/Keychain|encryption/i)
    expect(() => readFileSync(join(userData, 'secret-key.bin'))).toThrow()
  })

  it('does not retain an unpersisted first key after Keychain rejects wrapping it', async () => {
    const electron = await boot(false)
    const encrypt = electron.safeStorage.encryptString as ReturnType<typeof vi.fn>
    encrypt.mockImplementationOnce(() => { throw new Error('Keychain denied') })
    const { decryptSecret, encryptSecret } = await import('./secrets')

    expect(() => encryptSecret('fixture-secret')).toThrow('Keychain denied')
    expect(() => readFileSync(join(userData, 'secret-key.bin'))).toThrow()

    const cipher = encryptSecret('fixture-secret')
    expect(readFileSync(join(userData, 'secret-key.bin')).toString()).toMatch(/^keychain:/)
    expect(decryptSecret(cipher)).toBe('fixture-secret')
  })

  it('reports encryption unavailable to setup when a signed Mac cannot use Keychain', async () => {
    await boot(false, false)
    const { encryptionAvailable } = await import('./store')
    expect(encryptionAvailable()).toBe(false)
  })

  it('retains the encrypted profile when a later signed launch cannot unlock its wrapped key', async () => {
    await seedFileProfile()
    await boot(false)
    const { setSettings } = await import('./store')
    setSettings({ recordingConsent: true })
    const wrappedKey = readFileSync(join(userData, 'secret-key.bin'))
    const settings = readFileSync(join(userData, 'settings.json'))

    const electron = await boot(false, false)
    const { macProfileRequiresVisibleUnlock, unlockAfterFirstPaint } = await import('./mac-keystore-unlock')
    const { unlockExistingFileKeyForBoot } = await import('./secrets')
    const { assertExistingSettingsReadableForBoot } = await import('./store')
    expect(macProfileRequiresVisibleUnlock(userData)).toBe(true)
    const events: string[] = []
    const decrypt = electron.safeStorage.decryptString as ReturnType<typeof vi.fn>
    const originalDecrypt = decrypt.getMockImplementation() as (value: Buffer) => string
    decrypt.mockImplementation((value: Buffer) => { events.push('keychain'); return originalDecrypt(value) })
    const window = new EventEmitter() as EventEmitter & {
      loadURL: (url: string) => Promise<void>
      show: () => void
      webContents: { executeJavaScript: (script: string) => Promise<boolean> }
    }
    window.loadURL = async () => { window.emit('ready-to-show') }
    window.show = () => { events.push('show') }
    window.webContents = { executeJavaScript: async () => { events.push('paint'); return true } }
    const normalBoot = vi.fn()
    const unlocked = await unlockAfterFirstPaint(window, 'data:text/html,fixture', () => {
      unlockExistingFileKeyForBoot()
      assertExistingSettingsReadableForBoot()
    }, async () => false)
    if (unlocked) normalBoot()

    expect(unlocked).toBe(false)
    expect(normalBoot).not.toHaveBeenCalled()
    expect(events).toEqual(['show', 'paint', 'keychain'])
    expect(readFileSync(join(userData, 'secret-key.bin'))).toEqual(wrappedKey)
    expect(readFileSync(join(userData, 'settings.json'))).toEqual(settings)
  })

  it('does not regenerate a missing key for existing AES-encrypted settings', async () => {
    await seedFileProfile()
    const settings = readFileSync(join(userData, 'settings.json'))
    rmSync(join(userData, 'secret-key.bin'))
    const electron = await boot(false)
    const { macProfileRequiresVisibleUnlock } = await import('./mac-keystore-unlock')
    const { assertExistingSettingsReadableForBoot } = await import('./store')

    expect(macProfileRequiresVisibleUnlock(userData)).toBe(true)
    expect(() => assertExistingSettingsReadableForBoot()).toThrow(/Keychain|encrypted profile|recover/i)
    expect(() => readFileSync(join(userData, 'secret-key.bin'))).toThrow()
    expect(readFileSync(join(userData, 'settings.json'))).toEqual(settings)
    expect(electron.safeStorage.encryptString).not.toHaveBeenCalled()
    expect(electron.safeStorage.decryptString).not.toHaveBeenCalled()
  })

  it('rejects corrupt live settings with a raw key before treating the profile as fresh', async () => {
    await seedFileProfile()
    const settingsPath = join(userData, 'settings.json')
    const corrupt = readFileSync(settingsPath)
    corrupt[corrupt.length - 1] ^= 1
    writeFileSync(settingsPath, corrupt)
    const electron = await boot(false)
    const { macProfileRequiresVisibleUnlock } = await import('./mac-keystore-unlock')
    const { assertExistingSettingsReadableForBoot } = await import('./store')

    expect(macProfileRequiresVisibleUnlock(userData)).toBe(false)
    expect(() => assertExistingSettingsReadableForBoot()).toThrow(/Keychain|encrypted profile|recover/i)
    expect(readFileSync(settingsPath)).toEqual(corrupt)
    expect(electron.safeStorage.decryptString).not.toHaveBeenCalled()
  })
})

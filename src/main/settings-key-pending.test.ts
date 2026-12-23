import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('electron')

type Mock = ReturnType<typeof vi.fn>

const platform = process.platform
let userData: string

/** One run of the app: safeStorage seals with `key`, which is all another run can open. */
async function run(key: string): Promise<typeof import('./store')> {
  vi.resetModules()
  const { app, safeStorage } = await import('electron')
  ;(app.getPath as Mock).mockImplementation(() => userData)
  ;(app as unknown as { isPackaged: boolean }).isPackaged = true
  ;(safeStorage.isEncryptionAvailable as Mock).mockReturnValue(true)
  ;(safeStorage.encryptString as Mock).mockImplementation((value: string) => Buffer.from(`${key}:${value}`))
  ;(safeStorage.decryptString as Mock).mockImplementation((value: Buffer) => {
    const text = value.toString('utf8')
    if (!text.startsWith(`${key}:`)) throw new Error('sealed under another key')
    return text.slice(key.length + 1)
  })
  return import('./store')
}

const settingsFile = (): string => join(userData, 'settings.json')
const marker = (): string => `${settingsFile()}.key-pending`
const saveKey = (): void =>
  writeFileSync(join(userData, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: 'saved' } }))

describe('settings sealed on Windows before the encryption key reached the disk', () => {
  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'metis-key-pending-'))
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform, configurable: true })
    rmSync(userData, { recursive: true, force: true })
  })

  it('a run that ended early leaves a file that is replaced, and saving works again', async () => {
    ;(await run('first')).setSettings({ temperature: 0.42 })
    expect(existsSync(marker())).toBe(true)

    saveKey() // the next run's own key, already on disk before the first read
    const { setSettings, getSettings } = await run('second')
    setSettings({ temperature: 0.2 })
    expect(getSettings().temperature).toBe(0.2)
    expect(existsSync(marker())).toBe(false)
  })

  it('a left-over marker goes away when the file opens, and nothing is reset', async () => {
    ;(await run('first')).setSettings({ temperature: 0.42 })
    expect(existsSync(marker())).toBe(true)
    saveKey()
    const { getSettings } = await run('first')
    expect(getSettings().temperature).toBe(0.42)
    expect(existsSync(marker())).toBe(false)
  })

  it('once the key was saved, or in a copied profile, an unreadable file is kept and saves are refused', async () => {
    saveKey()
    ;(await run('first')).setSettings({ temperature: 0.42 })
    expect(existsSync(marker())).toBe(false)
    const sealed = readFileSync(settingsFile())

    writeFileSync(marker(), 'from another PC or folder')
    const { setSettings } = await run('second')
    expect(() => setSettings({ temperature: 0.2 })).toThrow(/can't read its existing settings file/)
    expect(readFileSync(settingsFile())).toEqual(sealed)
  })
})

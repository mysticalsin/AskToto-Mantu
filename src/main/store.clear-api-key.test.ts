import { describe, expect, it, afterEach, beforeEach, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { clearApiKey, getApiKey, setApiKey } from './store'

vi.mock('electron')

const mockAppGetPath = app.getPath as ReturnType<typeof vi.fn>

describe('clearApiKey when the key file is already gone', () => {
  let userData: string

  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'asktoto-clear-api-key-'))
    mockAppGetPath.mockImplementation((name: string) => (name === 'userData' ? userData : join(userData, name)))
    delete process.env.ANTHROPIC_API_KEY
  })

  afterEach(() => {
    rmSync(userData, { recursive: true, force: true })
    vi.restoreAllMocks()
  })

  it('drops the cached key even though there is no file to delete', () => {
    setApiKey('anthropic', 'fake-anthropic-key')
    expect(getApiKey('anthropic')).toBe('fake-anthropic-key')

    // Remove the key file behind the store's back, so only the in-memory copy remains.
    const keyFile = join(userData, 'key-anthropic.bin')
    expect(existsSync(keyFile)).toBe(true)
    rmSync(keyFile)

    clearApiKey('anthropic')
    expect(getApiKey('anthropic')).toBe('')
  })
})

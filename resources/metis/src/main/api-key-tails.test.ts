/**
 * The saved-key mask is computed from the keystore at read time. The secret itself is not returned.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { app } from 'electron'
import { resetSettingsCacheForTests, setApiKey } from './store'
import { keyTailMap } from './api-key-tails'

vi.mock('electron')

describe('keyTailMap', () => {
  let userData: string

  beforeEach(() => {
    resetSettingsCacheForTests()
    userData = mkdtempSync(join(tmpdir(), 'asktoto-key-tails-'))
    ;(app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) => {
      if (name === 'userData') return userData
      return join(userData, name)
    })
    for (const name of Object.keys(process.env)) {
      if (name.endsWith('_API_KEY') || name === 'METIS_PROXY_KEY') vi.stubEnv(name, undefined)
    }
  })

  afterEach(() => {
    rmSync(userData, { recursive: true, force: true })
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('returns only the last four characters of a saved key', () => {
    const secret = 'sk-ant-' + 'x'.repeat(20) + 'wxyz'
    setApiKey('anthropic', secret)
    const tails = keyTailMap()
    expect(tails.anthropic).toBe('wxyz')
    expect(JSON.stringify(tails)).not.toContain(secret)
  })
})

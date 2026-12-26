import { afterEach, describe, expect, it, vi } from 'vitest'
import { killWarmProcessTree, type WarmTaskkill } from './warm-claude'

// MF-94 leftover: warm-claude must resolve taskkill through the Windows system-root validator.
const REAL_PLATFORM = process.platform

function withPlatform(platform: NodeJS.Platform, run: () => Promise<void>): Promise<void> {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  return run().finally(() => {
    Object.defineProperty(process, 'platform', { value: REAL_PLATFORM, configurable: true })
  })
}

describe('warm-claude system path', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('a planted SystemRoot falls back to C:\\Windows and taskkill does not inherit secrets', async () => {
    await withPlatform('win32', async () => {
      vi.stubEnv('SystemRoot', 'C:\\Users\\Public\\evil')
      vi.stubEnv('windir', 'C:\\Users\\Public\\evil')
      vi.stubEnv('SystemDrive', 'C:')
      vi.stubEnv('METIS_OPERATOR_INGEST_SECRET', 'fixture-ingest-secret')
      vi.stubEnv('OPENAI_API_KEY', 'fixture-openai-key')
      vi.stubEnv('ANTHROPIC_API_KEY', 'fixture-anthropic-key')
      vi.stubEnv('PATH', 'C:\\Windows\\System32')
      vi.stubEnv('HOME', 'C:\\Users\\Fixture')
      let seen = ''
      let env: NodeJS.ProcessEnv | undefined
      const exec: WarmTaskkill = (file, _args, options, callback) => {
        seen = file
        env = options.env
        callback(null)
      }
      await killWarmProcessTree(4242, exec)
      expect(seen).toBe('C:\\Windows\\System32\\taskkill.exe')
      expect(env?.SystemRoot).toBe('C:\\Windows')
      expect(env?.WINDIR).toBe('C:\\Windows')
      expect(env?.PATH).toBe('C:\\Windows\\System32')
      expect(env?.HOME).toBe('C:\\Users\\Fixture')
      expect(env?.METIS_OPERATOR_INGEST_SECRET).toBeUndefined()
      expect(env?.OPENAI_API_KEY).toBeUndefined()
      expect(env?.ANTHROPIC_API_KEY).toBeUndefined()
      expect(env?.SystemRoot).not.toContain('evil')
    })
  })

  it('keeps a standard SystemRoot', async () => {
    await withPlatform('win32', async () => {
      vi.stubEnv('SystemRoot', 'C:\\Windows')
      vi.stubEnv('windir', 'C:\\Windows')
      vi.stubEnv('SystemDrive', 'C:')
      let seen = ''
      const exec: WarmTaskkill = (file, _args, _options, callback) => {
        seen = file
        callback(null)
      }
      await killWarmProcessTree(4242, exec)
      expect(seen).toBe('C:\\Windows\\System32\\taskkill.exe')
    })
  })
})

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron')

const audits = vi.hoisted(() => [] as unknown[][])
vi.mock('./logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./logger')>()
  return {
    ...actual,
    mainLog: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
    auditLog: (...args: unknown[]) => {
      audits.push(args)
    }
  }
})

let userData: string

beforeEach(async () => {
  vi.resetModules()
  audits.length = 0
  userData = mkdtempSync(join(tmpdir(), 'metis-company-sweep-'))
  const electron = await import('electron')
  ;(electron.app.getPath as ReturnType<typeof vi.fn>).mockImplementation((name: string) =>
    name === 'userData' ? userData : join(userData, name)
  )
  vi.mocked(electron.safeStorage.isEncryptionAvailable).mockReturnValue(true)
  delete process.env.ASKTOTO_LOCAL_KEYSTORE
})

afterEach(() => {
  rmSync(userData, { recursive: true, force: true })
})

const events = (): string[] => audits.map((a) => String(a[0]))

describe('runCompanyKeySweep over a real profile folder', () => {
  it('removes personal LLM keys and the model folder, keeps every other secret, and audits once', async () => {
    const store = await import('./store')
    store.setApiKey('openai', 'sk-personal')
    store.setApiKey('dust', 'dust-token')
    store.setApiKey('cloudflare', 'cf-speech-token')
    const kept = ['key-soniox.bin', 'dust-refresh.bin', 'key-mcp-plane.bin']
    for (const name of kept) writeFileSync(join(userData, name), `secret-${name}`)
    mkdirSync(join(userData, 'local-llm'))
    writeFileSync(join(userData, 'local-llm', 'model.gguf'), 'weights')
    const before = Object.fromEntries(
      ['key-dust.bin', 'key-cloudflare.bin', ...kept].map((n) => [n, readFileSync(join(userData, n)).toString('hex')])
    )

    const { runCompanyKeySweep } = await import('./company-key-sweep')
    await runCompanyKeySweep()

    expect(existsSync(join(userData, 'key-openai.bin'))).toBe(false)
    expect(existsSync(join(userData, 'local-llm'))).toBe(false)
    for (const [name, hex] of Object.entries(before)) {
      expect(existsSync(join(userData, name))).toBe(true)
      expect(readFileSync(join(userData, name)).toString('hex')).toBe(hex)
    }
    expect(events()).toEqual(['credential.cleanup'])
    expect(audits[0][1]).toMatchObject({ trigger: 'companyUpgrade', providers: ['openai'], failed: 0 })
    expect(store.getCloudSttToken()).toBe('cf-speech-token')
    expect(store.getApiKey('cloudflare')).toBe('')
    expect(store.getApiKey('dust')).toBe('dust-token')
  })

  it('leaves the Cloudflare account settings alone', async () => {
    const store = await import('./store')
    const accountId = '0123456789abcdef0123456789abcdef'
    store.setSettings({ cloudflareAccountId: accountId, cloudflareBaseUrl: 'https://gateway.example.test/v1' })
    const { runCompanyKeySweep } = await import('./company-key-sweep')
    await runCompanyKeySweep()
    expect(store.getSettings().cloudflareAccountId).toBe(accountId)
    expect(store.getSettings().cloudflareBaseUrl).toBe('https://gateway.example.test/v1')
  })

  it('writes nothing on the second launch', async () => {
    const store = await import('./store')
    store.setApiKey('openai', 'sk-personal')
    const { runCompanyKeySweep } = await import('./company-key-sweep')
    await runCompanyKeySweep()
    audits.length = 0
    await runCompanyKeySweep()
    expect(audits).toHaveLength(0)
  })
})

import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ensureWhisperFloorAssets, resetAsrEnsureStateForTests, setAsrEnsureTestHooks } from './asr-bundled-ensure'
import { configurePackageRuntimeContractProvider } from './features/components/speech-pack/package-runtime-state'
import { setActiveEgressPolicy } from './net/egress-policy'

const mocks = vi.hoisted(() => ({ userData: '', requested: [] as string[] }))
const BODY = Buffer.from('tiny model file')
const CDN = 'https://cdn.example.test/files/'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => mocks.userData },
  net: {
    // Electron's net.fetch throws on `redirect: 'manual'`, which the pinned downloader always sends.
    fetch: vi.fn(async () => {
      throw new Error('Redirect was cancelled')
    }),
    request: (options: { url: string }) => {
      mocks.requested.push(options.url)
      const req = Object.assign(new EventEmitter(), {
        abort: () => {},
        end: () => {
          queueMicrotask(() => {
            if (!options.url.startsWith(CDN))
              return void req.emit('redirect', 302, 'GET', CDN + options.url.split('/').pop())
            const body = Readable.from([BODY])
            req.emit('response', Object.assign(body, { statusCode: 200, headers: {} }))
          })
        }
      })
      return req
    }
  }
}))
vi.mock('./logger', () => ({ mainLog: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
// Tiny stand-ins for the pinned files; the manifest contract tests keep the real pins.
vi.mock('./features/components/speech-pack/manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./features/components/speech-pack/manifest')>()
  const { createHash: hash } = await import('node:crypto')
  return {
    ...actual,
    WHISPER_BASE_Q8: {
      ...actual.WHISPER_BASE_Q8,
      files: actual.WHISPER_BASE_Q8.files.map((file) => ({
        ...file,
        bytes: Buffer.byteLength('tiny model file'),
        sha256: hash('sha256').update('tiny model file').digest('hex')
      }))
    }
  }
})

let resources: string
// One function for every case: the provider can only be configured once per process.
const developmentContract = async () => ({ status: 'development', profile: 'development', inventory: null }) as const
beforeEach(() => {
  for (const key of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']) vi.stubEnv(key, '')
  resources = mkdtempSync(join(tmpdir(), 'metis-asr-proxy-res-'))
  mocks.userData = mkdtempSync(join(tmpdir(), 'metis-asr-proxy-ud-'))
  mocks.requested.length = 0
  configurePackageRuntimeContractProvider(developmentContract)
  setAsrEnsureTestHooks({ bundledResourceRoot: () => resources })
  resetAsrEnsureStateForTests()
})
afterEach(() => {
  vi.unstubAllEnvs()
  setAsrEnsureTestHooks(null)
  rmSync(resources, { recursive: true, force: true })
  rmSync(mocks.userData, { recursive: true, force: true })
})

describe('on-demand speech files use the redirect-safe system proxy fetch', () => {
  it('downloads a redirected file', async () => {
    await ensureWhisperFloorAssets()
    const saved = join(mocks.userData, 'asr-models', 'Xenova', 'whisper-base', 'config.json')
    expect(createHash('sha256').update(readFileSync(saved)).digest('hex')).toBe(
      createHash('sha256').update(BODY).digest('hex')
    )
    expect(mocks.requested.some((url) => url.startsWith(CDN))).toBe(true)
  })

  it('refuses a redirect to a host outside the allowlist', async () => {
    const restore = setActiveEgressPolicy(['huggingface.co'])
    try {
      await expect(ensureWhisperFloorAssets()).rejects.toThrow('not in the managed egress allowlist')
      expect(mocks.requested.some((url) => url.startsWith(CDN))).toBe(false)
    } finally {
      restore()
    }
  })
})

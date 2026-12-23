import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CohereDeviceTierSpec } from '@shared/cohere-device-tier'
import type { DeviceHardwareSpecs } from '@shared/whisper-device-tier'
import { createCohereDeviceProvisioner, type CohereProvisionerDeps } from './cohere-device-provisioner'

const GIB = 1024 ** 3
const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeFixtureSpec(): { spec: CohereDeviceTierSpec; bodies: Record<string, Buffer> } {
  const bodies: Record<string, Buffer> = {
    'encoder.int8.onnx': Buffer.from('cohere-encoder-graph'),
    'encoder.int8.onnx.data': Buffer.from('cohere-encoder-weights-payload'),
    'decoder.int8.onnx': Buffer.from('cohere-decoder-graph'),
    'tokens.txt': Buffer.from('<unk> 0\nhello 1\n')
  }
  const files = Object.entries(bodies).map(([filename, buf]) => ({
    filename,
    bytes: buf.byteLength,
    sha256: createHash('sha256').update(buf).digest('hex')
  }))
  const spec: CohereDeviceTierSpec = {
    id: 'cohere-transcribe-2-nano',
    label: 'Cohere Transcribe 2 Nano',
    license: 'Apache-2.0',
    repo: 'yeojeonghun/slopnote-cohere-transcribe-2-nano-sherpa-onnx-int8',
    revision: '526805a3c7ff57c0d598069576f1e0aad641a3e2',
    encoderFile: 'encoder.int8.onnx',
    decoderFile: 'decoder.int8.onnx',
    tokensFile: 'tokens.txt',
    languages: ['en', 'fr', 'de', 'es', 'it', 'pt', 'nl', 'pl', 'el', 'ar', 'zh', 'ja', 'ko', 'vi'],
    files,
    totalBytes: files.reduce((n, f) => n + f.bytes, 0)
  }
  return { spec, bodies }
}

function makeHarness(overrides: Partial<CohereProvisionerDeps> & { specs?: DeviceHardwareSpecs } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'metis-cohere-test-'))
  tempDirs.push(root)
  const { spec, bodies } = makeFixtureSpec()
  const specs: DeviceHardwareSpecs = overrides.specs ?? {
    totalMemoryBytes: 16 * GIB,
    availableMemoryBytes: 8 * GIB,
    cpuCores: 8,
    arch: 'arm64',
    platform: 'darwin',
    freeDiskBytes: 20 * GIB
  }
  const fetchImpl = vi.fn(async (url: string): Promise<Response> => {
    const filename = url.split('/').pop() ?? ''
    const body = bodies[filename]
    if (!body) return new Response('not found', { status: 404 })
    return new Response(new Uint8Array(body), { status: 200 })
  })
  const releaseHost = vi.fn(async () => undefined)
  const provisioner = createCohereDeviceProvisioner({
    rootDir: () => root,
    tiers: { 'cohere-transcribe-2-nano': spec },
    readSpecs: async () => specs,
    runtimeAvailable: async () => true,
    isCloudOnly: () => false,
    egressAllowed: () => true,
    downloadsBlocked: () => false,
    selectedEngine: () => 'cohere',
    fetchImpl,
    releaseHost,
    log: { info: () => undefined, warn: () => undefined },
    ...overrides
  })
  return { root, spec, bodies, fetchImpl, releaseHost, provisioner }
}

describe('cohere-device-provisioner', () => {
  it('downloads, verifies SHA-256, activates, and removes Cohere Transcribe 2 cleanly', async () => {
    const h = makeHarness()
    const before = await h.provisioner.getState()
    expect(before.status).toBe('idle')
    expect(before.available).toBe(true)
    expect(before.eligible).toBe(true)
    expect(before.ready).toBe(false)

    const installed = await h.provisioner.install({ explicit: true })
    expect(installed?.tier.id).toBe('cohere-transcribe-2-nano')
    expect(h.fetchImpl).toHaveBeenCalledTimes(4)

    const after = await h.provisioner.getState()
    expect(after.status).toBe('ready')
    expect(after.ready).toBe(true)
    expect(after.progress).toBe(1)

    const active = await h.provisioner.bestInstalledTier()
    expect(active?.files.encoder).toContain('encoder.int8.onnx')
    expect(active?.files.decoder).toContain('decoder.int8.onnx')
    expect(active?.files.tokens).toContain('tokens.txt')

    await h.provisioner.remove()
    expect(h.releaseHost).toHaveBeenCalledOnce()
    const removed = await h.provisioner.getState()
    expect(removed.ready).toBe(false)
    expect(removed.userRemoved).toBe(true)
  })

  it('refuses install and reports unavailable on 4 GB RAM PCs', async () => {
    const h = makeHarness({
      specs: {
        totalMemoryBytes: 4 * GIB,
        availableMemoryBytes: 1.5 * GIB,
        cpuCores: 4,
        arch: 'x64',
        platform: 'win32',
        freeDiskBytes: 20 * GIB
      }
    })
    const state = await h.provisioner.getState()
    expect(state.available).toBe(false)
    expect(state.eligible).toBe(false)
    expect(state.status).toBe('unavailable')
    await expect(h.provisioner.install({ explicit: true })).rejects.toThrow(/requirements/i)
    expect(h.fetchImpl).not.toHaveBeenCalled()
  })

  it('downloads nothing while the company blocks on-device speech, and says why', async () => {
    const h = makeHarness({ downloadsBlocked: () => true })
    await expect(h.provisioner.install({ explicit: true })).rejects.toThrow(
      'Your organization turned off on-device speech.'
    )
    h.provisioner.triggerAutoProvisionIfSelected()
    expect(h.fetchImpl).not.toHaveBeenCalled()
  })

  it('asks only for the missing bytes after a cut download', async () => {
    const asked: Array<string | undefined> = []
    let cut = true
    const h = makeHarness()
    h.fetchImpl.mockImplementation(async (url: string, init?: { headers?: Record<string, string> }) => {
      const whole = h.bodies[url.split('/').pop() ?? '']
      const range = init?.headers?.Range
      asked.push(range)
      if (cut) {
        cut = false
        return new Response(new Uint8Array(whole.subarray(0, 3)), { status: 200 })
      }
      const from = Number(/bytes=(\d+)-/.exec(range ?? '')?.[1] ?? 0)
      return new Response(new Uint8Array(whole.subarray(from)), {
        status: from ? 206 : 200,
        headers: from ? { 'content-range': `bytes ${from}-${whole.length - 1}/${whole.length}` } : {}
      })
    })
    await expect(h.provisioner.install({ explicit: true })).rejects.toThrow()
    expect(await h.provisioner.install({ explicit: true })).not.toBeNull()
    expect(asked.slice(0, 2)).toEqual([undefined, 'bytes=3-'])
  })

  it('rejects corrupted SHA-256 bytes without activating', async () => {
    const h = makeHarness({
      fetchImpl: vi.fn(
        async () => new Response(new Uint8Array(Buffer.from('corrupt-bytes-wrong-hash')), { status: 200 })
      )
    })
    await expect(h.provisioner.install({ explicit: true })).rejects.toThrow(/SHA-256|verify/i)
    const state = await h.provisioner.getState()
    expect(state.ready).toBe(false)
    expect(state.status).toBe('error')
  })

  it('keeps an installed tier active on low free disk when runtime memory floor is met', async () => {
    let freeDiskBytes = 20 * GIB
    let availableMemoryBytes = 8 * GIB
    const h = makeHarness({
      readSpecs: async () => ({
        totalMemoryBytes: 16 * GIB,
        availableMemoryBytes,
        cpuCores: 8,
        arch: 'arm64',
        platform: 'darwin',
        freeDiskBytes
      })
    })
    await h.provisioner.install({ explicit: true })

    freeDiskBytes = 200 * 1024 * 1024
    availableMemoryBytes = 1.6 * GIB
    const active = await h.provisioner.bestInstalledTier()
    expect(active?.tier.id).toBe('cohere-transcribe-2-nano')
    const state = await h.provisioner.getState()
    expect(state.ready).toBe(true)
    expect(state.activeTierId).toBe('cohere-transcribe-2-nano')
    expect(state.status).toBe('ready')
  })

  it('aborts an in-flight download on remove() without flashing error state', async () => {
    let releaseRead!: () => void
    const h = makeHarness({
      fetchImpl: vi.fn(async (_url: string, init?: { signal?: AbortSignal }) => {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            init?.signal?.addEventListener('abort', () => {
              try {
                controller.error(new Error('aborted'))
              } catch {
                /* already closed */
              }
            })
            releaseRead = () => controller.close()
          }
        })
        return new Response(stream, { status: 200 })
      })
    })
    const pendingInstall = h.provisioner.install({ explicit: true })
    await h.provisioner.remove()
    releaseRead?.()
    await expect(pendingInstall).resolves.toBeNull()
    const state = await h.provisioner.getState()
    expect(state.status).toBe('idle')
    expect(state.error).toBeUndefined()
    expect(state.userRemoved).toBe(true)
  })
})

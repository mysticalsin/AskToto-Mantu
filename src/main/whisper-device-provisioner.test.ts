import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DeviceHardwareSpecs, WhisperDeviceTierId, WhisperDeviceTierSpec } from '@shared/whisper-device-tier'
import { createWhisperDeviceProvisioner, type WhisperProvisionerDeps } from './whisper-device-provisioner'

const GIB = 1024 ** 3

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

function makeFakeTier(
  id: WhisperDeviceTierId,
  label: string,
  payloadSeed: string
): {
  spec: WhisperDeviceTierSpec
  blobs: Record<string, Buffer>
} {
  const enc = Buffer.from(`${payloadSeed}-encoder-weights-payload`)
  const dec = Buffer.from(`${payloadSeed}-decoder-weights-payload`)
  const tok = Buffer.from(`${payloadSeed}-tokens-list`)
  const prefix = id.replace('whisper-', '')
  const encoderFile = `${prefix}-encoder.int8.onnx`
  const decoderFile = `${prefix}-decoder.int8.onnx`
  const tokensFile = `${prefix}-tokens.txt`
  const spec: WhisperDeviceTierSpec = {
    id,
    label,
    repo: `csukuangfj/sherpa-onnx-${id}`,
    revision: '0123456789abcdef0123456789abcdef01234567',
    encoderFile,
    decoderFile,
    tokensFile,
    files: [
      { filename: encoderFile, bytes: enc.byteLength, sha256: sha256(enc) },
      { filename: decoderFile, bytes: dec.byteLength, sha256: sha256(dec) },
      { filename: tokensFile, bytes: tok.byteLength, sha256: sha256(tok) }
    ],
    totalBytes: enc.byteLength + dec.byteLength + tok.byteLength
  }
  return { spec, blobs: { [encoderFile]: enc, [decoderFile]: dec, [tokensFile]: tok } }
}

function streamResponse(buf: Buffer, contentLength?: number): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const mid = Math.max(1, Math.floor(buf.byteLength / 2))
      controller.enqueue(new Uint8Array(buf.subarray(0, mid)))
      controller.enqueue(new Uint8Array(buf.subarray(mid)))
      controller.close()
    }
  })
  return new Response(stream, {
    status: 200,
    headers: { 'content-length': String(contentLength ?? buf.byteLength) }
  })
}

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

function setupHarness(overrides: Partial<WhisperProvisionerDeps> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'metis-whisper-tier-test-'))
  tempDirs.push(root)
  const base = makeFakeTier('whisper-base', 'Whisper Base', 'base')
  const small = makeFakeTier('whisper-small', 'Whisper Small', 'small')
  const turbo = makeFakeTier('whisper-turbo', 'Whisper Large v3 Turbo', 'turbo')
  const allBlobs: Record<string, Buffer> = { ...base.blobs, ...small.blobs, ...turbo.blobs }
  let specs: DeviceHardwareSpecs = {
    totalMemoryBytes: 32 * GIB,
    availableMemoryBytes: 14 * GIB,
    cpuCores: 10,
    arch: 'arm64',
    platform: 'darwin',
    freeDiskBytes: 60 * GIB
  }
  const audits: Array<{ event: string; data: Record<string, unknown> }> = []
  const fetchImpl = vi.fn(async (url: string) => {
    const filename = url.split('/').pop() ?? ''
    const blob = allBlobs[filename]
    if (!blob) return new Response(null, { status: 404 })
    return streamResponse(blob)
  })
  const releaseHost = vi.fn(async () => undefined)
  const provisioner = createWhisperDeviceProvisioner({
    rootDir: () => root,
    tiers: {
      'whisper-base': base.spec,
      'whisper-small': small.spec,
      'whisper-turbo': turbo.spec
    },
    readSpecs: async () => specs,
    runtimeAvailable: async () => true,
    isCloudOnly: () => false,
    egressAllowed: () => true,
    selectedEngine: () => 'whisper',
    fetchImpl,
    releaseHost,
    audit: (event, data) => audits.push({ event, data }),
    log: { info: vi.fn(), warn: vi.fn() },
    ...overrides
  })
  return {
    root,
    provisioner,
    audits,
    fetchImpl,
    releaseHost,
    setSpecs: (next: Partial<DeviceHardwareSpecs>) => {
      specs = { ...specs, ...next }
    },
    tiers: { base, small, turbo }
  }
}

describe('whisper-device-provisioner', () => {
  it('downloads, SHA-256 verifies, and audits the recommended tier for a 32 GB 10-core device', async () => {
    const h = setupHarness()
    const progressEvents: number[] = []
    const installed = await h.provisioner.installRecommendedWhisperTier({
      explicit: true,
      onProgress: (p) => progressEvents.push(p.progress)
    })
    expect(installed?.tier.id).toBe('whisper-turbo')
    expect(existsSync(installed!.files.encoder)).toBe(true)
    expect(existsSync(installed!.files.decoder)).toBe(true)
    expect(existsSync(installed!.files.tokens)).toBe(true)
    expect(readFileSync(installed!.files.encoder)).toEqual(h.tiers.turbo.blobs['turbo-encoder.int8.onnx'])
    expect(progressEvents.at(-1)).toBe(1)
    expect(h.audits.map((a) => a.event)).toEqual(['asr.whisper_tier.install_started', 'asr.whisper_tier.ready'])

    const state = await h.provisioner.getWhisperDeviceTierState()
    expect(state.status).toBe('ready')
    expect(state.ready).toBe(true)
    expect(state.recommendedTierId).toBe('whisper-turbo')
    expect(state.activeTierId).toBe('whisper-turbo')
  })

  it('refuses to download before touching the network when free disk headroom is insufficient', async () => {
    const h = setupHarness()
    h.setSpecs({ freeDiskBytes: 200 * 1024 * 1024 })
    await expect(h.provisioner.installRecommendedWhisperTier({ explicit: true })).rejects.toThrow(
      /Not enough free disk space/
    )
    expect(h.fetchImpl).not.toHaveBeenCalled()
  })

  it('rejects a tampered/corrupted payload on SHA-256 mismatch and leaves no final file behind', async () => {
    const h = setupHarness({
      fetchImpl: vi.fn(async (url: string) => {
        const filename = url.split('/').pop() ?? ''
        const real = h.tiers.turbo.blobs[filename]
        const bad = Buffer.from(real)
        bad[0] = bad[0] ^ 0xff
        return streamResponse(bad, real.byteLength)
      })
    })
    await expect(h.provisioner.installRecommendedWhisperTier({ explicit: true })).rejects.toThrow(/did not verify/)
    expect(await h.provisioner.bestInstalledWhisperTier()).toBeNull()
  })

  it('falls back to whisper-small at runtime when available RAM drops below 3 GB and small is installed', async () => {
    const h = setupHarness()
    await h.provisioner.installRecommendedWhisperTier({ explicit: true })
    h.setSpecs({ totalMemoryBytes: 12 * GIB, availableMemoryBytes: 3.5 * GIB })
    await h.provisioner.installRecommendedWhisperTier({ explicit: true })

    // High RAM prefers turbo.
    h.setSpecs({ totalMemoryBytes: 32 * GIB, availableMemoryBytes: 8 * GIB })
    expect((await h.provisioner.bestInstalledWhisperTier())?.tier.id).toBe('whisper-turbo')

    // Low available RAM (< 3 GB) safely falls back to whisper-small.
    h.setSpecs({ totalMemoryBytes: 32 * GIB, availableMemoryBytes: 2 * GIB })
    expect((await h.provisioner.bestInstalledWhisperTier())?.tier.id).toBe('whisper-small')
  })

  it('fetches Whisper Base by itself, whatever larger size the memory would allow', async () => {
    const h = setupHarness()
    h.setSpecs({ totalMemoryBytes: 12 * GIB, availableMemoryBytes: 5 * GIB, cpuCores: 6 })
    expect((await h.provisioner.maybeAutoInstallBestWhisperForDevice())?.tier.id).toBe('whisper-base')
  })

  it('downloads nothing by itself when a larger size is already installed', async () => {
    const h = setupHarness()
    await h.provisioner.installRecommendedWhisperTier({ explicit: true })
    h.fetchImpl.mockClear()
    expect((await h.provisioner.maybeAutoInstallBestWhisperForDevice())?.tier.id).toBe('whisper-turbo')
    expect(h.fetchImpl).not.toHaveBeenCalled()
  })

  it('gives a meeting start Base after a removal, and keeps the removal for later automatic runs', async () => {
    const h = setupHarness()
    await h.provisioner.removeWhisperDeviceModels()
    expect((await h.provisioner.installRecommendedWhisperTier({ explicit: false }))?.tier.id).toBe('whisper-base')
    expect(await h.provisioner.maybeAutoInstallBestWhisperForDevice()).toBeNull()
  })

  it('respects cloud-only policy, egress block, and user removal', async () => {
    const cloudOnly = setupHarness({ isCloudOnly: () => true })
    expect(await cloudOnly.provisioner.maybeAutoInstallBestWhisperForDevice()).toBeNull()
    expect(cloudOnly.fetchImpl).not.toHaveBeenCalled()
    expect((await cloudOnly.provisioner.getWhisperDeviceTierState()).status).toBe('unavailable')

    const egressBlocked = setupHarness({ egressAllowed: () => false })
    expect(await egressBlocked.provisioner.maybeAutoInstallBestWhisperForDevice()).toBeNull()
    expect(egressBlocked.fetchImpl).not.toHaveBeenCalled()

    const h = setupHarness()
    await h.provisioner.maybeAutoInstallBestWhisperForDevice()
    expect(h.fetchImpl).toHaveBeenCalledTimes(3)
    await h.provisioner.removeWhisperDeviceModels()
    expect(h.releaseHost).toHaveBeenCalledTimes(1)
    expect(await h.provisioner.bestInstalledWhisperTier()).toBeNull()
    expect(h.audits.at(-1)?.event).toBe('asr.whisper_tier.removed')

    // Auto-install respects user removal until resetUserRemoved or explicit install.
    h.fetchImpl.mockClear()
    expect(await h.provisioner.maybeAutoInstallBestWhisperForDevice()).toBeNull()
    expect(h.fetchImpl).not.toHaveBeenCalled()

    await h.provisioner.maybeAutoInstallBestWhisperForDevice({ resetUserRemoved: true })
    expect(h.fetchImpl).toHaveBeenCalledTimes(3)
  })

  it('blocks bestInstalledWhisperTier in cloud-only mode or when runtime is unavailable and refreshes memory once', async () => {
    let cloudOnly = false
    let runtimeOk = true
    const refreshFlags: boolean[] = []
    const h = setupHarness({
      isCloudOnly: () => cloudOnly,
      runtimeAvailable: async () => runtimeOk,
      readSpecs: async (refreshMemory) => {
        refreshFlags.push(refreshMemory)
        return {
          totalMemoryBytes: 32 * GIB,
          availableMemoryBytes: 14 * GIB,
          cpuCores: 10,
          arch: 'arm64',
          platform: 'darwin',
          freeDiskBytes: 60 * GIB
        }
      }
    })
    await h.provisioner.installRecommendedWhisperTier({ explicit: true })
    expect(refreshFlags[0]).toBe(true)
    expect((await h.provisioner.bestInstalledWhisperTier())?.tier.id).toBe('whisper-turbo')

    cloudOnly = true
    expect(await h.provisioner.bestInstalledWhisperTier()).toBeNull()
    cloudOnly = false

    runtimeOk = false
    expect(await h.provisioner.bestInstalledWhisperTier()).toBeNull()
  })

  it('cancels an install aborted during async preflight before touching the network', async () => {
    let resolveRuntime!: (ok: boolean) => void
    const h = setupHarness({
      runtimeAvailable: () =>
        new Promise<boolean>((resolve) => {
          resolveRuntime = resolve
        })
    })
    const installing = h.provisioner.installRecommendedWhisperTier({ explicit: true })
    const removing = h.provisioner.removeWhisperDeviceModels()
    resolveRuntime(true)
    expect(await installing).toBeNull()
    await removing
    expect(h.fetchImpl).not.toHaveBeenCalled()
  })
})

describe('a Whisper download that cannot start says why, so setup does not show it downloading', () => {
  it('reports an egress block from the automatic install', async () => {
    const h = setupHarness({ egressAllowed: () => false })
    await h.provisioner.maybeAutoInstallBestWhisperForDevice()
    const state = await h.provisioner.getWhisperDeviceTierState()
    expect(state.status).toBe('error')
    expect(state.error).toMatch(/blocked by network egress policy/)
    expect(h.fetchImpl).not.toHaveBeenCalled()
  })

  it('downloads nothing while the company blocks on-device speech, and says why', async () => {
    const h = setupHarness({ downloadsBlocked: () => true })
    expect(await h.provisioner.maybeAutoInstallBestWhisperForDevice()).toBeNull()
    expect(await h.provisioner.ensureBestWhisperForDevice()).toBeNull()
    expect(await h.provisioner.installRecommendedWhisperTier({ explicit: true })).toBeNull()
    expect(h.fetchImpl).not.toHaveBeenCalled()
    expect((await h.provisioner.getWhisperDeviceTierState()).error).toBe(
      'Your organization turned off on-device speech.'
    )
  })

  it('says to check the connection when the network stack fails, not its error code', async () => {
    const h = setupHarness()
    h.fetchImpl.mockImplementation(async () => {
      throw new Error('net::ERR_NAME_NOT_RESOLVED')
    })
    const sentence = 'The Whisper model could not be downloaded. Check the connection and try again.'
    await expect(h.provisioner.installRecommendedWhisperTier({ explicit: true })).rejects.toThrow(sentence)
    expect((await h.provisioner.getWhisperDeviceTierState()).error).toBe(sentence)
  })

  it('asks only for the missing bytes after a cut download', async () => {
    const h = setupHarness()
    const whole = h.tiers.turbo.blobs[h.tiers.turbo.spec.encoderFile]
    const asked: Array<string | undefined> = []
    let cut = true
    h.fetchImpl.mockImplementation(async (url: string, init?: { headers?: Record<string, string> }) => {
      const name = url.split('/').pop() ?? ''
      const blob = h.tiers.turbo.blobs[name]
      if (name !== h.tiers.turbo.spec.encoderFile) return streamResponse(blob)
      const range = init?.headers?.Range
      asked.push(range)
      if (cut) {
        cut = false
        // The connection ends after ten bytes.
        return new Response(new Uint8Array(whole.subarray(0, 10)), { status: 200 })
      }
      const from = Number(/bytes=(\d+)-/.exec(range ?? '')?.[1] ?? 0)
      return new Response(new Uint8Array(whole.subarray(from)), {
        status: from ? 206 : 200,
        headers: from ? { 'content-range': `bytes ${from}-${whole.length - 1}/${whole.length}` } : {}
      })
    })
    await expect(h.provisioner.installRecommendedWhisperTier({ explicit: true })).rejects.toThrow()
    const installed = await h.provisioner.installRecommendedWhisperTier({ explicit: true })
    expect(asked).toEqual([undefined, 'bytes=10-'])
    expect(readFileSync(installed!.files.encoder)).toEqual(whole)
  })

  it('reports a full disk', async () => {
    const h = setupHarness()
    h.setSpecs({ freeDiskBytes: 0 })
    await h.provisioner.maybeAutoInstallBestWhisperForDevice()
    const state = await h.provisioner.getWhisperDeviceTierState()
    expect(state.status).toBe('error')
    expect(state.error).toMatch(/^Not enough free disk space/)
  })

  it('counts what already arrived against the free space, so a cut download can finish on a full disk', async () => {
    const h = setupHarness()
    const { spec, blobs } = h.tiers.base
    const whole = blobs[spec.encoderFile]
    mkdirSync(join(h.root, spec.id), { recursive: true })
    writeFileSync(join(h.root, spec.id, `${spec.encoderFile}.part`), whole.subarray(0, 10))
    // Exactly the room the rest needs, plus the headroom.
    h.setSpecs({ freeDiskBytes: spec.totalBytes - 10 + 512 * 1024 * 1024 })
    await h.provisioner.maybeAutoInstallBestWhisperForDevice()
    expect((await h.provisioner.getWhisperDeviceTierState()).error).toBeUndefined()
    expect(readFileSync(join(h.root, spec.id, spec.encoderFile))).toEqual(whole)
  })

  it('reports a cut download under the size that was being fetched, not the one advised for this PC', async () => {
    const h = setupHarness()
    h.fetchImpl.mockImplementation(async () => {
      throw new Error('net::ERR_INTERNET_DISCONNECTED')
    })
    await h.provisioner.maybeAutoInstallBestWhisperForDevice()
    const state = await h.provisioner.getWhisperDeviceTierState()
    expect(state.recommendedTierId).toBe('whisper-turbo')
    expect(state).toMatchObject({ status: 'error', label: h.tiers.base.spec.label })
  })

  it('keeps what arrived when stopped from a card, and does not restart by itself', async () => {
    const h = setupHarness()
    const { spec, blobs } = h.tiers.base
    h.fetchImpl.mockImplementation(async (url: string, init?: { signal?: AbortSignal }) => {
      const blob = blobs[url.split('/').pop() ?? '']
      // Ten bytes arrive, then nothing until the download is stopped.
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(blob.subarray(0, 10)))
            init?.signal?.addEventListener('abort', () => controller.error(new Error('aborted')))
          }
        })
      )
    })
    const running = h.provisioner.installRecommendedWhisperTier({ explicit: false })
    const part = join(h.root, spec.id, `${spec.files[0].filename}.part`)
    await vi.waitFor(() => expect(statSync(part).size).toBe(10))
    h.provisioner.stopWhisperDownload()
    await expect(running).resolves.toBeNull()
    expect(statSync(part).size).toBe(10)
    expect((await h.provisioner.getWhisperDeviceTierState()).status).toBe('idle')
    const calls = h.fetchImpl.mock.calls.length
    await h.provisioner.maybeAutoInstallBestWhisperForDevice()
    expect(h.fetchImpl.mock.calls.length).toBe(calls)
  })
})

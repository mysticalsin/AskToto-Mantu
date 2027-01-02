import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  VOXTRAL_REALTIME_4B_SPEC,
  evaluateVoxtralHardware,
  selectHardwareSpeechProfile,
  type VoxtralModelSpec
} from '@shared/speech-hardware-tier'
import {
  buildVoxtralLlamaServerArgs,
  buildVoxtralTranscribePayload,
  createVoxtralProvisioner
} from './voxtral-provisioner'

const GIB = 1024 ** 3

function makeSyntheticSpec(): { spec: VoxtralModelSpec; ggufBytes: Uint8Array; mmprojBytes: Uint8Array } {
  const ggufBytes = new Uint8Array(Buffer.from('synthetic-voxtral-4b-realtime-gguf-payload'))
  const mmprojBytes = new Uint8Array(Buffer.from('synthetic-voxtral-4b-realtime-mmproj-payload'))
  const ggufSha = createHash('sha256').update(ggufBytes).digest('hex')
  const mmprojSha = createHash('sha256').update(mmprojBytes).digest('hex')
  const gguf = {
    filename: 'Voxtral-Mini-4B-Realtime-2602-Q4_K_M.gguf',
    bytes: ggufBytes.byteLength,
    sha256: ggufSha,
    url: 'https://huggingface.co/ggml-org/Voxtral-Mini-4B-Realtime-2602-GGUF/resolve/0b0f7ac97a2bc290053ec2339b70227c59ae6386/Voxtral-Mini-4B-Realtime-2602-Q4_K_M.gguf'
  }
  const mmproj = {
    filename: 'mmproj-Voxtral-Mini-4B-Realtime-2602-Q8_0.gguf',
    bytes: mmprojBytes.byteLength,
    sha256: mmprojSha,
    url: 'https://huggingface.co/ggml-org/Voxtral-Mini-4B-Realtime-2602-GGUF/resolve/0b0f7ac97a2bc290053ec2339b70227c59ae6386/mmproj-Voxtral-Mini-4B-Realtime-2602-Q8_0.gguf'
  }
  return {
    ggufBytes,
    mmprojBytes,
    spec: {
      ...VOXTRAL_REALTIME_4B_SPEC,
      gguf,
      mmproj,
      files: [gguf, mmproj],
      totalBytes: gguf.bytes + mmproj.bytes
    }
  }
}

function streamResponse(bytes: Uint8Array): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.slice(0, Math.floor(bytes.byteLength / 2)))
      controller.enqueue(bytes.slice(Math.floor(bytes.byteLength / 2)))
      controller.close()
    }
  })
  return new Response(body, { status: 200 })
}

describe('Mistral Voxtral-Mini-4B-Realtime-2602 (Voice-to-Text) hardware gating & provisioner', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'metis-voxtral-test-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('pins VOXTRAL_REALTIME_4B_SPEC to exact immutable HuggingFace commit SHA and verified SHA-256 digests', () => {
    expect(VOXTRAL_REALTIME_4B_SPEC.id).toBe('mistralai/voxtral-mini-4b-realtime-2602')
    expect(VOXTRAL_REALTIME_4B_SPEC.revision).toBe('0b0f7ac97a2bc290053ec2339b70227c59ae6386')
    expect(VOXTRAL_REALTIME_4B_SPEC.license).toBe('Apache-2.0')
    expect(VOXTRAL_REALTIME_4B_SPEC.gguf.sha256).toBe(
      'aa7a91fd78a896562642c61950887ec18c999425ab064bfc5ca9e64f8f5b29be'
    )
    expect(VOXTRAL_REALTIME_4B_SPEC.mmproj.sha256).toBe(
      'f28ae3e40f2b610c1c39b5c936ae854b73d0fc487518c6f69b76c22dbcea9ee3'
    )
    expect(VOXTRAL_REALTIME_4B_SPEC.totalBytes).toBe(2_551_244_000 + 1_063_756_032)
    expect(VOXTRAL_REALTIME_4B_SPEC.languages).toHaveLength(13)
    expect(VOXTRAL_REALTIME_4B_SPEC.languages).toContain('fr')
    expect(VOXTRAL_REALTIME_4B_SPEC.languages).toContain('ar')
  })

  it('blocks low-end 4c/8GB laptops and recommends Voxtral Realtime 4B only on >=16GB RAM / >=6 cores with headroom', () => {
    const lowEnd = selectHardwareSpeechProfile({
      totalMemoryBytes: 8 * GIB,
      availableMemoryBytes: 3 * GIB,
      cpuCores: 4,
      arch: 'x64',
      platform: 'win32',
      freeDiskBytes: 20 * GIB
    })
    expect(lowEnd.voxtral.eligible).toBe(false)
    expect(lowEnd.voxtral.recommended).toBe(false)
    expect(lowEnd.s1MiniDefaultActive).toBe(true)

    const highEnd = evaluateVoxtralHardware({
      totalMemoryBytes: 32 * GIB,
      availableMemoryBytes: 12 * GIB,
      cpuCores: 10,
      arch: 'arm64',
      platform: 'darwin',
      freeDiskBytes: 40 * GIB
    })
    expect(highEnd.eligible).toBe(true)
    expect(highEnd.recommended).toBe(true)

    const lowDisk = evaluateVoxtralHardware({
      totalMemoryBytes: 32 * GIB,
      availableMemoryBytes: 12 * GIB,
      cpuCores: 10,
      arch: 'arm64',
      platform: 'darwin',
      freeDiskBytes: 3 * GIB
    })
    expect(lowDisk.eligible).toBe(false)
  })

  it('streams, SHA-256 verifies, installs, guards 5GB runtime RAM floor, and cleanly removes Voxtral', async () => {
    const { spec, ggufBytes, mmprojBytes } = makeSyntheticSpec()
    let availBytes = 10 * GIB

    const prov = createVoxtralProvisioner({
      rootDir: () => root,
      spec,
      readSpecs: async () => ({
        totalMemoryBytes: 32 * GIB,
        availableMemoryBytes: availBytes,
        cpuCores: 10,
        arch: 'arm64',
        platform: 'darwin',
        freeDiskBytes: 50 * GIB
      }),
      llamaServerAvailable: () => true,
      isCloudOnly: () => false,
      downloadsBlocked: () => false,
      egressAllowed: () => true,
      fetchImpl: async (url) => (url.includes('mmproj') ? streamResponse(mmprojBytes) : streamResponse(ggufBytes)),
      log: { info: () => undefined, warn: () => undefined }
    })

    const initial = await prov.getState()
    expect(initial.eligible).toBe(true)
    expect(initial.ready).toBe(false)
    expect(initial.status).toBe('idle')

    const installed = await prov.install()
    expect(installed).not.toBeNull()
    expect(existsSync(installed!.ggufPath)).toBe(true)
    expect(existsSync(installed!.mmprojPath)).toBe(true)

    const args = buildVoxtralLlamaServerArgs(installed!, 18123, 10)
    expect(args).toContain('--mmproj')
    expect(args).toContain('-t')
    expect(args[args.indexOf('-t') + 1]).toBe('5')

    const readyState = await prov.getState()
    expect(readyState.status).toBe('ready')
    expect(readyState.ready).toBe(true)
    expect(readyState.progress).toBe(1)

    // Runtime admission passes with 10 GB free and gracefully refuses under 3 GB free (zero stutter).
    expect(await prov.canRunNow()).not.toBeNull()
    availBytes = 3 * GIB
    expect(await prov.canRunNow()).toBeNull()

    await prov.remove()
    expect(existsSync(installed!.ggufPath)).toBe(false)
    const afterRemove = await prov.getState()
    expect(afterRemove.ready).toBe(false)
    expect(afterRemove.userRemoved).toBe(true)
  })

  it('rejects tampered downloads on SHA-256 mismatch and leaves no partial file behind', async () => {
    const { spec, mmprojBytes } = makeSyntheticSpec()
    const corrupted = new Uint8Array(spec.gguf.bytes)
    corrupted.fill(0x55)

    const prov = createVoxtralProvisioner({
      rootDir: () => root,
      spec,
      readSpecs: async () => ({
        totalMemoryBytes: 32 * GIB,
        availableMemoryBytes: 12 * GIB,
        cpuCores: 10,
        arch: 'arm64',
        platform: 'darwin',
        freeDiskBytes: 50 * GIB
      }),
      llamaServerAvailable: () => true,
      isCloudOnly: () => false,
      downloadsBlocked: () => false,
      egressAllowed: () => true,
      fetchImpl: async (url) => (url.includes('mmproj') ? streamResponse(mmprojBytes) : streamResponse(corrupted)),
      log: { info: () => undefined, warn: () => undefined }
    })

    await expect(prov.install()).rejects.toThrow(/SHA-256|verify/i)
    expect(prov.installedFiles()).toBeNull()
  })

  it('downloads nothing when the company allows no speech download', async () => {
    const { spec } = makeSyntheticSpec()
    const fetched: string[] = []
    const prov = createVoxtralProvisioner({
      rootDir: () => root,
      spec,
      readSpecs: async () => ({
        totalMemoryBytes: 32 * GIB,
        availableMemoryBytes: 12 * GIB,
        cpuCores: 10,
        arch: 'arm64',
        platform: 'darwin',
        freeDiskBytes: 50 * GIB
      }),
      llamaServerAvailable: () => true,
      isCloudOnly: () => false,
      downloadsBlocked: () => 'Your organization turned off on-device speech.',
      egressAllowed: () => true,
      fetchImpl: async (url) => {
        fetched.push(url)
        return new Response(null, { status: 500 })
      },
      log: { info: () => undefined, warn: () => undefined }
    })

    await expect(prov.install()).rejects.toThrow(/turned off on-device speech/)
    expect(fetched).toEqual([])
  })

  it('builds pure voice-to-text input_audio payload for llama-server and rejects empty chunks', () => {
    const payload = buildVoxtralTranscribePayload('UklGRiQAAABXQVZF', 'French')
    expect(payload.model).toBe(VOXTRAL_REALTIME_4B_SPEC.gguf.filename)
    expect(payload.temperature).toBe(0)
    expect(payload.messages[0].content[0]).toEqual({
      type: 'text',
      text: 'Transcribe this speech verbatim into plain text with no commentary. Language: French.'
    })
    expect(payload.messages[0].content[1]).toEqual({
      type: 'input_audio',
      input_audio: { data: 'UklGRiQAAABXQVZF', format: 'wav' }
    })
    expect(() => buildVoxtralTranscribePayload('')).toThrow()
  })
})

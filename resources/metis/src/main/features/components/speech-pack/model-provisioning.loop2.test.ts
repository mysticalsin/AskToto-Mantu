import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PARAKEET_SPEECH_BYTES } from '@shared/speech-model-pin'
import { defaultSpeechDisclosure } from '../../../../renderer/src/features/settings/speech-disclosure'
import {
  PARAKEET_TDT_V3_INT8,
  componentDownloadBytes,
  type SpeechPackComponent,
  type SpeechPackComponentId
} from './manifest'
import {
  driveModelProvisioning,
  initialModelProvisioningState,
  transitionModelProvisioning,
  type ModelProvisioningState
} from './model-provisioning'
import { createSpeechPackEngine, type SpeechPackEngine, type SpeechPackEngineOptions } from './engine'
import { componentManifestIdentity } from './resolver'
import { createSpeechPackService } from '../index'
import { rangeHandler, serve, sha256Hex, type FixtureServer } from './test-helpers/test-server.fixture'

vi.mock('electron', () => ({
  utilityProcess: {
    fork: () => {
      throw new Error('no utility host')
    }
  },
  app: { getPath: () => '/tmp' },
  net: { isOnline: () => true }
}))

const bytes = randomBytesSafe(8_000)
function randomBytesSafe(n: number): Buffer {
  const out = Buffer.alloc(n)
  for (let i = 0; i < n; i++) out[i] = (i * 17 + 3) & 0xff
  return out
}

describe('disclosure and opt-out guards', () => {
  it('does not start a download until the short disclosure has been shown', () => {
    const driven = driveModelProvisioning(initialModelProvisioningState, {
      verified: false,
      enoughDisk: true,
      online: true,
      disclosureShown: false
    })
    expect(driven.startDownload).toBe(false)
    expect(driven.state.kind).toBe('DisclosurePending')
  })

  it('a declined profile does not auto-start on the next launch', () => {
    const declined: ModelProvisioningState = { kind: 'Declined' }
    const again = transitionModelProvisioning(declined, { type: 'appStarted', verified: false, disclosureShown: true })
    expect(again.state.kind).toBe('Declined')
    expect(again.startDownload).toBe(false)
    const driven = driveModelProvisioning(declined, {
      verified: false,
      enoughDisk: true,
      online: true,
      disclosureShown: true,
      declined: true
    })
    expect(driven.startDownload).toBe(false)
    expect(driven.state.kind).toBe('Declined')
  })

  it('a persisted user pause does not auto-start on the next launch', () => {
    const paused: ModelProvisioningState = {
      kind: 'Paused',
      reason: 'userPaused',
      progress: 4,
      bytes: 4,
      offset: 4
    }
    const started = transitionModelProvisioning(paused, { type: 'appStarted', verified: false, disclosureShown: true })
    expect(started.state).toMatchObject({ kind: 'Paused', reason: 'userPaused', offset: 4 })
    expect(started.startDownload).toBe(false)
  })

  it('a restored Ready re-enters Verifying when the files are not confirmed', () => {
    const restored = transitionModelProvisioning({ kind: 'Ready' }, { type: 'appStarted', verified: false })
    expect(restored.state.kind).toBe('Verifying')
    expect(restored.startDownload).toBe(false)
    const bad = transitionModelProvisioning(restored.state, { type: 'checksumBad' })
    expect(bad.state.kind).not.toBe('Ready')
  })
})

describe('default speech disclosure names the pinned Parakeet pack', () => {
  it('names Parakeet and the pin size even when another engine is selected', () => {
    const pin = componentDownloadBytes(PARAKEET_TDT_V3_INT8)
    expect(PARAKEET_SPEECH_BYTES).toBe(pin)
    expect(defaultSpeechDisclosure(pin, 'whisper')).toBe(
      'Parakeet downloads from huggingface.co (640 MB) and runs on this device.'
    )
    expect(defaultSpeechDisclosure(pin, 'whisper')).not.toContain('Whisper')
  })
})

describe('default provisioning service guards', () => {
  it('does not enqueue before the disclosure is shown', async () => {
    const root = mkdtempSync(join(tmpdir(), 'prov-choice-'))
    try {
      const first = serviceAt(root)
      await first.service.startDefaultProvisioning({ online: () => true })
      expect(first.enqueue).not.toHaveBeenCalled()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('a decline or pause is still in force for the next service', async () => {
    const root = mkdtempSync(join(tmpdir(), 'prov-choice-'))
    try {
      const first = serviceAt(root)
      await first.service.noteDisclosureShown()
      await first.service.setProvisioningChoice('decline')
      const second = serviceAt(root)
      await second.service.noteDisclosureShown()
      await second.service.startDefaultProvisioning({ online: () => true })
      expect(second.enqueue).not.toHaveBeenCalled()
      await second.service.setProvisioningChoice('allow')
      await second.service.setProvisioningChoice('pause')
      const third = serviceAt(root)
      await third.service.startDefaultProvisioning({ online: () => true })
      expect(third.enqueue).not.toHaveBeenCalled()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('releases the writer only when the settled transaction is the active one', async () => {
    let settled: SpeechPackEngineOptions['onTransactionSettled']
    const enqueue = vi.fn()
    const service = createSpeechPackService({
      resourcesRoot: '/missing',
      packaged: false,
      rootDir: mkdtempSync(join(tmpdir(), 'prov-writer-')),
      selectedEngine: () => 'parakeet',
      policyAllowsTransfer: () => true,
      featureEnabled: () => true,
      fixtureWavPath: '/fixture.wav',
      createEngine: (options) => {
        settled = options.onTransactionSettled
        return fakeEngine(enqueue)
      }
    })
    await service.noteDisclosureShown()
    await service.startDefaultProvisioning({ online: () => true })
    expect(enqueue).toHaveBeenCalledTimes(1)
    settled?.('asr.parakeet-tdt-0.6b-v3-int8', Symbol('stale'))
    await service.startDefaultProvisioning({ online: () => true })
    expect(enqueue).toHaveBeenCalledTimes(1)
  })
})

describe('real transfer path with a local fake source', () => {
  let dir = ''
  let root = ''
  let server: FixtureServer | undefined
  const wav = randomBytesSafe(32)

  afterEach(async () => {
    await server?.close()
    server = undefined
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  function lay(prefix: string): void {
    dir = mkdtempSync(join(tmpdir(), prefix))
    root = join(dir, 'packs')
    writeFileSync(join(dir, 'en.wav'), wav)
  }

  function openEngine(component: SpeechPackComponent, over: Partial<SpeechPackEngineOptions> = {}) {
    return createSpeechPackEngine({
      rootDir: root,
      fixtureWavPath: join(dir, 'en.wav'),
      fixture: { bytes: wav.length, sha256: sha256Hex(wav) },
      selfTest: async () => 'hello',
      components: [component],
      sleep: async () => undefined,
      freeBytes: () => Number.MAX_SAFE_INTEGER,
      emitIntervalMs: 0,
      resumeScope: 'scope-1',
      ...over
    })
  }

  it('a checksum mismatch never reaches Ready and deletes the partial file', async () => {
    lay('prov-tamper-')
    const body = randomBytesSafe(4_000)
    const pin = sha256Hex(body)
    const flipped = Buffer.from(body)
    flipped[10] ^= 0xff
    server = await serve((_req, res) => {
      res.setHeader('content-type', 'application/octet-stream')
      res.end(flipped)
    })
    const component = oneFile(server.base, body.length, pin)
    const engine = openEngine(component)
    engine.enqueue([component.id])
    await engine.whenIdle()
    expect(engine.getState(component.id).status).not.toBe('ready')
    expect(existsSync(join(root, '.staging', component.id, '1', 'model.bin.partial'))).toBe(false)
  })

  it('a second claim on the service writer does not enqueue again', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'prov-claim-'))
    try {
      const { service, enqueue } = serviceAt(rootDir)
      await service.noteDisclosureShown()
      await service.startDefaultProvisioning({ online: () => true })
      await service.startDefaultProvisioning({ online: () => true })
      expect(enqueue).toHaveBeenCalledTimes(1)
    } finally {
      rmSync(rootDir, { recursive: true, force: true })
    }
  })

  it('a resumed download re-hashes every byte, so a corrupt prefix is not the activated file', async () => {
    lay('prov-resume-')
    const body = randomBytesSafe(6_000)
    const pin = sha256Hex(body)
    server = await serve((req, res, i) => rangeHandler(body)(req, res, i))
    const component = oneFile(server.base, body.length, pin)
    const partial = join(root, '.staging', component.id, '1', 'model.bin.partial')
    const prefix = Buffer.from(body.subarray(0, 1_000))
    prefix[0] ^= 0xff
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(root, '.staging', component.id, '1'), { recursive: true })
    writeFileSync(partial, prefix)
    writeFileSync(`${partial}.json`, JSON.stringify({ validator: '"v1"' }))
    const engine = openEngine(component)
    engine.enqueue([component.id])
    await engine.whenIdle()
    const activated = join(root, component.id, '1', 'model.bin')
    if (existsSync(activated)) expect(sha256Hex(readFileSync(activated))).toBe(pin)
    expect(existsSync(partial)).toBe(false)
    expect(engine.getState(component.id).status === 'ready' || engine.getState(component.id).status === 'error').toBe(
      true
    )
  })
})

function oneFile(base: string, size: number, sha256: string): SpeechPackComponent {
  return {
    id: 'asr.whisper-base-q8',
    version: '1',
    files: [{ path: 'model.bin', bytes: size, sha256 }],
    source: { kind: 'files', baseUrl: `${base}/pin` }
  }
}

function serviceAt(root: string) {
  const enqueue = vi.fn()
  const service = createSpeechPackService({
    resourcesRoot: '/missing',
    packaged: false,
    rootDir: root,
    selectedEngine: () => 'parakeet',
    policyAllowsTransfer: () => true,
    featureEnabled: () => true,
    fixtureWavPath: '/fixture.wav',
    hostAllowed: () => true,
    engineRuntimeReady: async () => true,
    createEngine: () => fakeEngine(enqueue)
  })
  return { service, enqueue }
}

function fakeEngine(enqueue: ReturnType<typeof vi.fn>): SpeechPackEngine {
  return {
    initialise: async () => undefined,
    getState: () => ({ status: 'not-installed' }),
    states: () => ({}) as Record<SpeechPackComponentId, never>,
    subscribe: () => () => undefined,
    enqueue: enqueue as SpeechPackEngine['enqueue'],
    repair: vi.fn(),
    pause: vi.fn(),
    cancel: vi.fn(),
    whenIdle: async () => undefined,
    evict: async () => ({ ok: true, bytesFreed: 0 })
  }
}

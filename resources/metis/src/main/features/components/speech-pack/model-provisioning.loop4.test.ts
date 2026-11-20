import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SpeechPackEngine } from './engine'
import { PARAKEET_TDT_V3_INT8, type SpeechPackComponentId } from './manifest'
import { readProvisioningChoice } from './model-provisioning-choice'
import type { PackageRuntimeContract } from './package-contract'
import { componentManifestIdentity } from './resolver'
import { createSpeechPackService } from '../index'

vi.mock('electron', () => ({
  utilityProcess: {
    fork: () => {
      throw new Error('no utility host')
    }
  },
  app: { getPath: () => '/tmp' },
  net: { isOnline: () => true }
}))

const PARAKEET = PARAKEET_TDT_V3_INT8
const IDENTITY = componentManifestIdentity(PARAKEET)
const lean: PackageRuntimeContract = {
  status: 'verified',
  profile: 'lean',
  inventory: {
    schema: 1,
    profile: 'lean',
    platform: 'darwin',
    arch: 'arm64',
    appVersion: '2.12.0',
    electronVersion: '43.8.3',
    sourceCommit: 'a'.repeat(40),
    coreFiles: [],
    identity: 'b'.repeat(64)
  }
}

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('lean Turn off', () => {
  it('a lean Turn off survives relaunch and nothing enqueues', async () => {
    const root = mkdtempSync(join(tmpdir(), 'lean-turn-off-'))
    roots.push(root)
    const first = serviceAt(root)
    await expect(
      first.service.action({ componentId: PARAKEET.id, action: 'provisioning-off', manifestIdentity: IDENTITY })
    ).resolves.toEqual({ ok: true })
    expect((await readProvisioningChoice(root)).declined).toBe(true)

    const restarted = serviceAt(root)
    await restarted.service.admitAutoBackup({
      componentId: PARAKEET.id,
      manifestIdentity: IDENTITY,
      resumeScope: 'persisted-scope'
    })
    expect(first.enqueue).not.toHaveBeenCalled()
    expect(restarted.enqueue).not.toHaveBeenCalled()
  })
})

function serviceAt(root: string) {
  const enqueue = vi.fn()
  const service = createSpeechPackService({
    resourcesRoot: '/missing',
    packaged: true,
    rootDir: root,
    selectedEngine: () => 'parakeet',
    policyAllowsTransfer: () => true,
    featureEnabled: () => true,
    fixtureWavPath: '/fixture.wav',
    hostAllowed: () => true,
    engineRuntimeReady: async () => true,
    packageRuntimeContract: async () => lean,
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

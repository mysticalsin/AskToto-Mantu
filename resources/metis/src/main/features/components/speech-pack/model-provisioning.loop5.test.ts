import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SpeechPackEngine } from './engine'
import { PARAKEET_TDT_V3_INT8, type SpeechPackComponentId } from './manifest'
import { provisioningChoicePath, readProvisioningChoice } from './model-provisioning-choice'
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

describe('fresh lean Turn off', () => {
  it('a fresh lean profile with no speech-pack dir keeps Turn off and does not enqueue', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'fresh-lean-'))
    roots.push(parent)
    const root = join(parent, 'speech-packs')
    expect(existsSync(root)).toBe(false)
    const first = serviceAt(root)
    await expect(
      first.service.action({ componentId: PARAKEET.id, action: 'provisioning-off', manifestIdentity: IDENTITY })
    ).resolves.toEqual({ ok: true })
    expect(existsSync(provisioningChoicePath(root))).toBe(true)
    expect(statSync(root).mode & 0o777).toBe(0o700)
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

  it('a failed choice write surfaces an error and is not treated as saved', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'choice-write-fail-'))
    roots.push(parent)
    const blocker = join(parent, 'not-a-directory')
    writeFileSync(blocker, 'x')
    const root = join(blocker, 'speech-packs')
    const { service, enqueue } = serviceAt(root)
    await expect(
      service.action({ componentId: PARAKEET.id, action: 'provisioning-off', manifestIdentity: IDENTITY })
    ).resolves.toEqual({ ok: false, reason: 'unavailable' })
    expect(existsSync(provisioningChoicePath(root))).toBe(false)
    expect((await readProvisioningChoice(root)).declined).toBe(false)
    expect(enqueue).not.toHaveBeenCalled()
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

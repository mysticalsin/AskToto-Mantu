import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakePackServer, type FakePackServer } from '../../../../test-helpers/fake-pack-server'
import {
  backupUsable,
  createAutoBackup,
  shouldArmAutoBackup,
  type AutoBackup,
  type BackupBlockReason
} from './auto-backup'
import { createSpeechPackEngine } from './engine'
import { PARAKEET_TDT_V3_INT8, componentBytes, type SpeechPackComponent } from './manifest'
import type { PackageRuntimeContract } from './package-contract'
import { componentManifestIdentity, resolveSpeechPack } from './resolver'
import { createSpeechBackupStateStore, speechBackupStatePath, type SpeechBackupState } from './speech-backup-state'
import { sha256Hex } from './test-helpers/test-server.fixture'
import { createSpeechPackService } from '../index'

vi.mock('electron', () => ({
  utilityProcess: {
    fork: () => {
      throw new Error('Unexpected real utility host in auto-backup test')
    }
  }
}))

// The real service and engine run against small synthetic components served by the in-process fake pack server.
// The real Parakeet manifest is never fetched; the https host is rewritten to the loopback server at the fetch seam.
const MIN = 60_000
const HOUR = 60 * MIN
const A = randomBytes(60_000)
const B = randomBytes(5_000)
const PIN = `/test/model/resolve/${'0'.repeat(40)}`
const component: SpeechPackComponent = {
  ...PARAKEET_TDT_V3_INT8,
  files: [
    { path: 'a.bin', bytes: A.length, sha256: sha256Hex(A) },
    { path: 'b.txt', bytes: B.length, sha256: sha256Hex(B) }
  ],
  source: { kind: 'files', baseUrl: `https://huggingface.co${PIN}` }
}
const IDENTITY = componentManifestIdentity(component)
const WAV = randomBytes(2_000)
const leanContract: PackageRuntimeContract = {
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

interface Env {
  policyBlocked: boolean
  cloudOnly: boolean
  egressBlocked: boolean
  serviceEgressBlocked: boolean
  capture: boolean
  captureId: string
  free: number
  /** The next response delivers this many body bytes, then stalls until the transfer is aborted. */
  stallAfterBytes: number | null
}

let dir: string
let server: FakePackServer
let env: Env
let clock: { t: number }
let audits: Array<[string, Record<string, unknown>]>
let worlds: Array<{ backup: AutoBackup; shutdown: () => Promise<void> }>
let selfTest: ReturnType<typeof vi.fn>
let scopeCounter: number

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'auto-backup-'))
  await writeFile(join(dir, 'en.wav'), WAV)
  server = await fakePackServer({ [`${PIN}/a.bin`]: A, [`${PIN}/b.txt`]: B })
  env = {
    policyBlocked: false,
    cloudOnly: false,
    egressBlocked: false,
    serviceEgressBlocked: false,
    capture: false,
    captureId: 'capture-0',
    free: Number.MAX_SAFE_INTEGER,
    stallAfterBytes: null
  }
  clock = { t: 1_700_000_000_000 }
  audits = []
  worlds = []
  selfTest = vi.fn(async () => 'hello')
  scopeCounter = 0
})
afterEach(async () => {
  for (const world of worlds) await world.shutdown().catch(() => undefined)
  await server.close()
  // Dropping a partial writes the state once more when it ends, which can be after stop(): Windows then finds the folder
  // not empty.
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

const packsRoot = (): string => join(dir, 'speech-packs')
const stagingDir = (): string => join(packsRoot(), '.staging', component.id)
const statePath = (): string => speechBackupStatePath(dir)
const readState = async (): Promise<SpeechBackupState> => JSON.parse(await readFile(statePath(), 'utf8'))
const aRequests = (): FakePackServer['requests'] => server.requests.filter((request) => request.path.endsWith('/a.bin'))
const rangeStart = (header: string | null): number => Number(/^bytes=(\d+)-$/.exec(header ?? '')?.[1])
const audited = (event: string): Array<Record<string, unknown>> =>
  audits.filter(([name]) => name === event).map(([, detail]) => detail)

async function waitFor(predicate: () => boolean | Promise<boolean>, what: string, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function fakeScheduler() {
  const timers: Array<{ ms: number; fn: () => void; cancelled: boolean; fired: boolean }> = []
  const pending = () => timers.filter((timer) => !timer.cancelled && !timer.fired)
  return {
    timers,
    pending,
    arm: (ms: number, fn: () => void) => {
      const timer = { ms, fn, cancelled: false, fired: false }
      timers.push(timer)
      return () => {
        timer.cancelled = true
      }
    },
    fire() {
      const live = pending()
      expect(live, 'exactly one timer is pending').toHaveLength(1)
      live[0].fired = true
      live[0].fn()
    }
  }
}

/** Real fetch against the fake server, with the pinned https host rewritten to loopback and an optional stall. */
const rewritingFetch: typeof fetch = async (input, init) => {
  const response = await fetch(String(input).replace('https://huggingface.co', server.base), init)
  const limit = env.stallAfterBytes
  if (limit === null || !response.body || response.status >= 300) return response
  env.stallAfterBytes = null
  const reader = response.body.getReader()
  let sent = 0
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (sent >= limit) {
        await new Promise<void>((_, reject) =>
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), {
            once: true
          })
        )
        return
      }
      const { done, value } = await reader.read()
      if (done) return controller.close()
      const chunk = value.subarray(0, limit - sent)
      sent += chunk.length
      controller.enqueue(chunk)
    },
    cancel: () => reader.cancel()
  })
  return new Response(stream, { status: response.status, headers: response.headers })
}

async function boot(options: { contract?: PackageRuntimeContract; random?: () => number } = {}): Promise<{
  service: ReturnType<typeof createSpeechPackService>
  backup: AutoBackup
  sched: ReturnType<typeof fakeScheduler>
  /** The latest state write. Rejects with the write's own error. */
  saved: () => Promise<void>
}> {
  const sched = fakeScheduler()
  // The backup writes its state without the caller awaiting it, so keep the promise for the tests to await. Reading
  // the state file in a loop instead would open it while the store renames over it, which Windows can refuse.
  const store = createSpeechBackupStateStore(statePath(), { newScope: () => `scope-${++scopeCounter}` })
  let lastSave: Promise<void> = Promise.resolve()
  const service = createSpeechPackService({
    resourcesRoot: join(dir, 'resources'),
    packaged: true,
    rootDir: packsRoot(),
    // The user's selected engine and the speech-pack feature flag play no part in the lean backup.
    selectedEngine: () => 'apple',
    featureEnabled: () => false,
    policyAllowsTransfer: () => !env.policyBlocked,
    captureActive: () => env.capture,
    captureIdentity: () => env.captureId,
    fixtureWavPath: join(dir, 'en.wav'),
    components: [component],
    packageRuntimeContract: async () => options.contract ?? leanContract,
    engineRuntimeReady: async () => true,
    hostAllowed: () => !env.serviceEgressBlocked,
    createEngine: (engineOptions) =>
      // Object.assign keeps the service's lazy resumeScope accessor intact.
      createSpeechPackEngine(
        Object.assign(engineOptions, {
          fetch: rewritingFetch,
          fixture: { bytes: WAV.length, sha256: sha256Hex(WAV) },
          selfTest,
          sleep: async () => undefined,
          freeBytes: () => env.free,
          emitIntervalMs: 0,
          timing: { ...engineOptions.timing, maxAttempts: 2 }
        })
      )
  })
  const blockReason = (): BackupBlockReason | null =>
    env.policyBlocked ? 'policy' : env.cloudOnly ? 'cloud-only' : env.egressBlocked ? 'egress' : null
  const backup = createAutoBackup({
    componentId: component.id,
    manifestIdentity: IDENTITY,
    bytesTotal: componentBytes(component),
    store: { load: () => store.load(), save: (state) => (lastSave = store.save(state)) },
    arm: sched.arm,
    now: () => clock.t,
    random: options.random ?? (() => 0.5),
    newScope: () => `scope-${++scopeCounter}`,
    blockReason,
    captureActive: () => env.capture,
    admit: (request) => service.admitAutoBackup(request),
    engineState: () => service.autoBackupEngineState(),
    isReady: async () => (await resolveSpeechPack(packsRoot(), component)).status === 'ready',
    freeBytes: async () => env.free,
    discardPartial: async () => {
      await service.action({ componentId: component.id, action: 'cancel', manifestIdentity: IDENTITY })
      await rm(stagingDir(), { recursive: true, force: true })
    },
    subscribe: (listener) => service.subscribe(listener),
    audit: (event, detail) => audits.push([event, detail])
  })
  worlds.push({
    backup,
    shutdown: async () => {
      await backup.stop()
      await service.shutdown()
    }
  })
  return { service, backup, sched, saved: () => lastSave }
}

const reachReady = async (backup: AutoBackup): Promise<void> =>
  waitFor(() => backup.status().state === 'ready', 'the backup to be ready')

describe('which packages arm the backup', () => {
  it('arms only on a verified lean package', () => {
    expect(shouldArmAutoBackup(leanContract)).toBe(true)
    expect(shouldArmAutoBackup({ ...leanContract, profile: 'full' } as PackageRuntimeContract)).toBe(false)
    expect(shouldArmAutoBackup({ status: 'legacy-full', profile: 'full', inventory: null })).toBe(false)
    expect(shouldArmAutoBackup({ status: 'development', profile: 'development', inventory: null })).toBe(false)
    expect(shouldArmAutoBackup({ status: 'invalid', reason: 'profile-invalid', profile: null, inventory: null })).toBe(
      false
    )
  })
})

describe('automatic Parakeet backup', () => {
  it('arms 60 s after start, downloads, verifies, self-tests and reaches ready, auditing started and ready', async () => {
    const { backup, sched } = await boot()
    await backup.start()
    expect(sched.pending().map((timer) => timer.ms)).toEqual([MIN])
    expect(server.requests).toHaveLength(0)
    sched.fire()
    await reachReady(backup)
    expect(selfTest).toHaveBeenCalledTimes(1)
    expect((await resolveSpeechPack(packsRoot(), component)).status).toBe('ready')
    expect(audited('speech.backup.started')).toEqual([
      { componentId: component.id, bytesTotal: componentBytes(component), resumedBytes: 0 }
    ])
    expect(audited('speech.backup.ready')).toEqual([{ componentId: component.id }])
    expect(backup.status()).toMatchObject({ state: 'ready', bytesDone: componentBytes(component) })
    // Content-free: ids, byte counts and kinds only.
    expect(JSON.stringify(audits)).not.toMatch(/https?:|huggingface|\/|\\/)
  })

  it('treats a pack that is already ready as ready without a timer or a request', async () => {
    const first = await boot()
    await first.backup.start()
    first.sched.fire()
    await reachReady(first.backup)
    await worlds.pop()?.shutdown()
    server.requests.length = 0
    const second = await boot()
    await second.backup.start()
    expect(second.backup.status().state).toBe('ready')
    expect(second.sched.pending()).toHaveLength(0)
    expect(server.requests).toHaveLength(0)
  })

  it.each([
    ['policy', (): void => void (env.policyBlocked = true)],
    ['cloud-only', (): void => void (env.cloudOnly = true)],
    ['egress', (): void => void (env.egressBlocked = true)]
  ] as const)('sends no request while %s forbids it, and resumes once it clears', async (reason, block) => {
    block()
    const { backup, sched } = await boot()
    await backup.start()
    expect(backup.status().state).toBe('blocked-by-policy')
    expect(sched.pending()).toHaveLength(0)
    expect(audited('speech.backup.blocked')).toEqual([{ reason }])
    backup.refresh()
    expect(server.requests).toHaveLength(0)
    env.policyBlocked = false
    env.cloudOnly = false
    env.egressBlocked = false
    backup.refresh()
    expect(sched.pending().map((timer) => timer.ms)).toEqual([5_000])
    sched.fire()
    await reachReady(backup)
  })

  it('refuses at admission when the service egress check denies the host, and sends nothing', async () => {
    env.serviceEgressBlocked = true
    const { backup, sched } = await boot()
    await backup.start()
    sched.fire()
    await waitFor(() => backup.status().state === 'blocked-by-policy', 'the egress block')
    expect(server.requests).toHaveLength(0)
    expect(audited('speech.backup.blocked')).toEqual([{ reason: 'egress' }])
  })

  it('does not admit during a meeting and keeps waiting until capture ends', async () => {
    env.capture = true
    const { backup, sched } = await boot()
    await backup.start()
    sched.fire()
    await waitFor(() => sched.pending().length === 1, 'the capture recheck')
    expect(backup.status().state).toBe('waiting')
    expect(sched.pending()[0].ms).toBe(15_000)
    expect(server.requests).toHaveLength(0)
    env.capture = false
    sched.fire()
    await reachReady(backup)
  })

  it('pauses a transfer for a meeting and resumes with Range from the partial after it ends', async () => {
    env.stallAfterBytes = 20_000
    const { backup, sched, service } = await boot()
    await backup.start()
    sched.fire()
    await waitFor(() => backup.status().state === 'downloading' && backup.status().bytesDone >= 20_000, 'a partial')
    env.capture = true
    env.captureId = 'capture-1'
    service.captureActivityChanged(true)
    await waitFor(() => backup.status().state === 'waiting' && sched.pending().length === 1, 'the pause')
    // A restart is never unexplained: the pause is audited with its cause and the bytes already on disk.
    expect(audited('speech.backup.interrupted')).toEqual([
      { componentId: component.id, cause: 'capture-active', bytesDone: expect.any(Number) }
    ])
    env.capture = false
    env.captureId = 'capture-2'
    service.captureActivityChanged(false)
    sched.fire()
    await reachReady(backup)
    const resumed = aRequests().at(-1)
    expect(rangeStart(resumed?.range ?? null)).toBeGreaterThan(0)
    expect(rangeStart(resumed?.range ?? null)).toBeLessThanOrEqual(20_000)
    expect(resumed?.ifRange).toBe('"fake-pack-v1"')
  })

  it('keeps its transfer when the user changes the selected engine mid-download', async () => {
    env.stallAfterBytes = 20_000
    const { backup, sched, service } = await boot()
    await backup.start()
    sched.fire()
    await waitFor(() => backup.status().state === 'downloading' && backup.status().bytesDone >= 20_000, 'a partial')
    service.selectionChanged()
    expect(backup.status().state).toBe('downloading')
  })

  it('resumes with Range after a quit mid-download, in a new service and orchestrator on the same files', async () => {
    env.stallAfterBytes = 20_000
    const first = await boot()
    await first.backup.start()
    first.sched.fire()
    await waitFor(() => first.backup.status().bytesDone >= 20_000, 'a partial')
    await worlds.pop()?.shutdown()
    const saved = await readState()
    expect(saved.resumeScope).toBe('scope-1')

    clock.t += 5 * MIN
    const second = await boot()
    await second.backup.start()
    expect((await readState()).resumeScope).toBe('scope-1')
    expect(second.sched.pending().map((timer) => timer.ms)).toEqual([MIN])
    second.sched.fire()
    await reachReady(second.backup)
    expect(rangeStart(aRequests().at(-1)?.range ?? null)).toBeGreaterThan(0)
    expect(audited('speech.backup.started').at(-1)?.resumedBytes).toBeGreaterThan(0)
  })

  it('never activates a pack that fails its checksum twice, waits at least 4 hours, then recovers on a good server', async () => {
    server.flipByte(10, 2, `${PIN}/a.bin`)
    const { backup, sched, saved } = await boot()
    await backup.start()
    sched.fire()
    await waitFor(() => backup.status().state === 'retrying', 'the tamper retry')
    expect(audited('speech.backup.failed')).toEqual([
      { componentId: component.id, kind: 'tamper', attempt: 1, cause: 'downloaded file does not match its pin' }
    ])
    expect((await resolveSpeechPack(packsRoot(), component)).status).not.toBe('ready')
    expect(existsSync(join(packsRoot(), component.id, 'active.json'))).toBe(false)
    expect(selfTest).not.toHaveBeenCalled()
    expect(sched.pending()[0].ms).toBeGreaterThanOrEqual(4 * HOUR)
    expect(backup.status().nextAttemptAt).toBe(clock.t + sched.pending()[0].ms)
    sched.fire()
    await reachReady(backup)
    await saved()
    expect(await readState()).toMatchObject({ attempts: 0, consecutiveTamper: 0, lastErrorKind: null })
  })

  it('reports failed with a 12 hour cadence after three consecutive tampers', async () => {
    server.flipByte(10, 6, `${PIN}/a.bin`)
    const { backup, sched } = await boot()
    await backup.start()
    for (let round = 0; round < 3; round += 1) {
      sched.fire()
      await waitFor(() => audited('speech.backup.failed').length === round + 1, `failure ${round + 1}`)
      await waitFor(() => sched.pending().length === 1, 'the next timer')
    }
    expect(backup.status().state).toBe('failed')
    expect(sched.pending()[0].ms).toBe(12 * HOUR)
    expect(selfTest).not.toHaveBeenCalled()
  })

  it('persists the 1, 5 and 15 minute schedule for server errors and keeps it across a restart', async () => {
    server.status(503, undefined, 6)
    const first = await boot()
    await first.backup.start()
    const waits: number[] = []
    for (let round = 0; round < 3; round += 1) {
      first.sched.fire()
      await waitFor(() => audited('speech.backup.failed').length === round + 1, `failure ${round + 1}`)
      await waitFor(() => first.sched.pending().length === 1, 'the next timer')
      waits.push(first.sched.pending()[0].ms)
    }
    expect(waits).toEqual([MIN, 5 * MIN, 15 * MIN])
    expect(audited('speech.backup.failed').map((detail) => detail.cause)).toEqual(['http 503', 'http 503', 'http 503'])
    expect(first.backup.status()).toMatchObject({ state: 'retrying', nextAttemptAt: clock.t + 15 * MIN })
    await first.saved()
    expect(await readState()).toMatchObject({ attempts: 3, nextAttemptAt: clock.t + 15 * MIN })
    await worlds.pop()?.shutdown()

    clock.t += 10 * MIN
    const second = await boot()
    await second.backup.start()
    expect(second.sched.pending().map((timer) => timer.ms)).toEqual([5 * MIN])
    second.sched.fire()
    await reachReady(second.backup)
  })

  it('reports retrying with the next attempt time when the network is unreachable', async () => {
    server.refuseConnections(true)
    const { backup, sched } = await boot()
    await backup.start()
    sched.fire()
    await waitFor(() => backup.status().state === 'retrying', 'the offline retry')
    expect(backup.status().nextAttemptAt).toBe(clock.t + MIN)
    expect(audited('speech.backup.failed')[0]).toMatchObject({ kind: 'offline', attempt: 1 })
    expect(String(audited('speech.backup.failed')[0].cause)).toMatch(/^network /)
    server.refuseConnections(false)
    await waitFor(() => sched.pending().length === 1, 'the retry timer')
    sched.fire()
    await reachReady(backup)
  })

  it('needs space without touching the network, rechecks hourly and resumes when space appears', async () => {
    env.free = 100
    const { backup, sched } = await boot()
    await backup.start()
    sched.fire()
    await waitFor(() => backup.status().state === 'needs-space', 'needs-space')
    expect(backup.status().freeBytes).toBe(100)
    expect(backup.status().requiredBytes).toBeGreaterThan(componentBytes(component))
    expect(server.requests).toHaveLength(0)
    await waitFor(() => sched.pending().length === 1, 'the hourly recheck')
    expect(sched.pending()[0].ms).toBe(HOUR)

    sched.fire()
    await waitFor(() => sched.pending().length === 1, 'the next recheck')
    expect(backup.status().state).toBe('needs-space')
    expect(server.requests).toHaveLength(0)

    env.free = Number.MAX_SAFE_INTEGER
    sched.fire()
    await reachReady(backup)
  })

  it('resets the schedule and the resume scope when the persisted state belongs to another manifest', async () => {
    const stale: SpeechBackupState = {
      schema: 1,
      manifestIdentity: 'sha256:an-older-manifest',
      resumeScope: 'old-scope',
      attempts: 4,
      nextAttemptAt: clock.t + 10 * HOUR,
      lastErrorKind: 'offline',
      consecutiveTamper: 2,
      userDisabled: false
    }
    await writeFile(statePath(), JSON.stringify(stale))
    const { backup, sched } = await boot()
    await backup.start()
    expect(await readState()).toEqual({
      schema: 1,
      manifestIdentity: IDENTITY,
      resumeScope: 'scope-1',
      attempts: 0,
      nextAttemptAt: null,
      lastErrorKind: null,
      consecutiveTamper: 0,
      userDisabled: false
    })
    expect(sched.pending().map((timer) => timer.ms)).toEqual([MIN])
    sched.fire()
    await reachReady(backup)
  })

  it('leaves a corrupted state file untouched and does not arm or download (audit2 A2)', async () => {
    await writeFile(statePath(), '{ definitely not json')
    const { backup, sched } = await boot()
    await backup.start()
    expect(await readFile(statePath(), 'utf8')).toBe('{ definitely not json')
    expect(sched.pending()).toHaveLength(0)
    expect(server.requests).toHaveLength(0)
  })

  it('honours a persisted next attempt time but never earlier than 60 s after launch', async () => {
    const saved: SpeechBackupState = {
      schema: 1,
      manifestIdentity: IDENTITY,
      resumeScope: 'kept',
      attempts: 2,
      nextAttemptAt: clock.t + 30 * MIN,
      lastErrorKind: 'offline',
      consecutiveTamper: 0,
      userDisabled: false
    }
    await writeFile(statePath(), JSON.stringify(saved))
    const { backup, sched } = await boot()
    await backup.start()
    expect(sched.pending().map((timer) => timer.ms)).toEqual([30 * MIN])
    expect(backup.status().state).toBe('retrying')
    expect((await readState()).resumeScope).toBe('kept')
    await worlds.pop()?.shutdown()
    await writeFile(statePath(), JSON.stringify({ ...saved, nextAttemptAt: clock.t - HOUR }))
    const again = await boot()
    await again.backup.start()
    expect(again.sched.pending().map((timer) => timer.ms)).toEqual([MIN])
  })

  describe('user control', () => {
    it('disable discards the partial and persists, and enable starts the download again from zero', async () => {
      env.stallAfterBytes = 20_000
      const { backup, sched } = await boot()
      await backup.start()
      sched.fire()
      await waitFor(() => backup.status().bytesDone >= 20_000, 'a partial')
      expect(await backup.action('backup-disable')).toEqual({ ok: true })
      expect(backup.status().state).toBe('off')
      expect(sched.pending()).toHaveLength(0)
      expect((await readState()).userDisabled).toBe(true)
      expect(audited('speech.backup.disabled_by_user')).toEqual([{}])
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(backup.status().state).toBe('off')
      expect(sched.pending()).toHaveLength(0)
      expect(existsSync(stagingDir())).toBe(false)
      expect((await readState()).resumeScope).not.toBe('scope-1')

      expect(await backup.action('backup-enable')).toEqual({ ok: true })
      expect((await readState()).userDisabled).toBe(false)
      expect(sched.pending().map((timer) => timer.ms)).toEqual([5_000])
      sched.fire()
      await reachReady(backup)
      expect(aRequests().at(-1)?.range).toBeNull()
    })

    it('disable while ready turns the backup off, keeps the verified pack, and enable returns to ready with no download', async () => {
      const { backup, sched } = await boot()
      await backup.start()
      sched.fire()
      await reachReady(backup)
      expect(backupUsable(backup.status())).toBe(true)
      server.requests.length = 0
      expect(await backup.action('backup-disable')).toEqual({ ok: true })
      expect(backup.status().state).toBe('off')
      expect(backupUsable(backup.status())).toBe(false)
      expect((await resolveSpeechPack(packsRoot(), component)).status).toBe('ready')
      expect(await backup.action('backup-enable')).toEqual({ ok: true })
      expect(backup.status().state).toBe('ready')
      expect(backupUsable(backup.status())).toBe(true)
      expect(sched.pending()).toHaveLength(0)
      expect(server.requests).toHaveLength(0)
    })

    it('stays off after a restart even though the pack is ready, and is not usable', async () => {
      const first = await boot()
      await first.backup.start()
      first.sched.fire()
      await reachReady(first.backup)
      await first.backup.action('backup-disable')
      await worlds.pop()?.shutdown()
      const second = await boot()
      await second.backup.start()
      expect(second.backup.status().state).toBe('off')
      expect(backupUsable(second.backup.status())).toBe(false)
      expect(server.requests.length).toBeGreaterThan(0)
      const before = server.requests.length
      expect(second.sched.pending()).toHaveLength(0)
      expect(server.requests).toHaveLength(before)
    })

    it('stays off across a restart: no timer and no request', async () => {
      const first = await boot()
      await first.backup.start()
      await first.backup.action('backup-disable')
      await worlds.pop()?.shutdown()
      const second = await boot()
      await second.backup.start()
      expect(second.backup.status().state).toBe('off')
      expect(second.sched.pending()).toHaveLength(0)
      expect(server.requests).toHaveLength(0)
    })

    it('retry resets the backoff and arms an attempt in 5 s', async () => {
      server.refuseConnections(true)
      const { backup, sched, saved } = await boot()
      await backup.start()
      sched.fire()
      await waitFor(() => backup.status().state === 'retrying', 'a failure')
      await saved()
      expect(await readState()).toMatchObject({ attempts: 1 })
      expect(await backup.action('backup-retry')).toEqual({ ok: true })
      expect(sched.pending().map((timer) => timer.ms)).toEqual([5_000])
      expect(await readState()).toMatchObject({ attempts: 0, nextAttemptAt: null })
      server.refuseConnections(false)
      sched.fire()
      await reachReady(backup)
    })

    it('refuses every control while policy blocks', async () => {
      const { backup } = await boot()
      await backup.start()
      env.policyBlocked = true
      for (const action of ['backup-disable', 'backup-enable', 'backup-retry'] as const) {
        expect(await backup.action(action)).toEqual({ ok: false, reason: 'policy-blocked' })
      }
      expect((await readState()).userDisabled).toBe(false)
    })

    it('discards the partial when policy turns blocked, and downloads afresh after it clears', async () => {
      env.stallAfterBytes = 20_000
      const { backup, sched, service } = await boot()
      await backup.start()
      sched.fire()
      await waitFor(() => backup.status().bytesDone >= 20_000, 'a partial')
      env.policyBlocked = true
      service.policyChanged()
      backup.refresh()
      await waitFor(() => backup.status().state === 'blocked-by-policy', 'the policy block')
      // The removal is file work with no fixed duration; a 50 ms sleep does not bound it.
      await waitFor(() => !existsSync(stagingDir()), 'the partial to be removed')
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(backup.status().state).toBe('blocked-by-policy')
      expect(sched.pending()).toHaveLength(0)
      expect(existsSync(stagingDir())).toBe(false)
      env.policyBlocked = false
      service.policyChanged()
      backup.refresh()
      expect(sched.pending().map((timer) => timer.ms)).toEqual([5_000])
      sched.fire()
      await reachReady(backup)
      expect(aRequests().at(-1)?.range).toBeNull()
    })

    it.each([
      ['cloud-only'],
      ['egress']
    ] as const)('discards the partial when %s turns blocked mid-download', async (kind) => {
      env.stallAfterBytes = 20_000
      const { backup, sched } = await boot()
      await backup.start()
      sched.fire()
      await waitFor(() => backup.status().bytesDone >= 20_000, 'a partial')
      expect(existsSync(stagingDir())).toBe(true)
      if (kind === 'cloud-only') env.cloudOnly = true
      else env.egressBlocked = true
      backup.refresh()
      await waitFor(() => !existsSync(stagingDir()), 'the partial to be removed')
      expect(backup.status().state).toBe('blocked-by-policy')
    })

    it('a block on a ready backup shows blocked and makes it unusable, keeping the pack', async () => {
      const { backup, sched } = await boot()
      await backup.start()
      sched.fire()
      await reachReady(backup)
      env.policyBlocked = true
      backup.refresh()
      expect(backup.status().state).toBe('blocked-by-policy')
      expect(backupUsable(backup.status())).toBe(false)
      expect((await resolveSpeechPack(packsRoot(), component)).status).toBe('ready')
      env.policyBlocked = false
      backup.refresh()
      expect(backup.status().state).toBe('ready')
    })
  })

  it('backupUsable is true only for the ready state', () => {
    for (const state of [
      'waiting',
      'downloading',
      'verifying',
      'retrying',
      'failed',
      'needs-space',
      'blocked-by-policy',
      'off',
      'not-applicable'
    ] as const)
      expect(backupUsable({ state })).toBe(false)
    expect(backupUsable({ state: 'ready' })).toBe(true)
  })

  it('stop resolves even when the state write rejects', async () => {
    const sched = fakeScheduler()
    const backup = createAutoBackup({
      componentId: component.id,
      manifestIdentity: IDENTITY,
      bytesTotal: 1,
      store: {
        load: async () => ({ ...(await createSpeechBackupStateStore(statePath()).load()), manifestIdentity: IDENTITY }),
        save: async () => {
          throw new Error('disk full')
        }
      },
      arm: sched.arm,
      now: () => clock.t,
      random: () => 0.5,
      blockReason: () => null,
      captureActive: () => false,
      admit: async () => ({ ok: false, reason: 'closing' }),
      engineState: () => ({ status: 'not-installed' }),
      isReady: async () => false,
      freeBytes: async () => 0,
      discardPartial: async () => undefined,
      subscribe: () => () => undefined,
      audit: () => undefined
    })
    await backup.start()
    await expect(backup.stop()).resolves.toBeUndefined()
  })

  it('writes its state and cancels its timer on stop, before the service shuts down', async () => {
    const { backup, sched } = await boot()
    await backup.start()
    await backup.stop()
    expect(sched.pending()).toHaveLength(0)
    expect((await readState()).manifestIdentity).toBe(IDENTITY)
    sched.timers[0].fn()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(server.requests).toHaveLength(0)
  })
})

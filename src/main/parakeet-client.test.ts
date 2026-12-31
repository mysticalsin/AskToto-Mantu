import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PackageRuntimeContract } from './features/components/speech-pack/package-contract'

class FakeChild extends EventEmitter {
  readonly postMessage = vi.fn()
  readonly kill = vi.fn(() => true)
  readonly stderr = new EventEmitter()
  readonly stdout = new EventEmitter()
}

// These utility-host tests exercise the unconfigured development runtime boundary.
const electron = vi.hoisted(() => ({
  app: { isPackaged: false, getLocale: vi.fn(() => 'en-US') },
  utilityProcess: { fork: vi.fn() }
}))
const paths = vi.hoisted(() => ({ model: '' }))

vi.mock('electron', () => electron)
vi.mock('./logger', () => ({ mainLog: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))
const onDevice = vi.hoisted(() => ({
  requireAuth: vi.fn(() => false),
  getSettings: vi.fn((): { asrEntityBias: boolean; asrCorrections: { to?: string }[]; asrLanguage?: string } => ({
    asrEntityBias: false,
    asrCorrections: []
  })),
  loadEntityDisplayNames: vi.fn(async () => ({ names: [] as string[] }))
}))

vi.mock('./auth', () => ({ requireAuth: () => onDevice.requireAuth() }))
vi.mock('./store', () => ({ getSettings: () => onDevice.getSettings() }))
vi.mock('./brain/store', () => ({
  loadEntityDisplayNames: () => onDevice.loadEntityDisplayNames(),
  brainWriteGeneration: () => 0
}))
vi.mock('./asr-bundled-ensure', () => ({
  ASR_ASSETS_MISSING: 'assets missing',
  PARAKEET_MODEL_NAME: 'parakeet-test',
  ensureParakeetAssets: vi.fn(async () => undefined),
  parakeetFilesReady: vi.fn(() => true),
  resolveParakeetDir: () => paths.model
}))

type Api = typeof import('./parakeet')
type ResizableArrayBuffer = ArrayBuffer & { resize(byteLength: number): void }
const ResizableBuffer = ArrayBuffer as unknown as {
  new (byteLength: number, options: { maxByteLength: number }): ResizableArrayBuffer
  prototype: ResizableArrayBuffer
}
let api: Api
let child: FakeChild

const fullRuntime: PackageRuntimeContract = { status: 'legacy-full', profile: 'full', inventory: null }
const invalidRuntime: PackageRuntimeContract = {
  status: 'invalid',
  reason: 'inventory-invalid',
  profile: null,
  inventory: null
}

/** A chunk with speech-level energy: an all-zero one is skipped before it reaches the host. */
function speechChunk(length: number): Float32Array<ArrayBuffer> {
  return new Float32Array(length).fill(0.1)
}

function speechView(buffer: ArrayBuffer): Float32Array {
  return new Float32Array(buffer).fill(0.1)
}

async function heldRuntimeAuthority() {
  const { configurePackageRuntimeContractProvider } = await import(
    './features/components/speech-pack/package-runtime-state'
  )
  let resolve!: (contract: PackageRuntimeContract) => void
  let next = new Promise<PackageRuntimeContract>((done) => {
    resolve = done
  })
  const provider = vi.fn(() => next)
  configurePackageRuntimeContractProvider(provider)
  electron.app.isPackaged = true
  return {
    provider,
    settle(contract: PackageRuntimeContract) {
      next = Promise.resolve(contract)
      resolve(contract)
    }
  }
}

async function settleHeldWork(authority: Awaited<ReturnType<typeof heldRuntimeAuthority>>, work: Promise<unknown>[]) {
  authority.settle(invalidRuntime)
  const stopping = api.parakeetRelease()
  const settled = Promise.allSettled([...work, stopping])
  child.emit('exit', 0)
  await settled
}

async function waitForRequest(target: FakeChild, type: string, occurrence = 1): Promise<Record<string, unknown>> {
  return vi.waitFor(() => {
    const found = target.postMessage.mock.calls
      .map(([m]) => m as Record<string, unknown>)
      .filter((m) => m.type === type)[occurrence - 1]
    expect(found, `fake Parakeet child must receive ${type} #${occurrence}`).toBeDefined()
    return found!
  })
}

beforeEach(async () => {
  onDevice.requireAuth.mockReset().mockReturnValue(false)
  onDevice.getSettings.mockReset().mockReturnValue({ asrEntityBias: false, asrCorrections: [] })
  onDevice.loadEntityDisplayNames.mockReset().mockResolvedValue({ names: [] })
  electron.app.isPackaged = false
  electron.app.getLocale.mockReset().mockReturnValue('en-US')
  paths.model = mkdtempSync(join(tmpdir(), 'metis-parakeet-client-'))
  mkdirSync(paths.model, { recursive: true })
  for (const name of ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt']) {
    writeFileSync(join(paths.model, name), Buffer.alloc(2_048, 1))
  }
  child = new FakeChild()
  electron.utilityProcess.fork.mockReset().mockReturnValue(child)
  vi.resetModules()
  api = await import('./parakeet')
})

afterEach(() => {
  vi.useRealTimers()
  rmSync(paths.model, { recursive: true, force: true })
})

describe('Parakeet utilityProcess client', () => {
  it('an idle host-fault peek does not fork the sherpa helper', () => {
    const peek = (api as { peekParakeetHostFault?: () => string | null }).peekParakeetHostFault
    expect(typeof peek).toBe('function')
    expect(peek!()).toBeNull()
    expect(electron.utilityProcess.fork).not.toHaveBeenCalled()
  })

  it.each([
    'mutate',
    'detach',
    'resize'
  ] as const)('snapshots PCM before held runtime authority when the caller immediately %ss its buffer', async (change) => {
    const authority = await heldRuntimeAuthority()
    const buffer = new ResizableBuffer(8, { maxByteLength: 8 })
    const samples = new Float32Array(buffer)
    samples.set([0.25, -0.5])
    const pending = api.parakeetTranscribe(samples)
    if (change === 'mutate') samples.fill(1)
    else if (change === 'detach') structuredClone(buffer, { transfer: [buffer] })
    else buffer.resize(0)
    try {
      expect(authority.provider).toHaveBeenCalledTimes(1)
      expect(electron.utilityProcess.fork).not.toHaveBeenCalled()
      authority.settle(fullRuntime)
      const sent = await waitForRequest(child, 'transcribe')
      child.emit('message', { type: 'result', id: sent.id, text: 'snapshot' })
      await expect(pending).resolves.toBe('snapshot')
      expect([...new Float32Array(sent.pcm as ArrayBuffer)]).toEqual([0.25, -0.5])
    } finally {
      await settleHeldWork(authority, [pending])
    }
  })

  it.each([
    'transcribe',
    'warmup',
    'probe'
  ] as const)('does not admit %s when release immediately wins over held runtime authority', async (kind) => {
    const authority = await heldRuntimeAuthority()
    const pending =
      kind === 'transcribe'
        ? api.parakeetTranscribe(speechChunk(1))
        : kind === 'warmup'
          ? api.ensureParakeetModel()
          : api.parakeetAddonError()
    const stopping = api.parakeetRelease()
    try {
      await stopping
      expect(authority.provider).toHaveBeenCalledTimes(1)
      expect(electron.utilityProcess.fork).not.toHaveBeenCalled()
      const refused =
        kind === 'probe'
          ? expect(pending).resolves.toMatch(/cancelled/i)
          : expect(pending).rejects.toThrow(/cancelled/i)
      authority.settle(fullRuntime)
      await refused
      expect(child.postMessage).not.toHaveBeenCalled()
      expect(child.kill).not.toHaveBeenCalled()
      expect(electron.utilityProcess.fork).not.toHaveBeenCalled()
    } finally {
      await settleHeldWork(authority, [pending, stopping])
    }
  })

  it('reserves all sixteen request slots, including zero-byte work, before authority resolves', async () => {
    const authority = await heldRuntimeAuthority()
    const pending = Array.from({ length: 16 }, (_, index) =>
      index % 2 ? api.ensureParakeetModel() : api.parakeetTranscribe(new Float32Array(0))
    )
    try {
      await expect(api.parakeetTranscribe(new Float32Array(0))).rejects.toMatchObject({ code: 'PARAKEET_BUSY' })
      await expect(api.ensureParakeetModel()).rejects.toMatchObject({ code: 'PARAKEET_BUSY' })
      await expect(api.parakeetAddonError()).resolves.toMatch(/busy/i)
      expect(authority.provider).toHaveBeenCalledTimes(16)
      expect(electron.utilityProcess.fork).not.toHaveBeenCalled()
      const refused = Promise.allSettled(pending)
      authority.settle(invalidRuntime)
      expect((await refused).every((result) => result.status === 'rejected')).toBe(true)
      authority.settle(fullRuntime)
      const later = api.ensureParakeetModel()
      pending.push(later)
      const sent = await waitForRequest(child, 'warmup')
      child.emit('message', { type: 'result', id: sent.id })
      await expect(later).resolves.toBeUndefined()
    } finally {
      await settleHeldWork(authority, pending)
    }
  })

  it('holds immutable byte reservations through authority denial and restores them exactly once', async () => {
    const authority = await heldRuntimeAuthority()
    const windows = [speechChunk(16_000 * 30), speechChunk(16_000 * 30)]
    const pending = windows.map((samples) => api.parakeetTranscribe(samples))
    for (const samples of windows) structuredClone(samples.buffer, { transfer: [samples.buffer] })
    try {
      await expect(api.parakeetTranscribe(speechChunk(1))).rejects.toMatchObject({ code: 'PARAKEET_BUSY' })
      expect(authority.provider).toHaveBeenCalledTimes(2)
      expect(electron.utilityProcess.fork).not.toHaveBeenCalled()
      const refused = Promise.allSettled(pending)
      authority.settle(invalidRuntime)
      expect((await refused).every((result) => result.status === 'rejected')).toBe(true)
      authority.settle(fullRuntime)
      pending.push(api.parakeetTranscribe(speechChunk(16_000 * 30)))
      pending.push(api.parakeetTranscribe(speechChunk(16_000 * 30)))
      await expect(api.parakeetTranscribe(speechChunk(1))).rejects.toMatchObject({ code: 'PARAKEET_BUSY' })
      await waitForRequest(child, 'transcribe', 2)
      for (const [sent] of child.postMessage.mock.calls) {
        child.emit('message', { type: 'result', id: sent.id, text: 'capacity restored' })
      }
      await expect(Promise.all(pending.slice(2))).resolves.toEqual(['capacity restored', 'capacity restored'])
    } finally {
      await settleHeldWork(authority, pending)
    }
  })

  it('validates malformed PCM before authority but preserves valid-input runtime refusal', async () => {
    const authority = await heldRuntimeAuthority()
    await expect(api.parakeetTranscribe(Float32Array.from([NaN]))).rejects.toThrow(/finite/i)
    await expect(api.parakeetTranscribe(new Float32Array(16_000 * 30 + 1))).rejects.toThrow(/large/i)
    expect(authority.provider).not.toHaveBeenCalled()
    const pending = api.parakeetTranscribe(speechChunk(1))
    try {
      const refused = expect(pending).rejects.toThrow(/optional asr runtime is not configured/i)
      authority.settle(invalidRuntime)
      await refused
      expect(child.postMessage).not.toHaveBeenCalled()
      expect(electron.utilityProcess.fork).not.toHaveBeenCalled()
    } finally {
      await settleHeldWork(authority, [pending])
    }
  })

  it('refuses an unconfigured packaged runtime before posting work or forking a child', async () => {
    electron.app.isPackaged = true

    await expect(api.parakeetAddonError()).resolves.toMatch(/optional asr runtime is not configured/i)
    await expect(api.ensureParakeetModel()).rejects.toThrow(/optional asr runtime is not configured/i)
    await expect(api.parakeetTranscribe(speechChunk(16))).rejects.toThrow(/optional asr runtime is not configured/i)

    expect(child.postMessage).not.toHaveBeenCalled()
    expect(child.kill).not.toHaveBeenCalled()
    expect(electron.utilityProcess.fork).not.toHaveBeenCalled()
  })

  it('probes native availability in one child without constructing weights in the parent', async () => {
    const status = api.parakeetAddonError()
    const request = await waitForRequest(child, 'probe')

    expect(electron.utilityProcess.fork).toHaveBeenCalledTimes(1)
    expect(electron.utilityProcess.fork.mock.calls[0][0]).toMatch(/parakeet-asr-host\.js$/)
    child.emit('message', { type: 'result', id: request.id })

    await expect(status).resolves.toBeNull()
  })

  it('shares one generation across concurrent startup and preserves caller samples', async () => {
    const samples = Float32Array.from([0.25, -0.5, 0.75])
    const original = [...samples]
    const first = api.parakeetTranscribe(samples)
    const second = api.parakeetTranscribe(Float32Array.from([0.1]))
    const firstRequest = await waitForRequest(child, 'transcribe')
    await waitForRequest(child, 'transcribe', 2)
    const requests = child.postMessage.mock.calls
      .map(([m]) => m as { type: string; id: string; pcm: ArrayBuffer })
      .filter((m) => m.type === 'transcribe')

    expect(electron.utilityProcess.fork).toHaveBeenCalledTimes(1)
    expect(requests).toHaveLength(2)
    expect(requests[0].id).not.toBe(requests[1].id)
    expect([...samples]).toEqual(original)
    expect(samples.byteLength).toBe(12)

    child.emit('message', { type: 'result', id: firstRequest.id, text: '  first  ' })
    child.emit('message', { type: 'result', id: requests[1].id, text: '' })
    await expect(first).resolves.toBe('first')
    await expect(second).resolves.toBe('')
  })

  it('rejects non-finite and oversized PCM before forking a child', async () => {
    await expect(api.parakeetTranscribe(Float32Array.from([Number.NaN]))).rejects.toThrow(/finite/i)
    await expect(api.parakeetTranscribe(new Float32Array(16_000 * 30 + 1))).rejects.toThrow(/too large/i)
    expect(electron.utilityProcess.fork).not.toHaveBeenCalled()
  })

  it('bounds aggregate queued PCM and restores admission when one decode finishes', async () => {
    const maxWindow = speechChunk(16_000 * 30)
    const first = api.parakeetTranscribe(maxWindow)
    const second = api.parakeetTranscribe(maxWindow)
    await waitForRequest(child, 'transcribe', 2)

    await expect(api.parakeetTranscribe(speechChunk(1))).rejects.toMatchObject({
      name: 'ParakeetBusyError',
      code: 'PARAKEET_BUSY',
      message: expect.stringMatching(/busy.*retry/i)
    })
    const requests = child.postMessage.mock.calls
      .map(([message]) => message as { type: string; id: string })
      .filter((message) => message.type === 'transcribe')
    expect(requests).toHaveLength(2)

    child.emit('message', { type: 'result', id: requests[0].id, text: 'first' })
    await expect(first).resolves.toBe('first')
    const third = api.parakeetTranscribe(speechChunk(1))
    await waitForRequest(child, 'transcribe', 3)
    const allRequests = child.postMessage.mock.calls
      .map(([message]) => message as { type: string; id: string })
      .filter((message) => message.type === 'transcribe')
    expect(allRequests).toHaveLength(3)
    const newest = allRequests[2]
    child.emit('message', { type: 'result', id: requests[1].id, text: 'second' })
    child.emit('message', { type: 'result', id: newest!.id, text: 'third' })
    await expect(second).resolves.toBe('second')
    await expect(third).resolves.toBe('third')
  })

  it('releases the immutable admission amount after callers detach their original buffers', async () => {
    const windows = [speechChunk(16_000 * 30), speechChunk(16_000 * 30)]
    const pending = windows.map((window) => api.parakeetTranscribe(window))
    for (const window of windows) structuredClone(window.buffer, { transfer: [window.buffer] })
    expect(windows.map((window) => window.byteLength)).toEqual([0, 0])

    await waitForRequest(child, 'transcribe', 2)
    const requests = child.postMessage.mock.calls.map(([message]) => message as { id: string })
    child.emit('message', { type: 'result', id: requests[0].id, text: 'first' })
    child.emit('message', { type: 'result', id: requests[1].id, text: 'second' })
    await Promise.all(pending)

    const later = api.parakeetTranscribe(speechChunk(1))
    await waitForRequest(child, 'transcribe', 3)
    const laterRequest = child.postMessage.mock.calls[2][0] as { id: string }
    child.emit('message', { type: 'result', id: laterRequest.id, text: 'capacity restored' })
    await expect(later).resolves.toBe('capacity restored')
  })

  it.runIf(typeof ResizableBuffer.prototype.resize === 'function')(
    'releases the immutable admission amount after callers resize their original buffers',
    async () => {
      const byteLength = 16_000 * 30 * Float32Array.BYTES_PER_ELEMENT
      const buffers = [
        new ResizableBuffer(byteLength, { maxByteLength: byteLength }),
        new ResizableBuffer(byteLength, { maxByteLength: byteLength })
      ]
      const pending = buffers.map((buffer) => api.parakeetTranscribe(speechView(buffer)))
      for (const buffer of buffers) buffer.resize(0)

      await waitForRequest(child, 'transcribe', 2)
      const requests = child.postMessage.mock.calls.map(([message]) => message as { id: string })
      child.emit('message', { type: 'result', id: requests[0].id, text: 'first' })
      child.emit('message', { type: 'result', id: requests[1].id, text: 'second' })
      await Promise.all(pending)

      const later = api.parakeetTranscribe(speechChunk(1))
      await waitForRequest(child, 'transcribe', 3)
      const laterRequest = child.postMessage.mock.calls[2][0] as { id: string }
      child.emit('message', { type: 'result', id: laterRequest.id, text: 'capacity restored' })
      await expect(later).resolves.toBe('capacity restored')
    }
  )

  it('bounds non-audio requests in the generation pending map', async () => {
    const warming = Array.from({ length: 16 }, () => api.ensureParakeetModel())
    await waitForRequest(child, 'warmup', 16)
    expect(child.postMessage).toHaveBeenCalledTimes(16)
    await expect(api.ensureParakeetModel()).rejects.toMatchObject({
      name: 'ParakeetBusyError',
      code: 'PARAKEET_BUSY'
    })

    for (const [request] of child.postMessage.mock.calls) {
      child.emit('message', { type: 'result', id: request.id })
    }
    await expect(Promise.all(warming)).resolves.toHaveLength(16)
  })

  it('surfaces a native request failure and ignores a late duplicate result', async () => {
    const pending = api.parakeetTranscribe(speechChunk(16))
    const request = await waitForRequest(child, 'transcribe')
    child.emit('message', { type: 'error', id: request.id, message: 'native decode failed' })
    await expect(pending).rejects.toThrow('native decode failed')

    child.emit('message', { type: 'result', id: request.id, text: 'late success' })
    expect(child.kill).not.toHaveBeenCalled()
  })

  it('does not hide a real native warmup failure', async () => {
    const warming = api.ensureParakeetModel()
    const request = await waitForRequest(child, 'warmup')
    child.emit('message', { type: 'error', id: request.id, message: 'model construction failed' })

    await expect(warming).rejects.toThrow('model construction failed')
  })

  it('rejects all generation work on crash and old-child events cannot poison the restarted generation', async () => {
    const first = api.parakeetTranscribe(speechChunk(16))
    await waitForRequest(child, 'transcribe')
    child.emit('exit', 137)
    await expect(first).rejects.toThrow(/exited unexpectedly.*137/i)

    const secondChild = new FakeChild()
    electron.utilityProcess.fork.mockReturnValue(secondChild)
    const second = api.parakeetTranscribe(speechChunk(16))
    const secondRequest = await waitForRequest(secondChild, 'transcribe')
    child.emit('exit', 0)
    child.emit('message', { type: 'result', id: secondRequest.id, text: 'stale' })
    secondChild.emit('message', { type: 'result', id: secondRequest.id, text: 'fresh' })

    await expect(second).resolves.toBe('fresh')
    expect(electron.utilityProcess.fork).toHaveBeenCalledTimes(2)
  })

  it('postMessage failure kills that generation and a request during release waits for its exit', async () => {
    child.postMessage.mockImplementationOnce(() => {
      throw new Error('channel closed')
    })
    const failed = api.parakeetTranscribe(speechChunk(16))
    await expect(failed).rejects.toThrow('channel closed')
    expect(child.kill).toHaveBeenCalledTimes(1)

    const secondChild = new FakeChild()
    electron.utilityProcess.fork.mockReturnValue(secondChild)
    const waiting = api.parakeetTranscribe(speechChunk(16))
    await Promise.resolve()
    expect(electron.utilityProcess.fork).toHaveBeenCalledTimes(1)

    child.emit('exit', 0)
    const request = await waitForRequest(secondChild, 'transcribe')
    secondChild.emit('message', { type: 'result', id: request.id, text: 'recovered' })
    await expect(waiting).resolves.toBe('recovered')
  })

  it('timeout rejects pending work, kills the hung helper, and delays restart until exit', async () => {
    vi.useFakeTimers()
    const timedOut = api.parakeetTranscribe(speechChunk(16))
    const timeoutAssertion = expect(timedOut).rejects.toThrow(/timed out/i)
    await waitForRequest(child, 'transcribe')
    expect(child.postMessage).toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(120_001)
    await timeoutAssertion
    expect(child.kill).toHaveBeenCalledTimes(1)

    const secondChild = new FakeChild()
    electron.utilityProcess.fork.mockReturnValue(secondChild)
    const waiting = api.parakeetTranscribe(speechChunk(16))
    expect(electron.utilityProcess.fork).toHaveBeenCalledTimes(1)
    child.emit('exit', 0)
    const request = await waitForRequest(secondChild, 'transcribe')
    expect(electron.utilityProcess.fork).toHaveBeenCalledTimes(2)
    secondChild.emit('message', { type: 'result', id: request.id, text: 'after timeout' })
    await expect(waiting).resolves.toBe('after timeout')
  })

  it('MQA-042 release resolves only after the exact child exits and blocks a second recognizer generation', async () => {
    const warm = api.ensureParakeetModel()
    const warmRequest = await waitForRequest(child, 'warmup')
    child.emit('message', { type: 'result', id: warmRequest.id })
    await warm

    let released = false
    const releasing = api.parakeetRelease().then(() => {
      released = true
    })
    await Promise.resolve()
    expect(child.kill).toHaveBeenCalledTimes(1)
    expect(released).toBe(false)

    const secondChild = new FakeChild()
    electron.utilityProcess.fork.mockReturnValue(secondChild)
    const waiting = api.parakeetTranscribe(speechChunk(16))
    await Promise.resolve()
    expect(electron.utilityProcess.fork).toHaveBeenCalledTimes(1)

    child.emit('exit', 0)
    await releasing
    const request = await waitForRequest(secondChild, 'transcribe')
    secondChild.emit('message', { type: 'result', id: request.id, text: 'new generation' })
    await expect(waiting).resolves.toBe('new generation')
  })

  it('does not fork when release wins during async model-path resolution', async () => {
    const racing = api.parakeetTranscribe(speechChunk(16))
    const releasing = api.parakeetRelease()
    // Named, so a speech feed can tell an end on purpose from a failure.
    await expect(racing).rejects.toMatchObject({ name: 'ParakeetCancelledError' })
    await releasing
    expect(child.postMessage).not.toHaveBeenCalled()
    expect(child.kill).not.toHaveBeenCalled()
    expect(electron.utilityProcess.fork).not.toHaveBeenCalled()
  })

  /** A helper that has loaded and answered once, then ignores the request to end. */
  async function answeredChild(target: FakeChild, pid: number): Promise<void> {
    Object.assign(target, { pid })
    const status = api.parakeetAddonError()
    const probe = await waitForRequest(target, 'probe')
    target.emit('message', { type: 'result', id: probe.id })
    await status
  }

  it('forces a helper that ignores the end request, keeps the waiting audio and starts a new one', async () => {
    vi.useFakeTimers()
    await answeredChild(child, 424242)
    const kill = vi.spyOn(process, 'kill').mockImplementation(((_pid: number, signal?: string | number) => {
      if (signal === 'SIGKILL') child.emit('exit', 137)
      return true
    }) as typeof process.kill)
    try {
      const releasing = api.parakeetRelease()
      const secondChild = new FakeChild()
      electron.utilityProcess.fork.mockReturnValue(secondChild)
      const waiting = api.parakeetTranscribe(speechChunk(16))
      expect(electron.utilityProcess.fork).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(5_001)
      await releasing
      expect(kill).toHaveBeenCalledWith(424242, 'SIGKILL')
      const sent = await waitForRequest(secondChild, 'transcribe')
      secondChild.emit('message', { type: 'result', id: sent.id, text: 'next meeting' })
      await expect(waiting).resolves.toBe('next meeting')
    } finally {
      kill.mockRestore()
    }
  })

  it('leaves behind a helper that never confirms, even when forced, and never blocks the next one', async () => {
    vi.useFakeTimers()
    await answeredChild(child, 424242)
    const kill = vi.spyOn(process, 'kill').mockImplementation((() => true) as typeof process.kill)
    try {
      const releaseAssertion = expect(api.parakeetRelease()).rejects.toThrow(/could not confirm/i)
      await vi.advanceTimersByTimeAsync(5_001)
      await releaseAssertion
      expect(kill).toHaveBeenCalledWith(424242, 'SIGKILL')

      const secondChild = new FakeChild()
      electron.utilityProcess.fork.mockReturnValue(secondChild)
      const next = api.parakeetTranscribe(speechChunk(16))
      const sent = await waitForRequest(secondChild, 'transcribe')
      // The old helper finally ending, or still talking, must not touch the new one.
      child.emit('message', { type: 'result', id: sent.id, text: 'stale' })
      child.emit('exit', 0)
      secondChild.emit('message', { type: 'result', id: sent.id, text: 'fresh' })
      await expect(next).resolves.toBe('fresh')
      expect(electron.utilityProcess.fork).toHaveBeenCalledTimes(2)
    } finally {
      kill.mockRestore()
    }
  })

  it('ends a helper that was still starting when it was told to end', async () => {
    child.kill.mockReturnValue(false)
    const pending = api.parakeetAddonError()
    await waitForRequest(child, 'probe')
    const releasing = api.parakeetRelease()
    child.kill.mockReturnValue(true)
    child.emit('spawn')
    expect(child.kill).toHaveBeenCalledTimes(2)
    child.emit('exit', 0)
    await releasing
    await pending
  })

  it('forwards terms from registered read-only vocabulary providers and explicit options to the host', async () => {
    const { clearAsrVocabularyProviders, registerAsrVocabularyProvider } = await import('./asr-vocabulary')
    registerAsrVocabularyProvider('test-dict', { getTerms: async () => ['Métis', 'Contoso'] })
    try {
      const pending = api.parakeetTranscribe(speechChunk(16), { vocabulary: ['Northwind Cloud'] })
      const sent = await waitForRequest(child, 'transcribe')
      expect(sent.vocabulary).toEqual(['Métis', 'Contoso', 'Northwind Cloud'])
      child.emit('message', { type: 'result', id: sent.id, text: 'Contoso' })
      await expect(pending).resolves.toBe('Contoso')
    } finally {
      clearAsrVocabularyProviders()
    }
  })

  it('warms the helper with the same on-device terms the next window will decode', async () => {
    const { clearAsrVocabularyProviders, registerAsrVocabularyProvider } = await import('./asr-vocabulary')
    registerAsrVocabularyProvider('warm-dict', { getTerms: async () => ['Contoso'] })
    try {
      const warming = api.ensureParakeetModel()
      const sent = await waitForRequest(child, 'warmup')
      expect(sent.vocabulary).toEqual(['Contoso'])
      child.emit('message', { type: 'result', id: sent.id })
      await expect(warming).resolves.toBeUndefined()
    } finally {
      clearAsrVocabularyProviders()
    }
  })

  it('sends a closed French tag and omits an English or junk pin', async () => {
    const french = api.parakeetTranscribe(speechChunk(16), { language: 'fr-CA' })
    const sent = await waitForRequest(child, 'transcribe')
    expect(sent.language).toBe('fr')
    child.emit('message', { type: 'result', id: sent.id, text: 'bonjour' })
    await expect(french).resolves.toBe('bonjour')

    const english = api.parakeetTranscribe(speechChunk(16), { language: 'English' })
    const unmarked = await waitForRequest(child, 'transcribe', 2)
    expect(unmarked.language).toBeUndefined()
    child.emit('message', { type: 'result', id: unmarked.id, text: 'hello' })
    await expect(english).resolves.toBe('hello')

    const junk = api.parakeetTranscribe(speechChunk(16), { language: 'fr\nfr' })
    const dropped = await waitForRequest(child, 'transcribe', 3)
    expect(dropped.language).toBeUndefined()
    child.emit('message', { type: 'result', id: dropped.id, text: 'hello' })
    await expect(junk).resolves.toBe('hello')
  })

  it('falls back to the session pin and the OS locale, and an English pin blocks the OS', async () => {
    onDevice.getSettings.mockReturnValue({ asrEntityBias: false, asrCorrections: [], asrLanguage: 'fr' })
    const pinned = api.parakeetTranscribe(speechChunk(16))
    const pinnedSent = await waitForRequest(child, 'transcribe')
    expect(pinnedSent.language).toBe('fr')
    child.emit('message', { type: 'result', id: pinnedSent.id, text: 'bonjour' })
    await expect(pinned).resolves.toBe('bonjour')

    onDevice.getSettings.mockReturnValue({ asrEntityBias: false, asrCorrections: [], asrLanguage: 'en' })
    electron.app.getLocale.mockReturnValue('fr-FR')
    const blocked = api.parakeetTranscribe(speechChunk(16))
    const blockedSent = await waitForRequest(child, 'transcribe', 2)
    expect(blockedSent.language).toBeUndefined()
    child.emit('message', { type: 'result', id: blockedSent.id, text: 'hello' })
    await expect(blocked).resolves.toBe('hello')

    onDevice.getSettings.mockReturnValue({ asrEntityBias: false, asrCorrections: [], asrLanguage: 'auto' })
    const fromOs = api.parakeetTranscribe(speechChunk(16))
    const osSent = await waitForRequest(child, 'transcribe', 3)
    expect(osSent.language).toBe('fr')
    child.emit('message', { type: 'result', id: osSent.id, text: 'bonjour' })
    await expect(fromOs).resolves.toBe('bonjour')
  })

  it('marks dictation on the helper message and does not leak that mark onto the next live window', async () => {
    const dictation = api.parakeetTranscribe(speechChunk(16), { priority: 'dictation' })
    const marked = await waitForRequest(child, 'transcribe')
    const live = api.parakeetTranscribe(speechChunk(16))
    const unmarked = await waitForRequest(child, 'transcribe', 2)
    expect(marked.priority).toBe('dictation')
    expect(unmarked.priority).toBeUndefined()
    child.emit('message', { type: 'result', id: marked.id, text: 'said' })
    child.emit('message', { type: 'result', id: unmarked.id, text: 'live' })
    await expect(dictation).resolves.toBe('said')
    await expect(live).resolves.toBe('live')
  })

  it('admits a dictation when live windows already fill the queued PCM budget', async () => {
    const maxWindow = speechChunk(16_000 * 30)
    const first = api.parakeetTranscribe(maxWindow)
    const second = api.parakeetTranscribe(maxWindow)
    void first.catch(() => undefined)
    void second.catch(() => undefined)
    await waitForRequest(child, 'transcribe', 2)
    const dictation = api.parakeetTranscribe(maxWindow, { priority: 'dictation' })
    void dictation.catch(() => undefined)
    const sent = await waitForRequest(child, 'transcribe', 3)
    expect(sent.priority).toBe('dictation')
    await expect(api.parakeetTranscribe(speechChunk(1))).rejects.toMatchObject({ code: 'PARAKEET_BUSY' })
    await expect(api.parakeetTranscribe(maxWindow, { priority: 'dictation' })).rejects.toMatchObject({
      code: 'PARAKEET_BUSY'
    })
    child.emit('message', { type: 'result', id: sent.id, text: 'kept' })
    await expect(dictation).resolves.toBe('kept')
    const again = api.parakeetTranscribe(speechChunk(8), { priority: 'dictation' })
    const againSent = await waitForRequest(child, 'transcribe', 4)
    expect(againSent.priority).toBe('dictation')
    child.emit('message', { type: 'result', id: againSent.id, text: 'again' })
    await expect(again).resolves.toBe('again')
    const liveIds = child.postMessage.mock.calls
      .map(([message]) => message as { id?: string; priority?: string })
      .filter((message) => message.priority !== 'dictation')
      .map((message) => message.id)
    for (const id of liveIds) child.emit('message', { type: 'result', id, text: 'live' })
    await expect(first).resolves.toBe('live')
    await expect(second).resolves.toBe('live')
  })

  it('spends the shared byte budget before the dictation reserve', async () => {
    const maxWindow = speechChunk(16_000 * 30)
    const first = api.parakeetTranscribe(maxWindow, { priority: 'dictation' })
    void first.catch(() => undefined)
    await waitForRequest(child, 'transcribe')
    const live = api.parakeetTranscribe(maxWindow)
    void live.catch(() => undefined)
    await waitForRequest(child, 'transcribe', 2)
    const reserved = api.parakeetTranscribe(maxWindow, { priority: 'dictation' })
    void reserved.catch(() => undefined)
    const sent = await waitForRequest(child, 'transcribe', 3)
    expect(sent.priority).toBe('dictation')
    await expect(api.parakeetTranscribe(maxWindow)).rejects.toMatchObject({ code: 'PARAKEET_BUSY' })
    await expect(api.parakeetTranscribe(maxWindow, { priority: 'dictation' })).rejects.toMatchObject({
      code: 'PARAKEET_BUSY'
    })
    for (const [message] of child.postMessage.mock.calls) {
      const id = (message as { id?: string }).id
      child.emit('message', { type: 'result', id, text: 'ok' })
    }
    await expect(first).resolves.toBe('ok')
    await expect(live).resolves.toBe('ok')
    await expect(reserved).resolves.toBe('ok')
  })

  it('gives the dictation reservation back when the runtime refuses the held request', async () => {
    const authority = await heldRuntimeAuthority()
    const maxWindow = speechChunk(16_000 * 30)
    const pending = [
      api.parakeetTranscribe(maxWindow),
      api.parakeetTranscribe(maxWindow),
      api.parakeetTranscribe(maxWindow, { priority: 'dictation' })
    ]
    const refused = Promise.allSettled(pending)
    authority.settle(invalidRuntime)
    const settled = await refused
    expect(settled[2]?.status).toBe('rejected')
    if (settled[2]?.status === 'rejected') {
      expect(String(settled[2].reason)).not.toMatch(/busy/i)
    }
    authority.settle(fullRuntime)
    const again = api.parakeetTranscribe(speechChunk(16), { priority: 'dictation' })
    const sent = await waitForRequest(child, 'transcribe')
    expect(sent.priority).toBe('dictation')
    child.emit('message', { type: 'result', id: sent.id, text: 'back' })
    await expect(again).resolves.toBe('back')
  })

  it('sends on-device vocabulary with no injected provider', async () => {
    onDevice.requireAuth.mockReturnValue(true)
    onDevice.getSettings.mockReturnValue({
      asrEntityBias: true,
      asrCorrections: [{ to: 'Contoso' }]
    })
    onDevice.loadEntityDisplayNames.mockResolvedValue({ names: ['Fabrikam'] })
    const { clearAsrVocabularyProviders } = await import('./asr-vocabulary')
    clearAsrVocabularyProviders()
    try {
      const pending = api.parakeetTranscribe(speechChunk(16))
      const sent = await waitForRequest(child, 'transcribe')
      expect(sent.vocabulary).toEqual(['Contoso', 'Fabrikam'])
      child.emit('message', { type: 'result', id: sent.id, text: 'Contoso' })
      await expect(pending).resolves.toBe('Contoso')
    } finally {
      clearAsrVocabularyProviders()
    }
  })

  it('unloads the idle helper after 90s and cancels unload when another request arrives', async () => {
    vi.useFakeTimers()
    const first = api.parakeetTranscribe(speechChunk(16))
    const req1 = await waitForRequest(child, 'transcribe')
    child.emit('message', { type: 'result', id: req1.id, text: 'one' })
    await expect(first).resolves.toBe('one')

    await vi.advanceTimersByTimeAsync(60_000)
    expect(child.kill).not.toHaveBeenCalled()

    const second = api.parakeetTranscribe(speechChunk(16))
    const req2 = await waitForRequest(child, 'transcribe', 2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(child.kill).not.toHaveBeenCalled()
    child.emit('message', { type: 'result', id: req2.id, text: 'two' })
    await expect(second).resolves.toBe('two')

    await vi.advanceTimersByTimeAsync(90_001)
    expect(child.kill).toHaveBeenCalledTimes(1)
    child.emit('exit', 0)
  })

  it('loads the Whisper model for an empty window, ahead of the first words', async () => {
    const files = { encoder: 'encoder.onnx', decoder: 'decoder.onnx', tokens: 'tokens.txt' }
    const work = api.whisperSherpaTranscribe(new Float32Array(0), files, { language: 'fr' })
    const req = await waitForRequest(child, 'warmup')
    expect(req).toMatchObject({ files: { kind: 'whisper', ...files }, language: 'fr' })
    child.emit('message', { type: 'result', id: req.id })
    await expect(work).resolves.toBe('')
  })

  it('shrinks idle unload to 15s on <=4 GB / <=2-core hosts and keeps 90s on >=8 GB hosts', () => {
    const GIB = 1024 ** 3
    expect(api.parakeetIdleUnloadMs(4, 4 * GIB, 'win32')).toBe(15_000)
    expect(api.parakeetIdleUnloadMs(2, 8 * GIB, 'win32')).toBe(15_000)
    expect(api.parakeetIdleUnloadMs(4, 8 * GIB, 'win32')).toBe(90_000)
    expect(api.parakeetIdleUnloadMs(10, 32 * GIB, 'darwin')).toBe(90_000)
  })

  it('keeps the helper loaded past the idle timer while a meeting is recording', async () => {
    const { holdParakeetWhile } = await import('./parakeet-hold')
    let recording = true
    holdParakeetWhile(() => recording)
    const first = api.parakeetTranscribe(speechChunk(16))
    const req = await waitForRequest(child, 'transcribe')
    vi.useFakeTimers()
    child.emit('message', { type: 'result', id: req.id, text: 'one' })
    await expect(first).resolves.toBe('one')

    await vi.advanceTimersByTimeAsync(10 * 90_000)
    expect(child.kill).not.toHaveBeenCalled()

    recording = false
    const second = api.parakeetTranscribe(speechChunk(16))
    await vi.waitFor(() => expect(child.postMessage).toHaveBeenCalledTimes(2))
    const next = child.postMessage.mock.calls[1]![0] as { id: string }
    child.emit('message', { type: 'result', id: next.id, text: 'two' })
    await expect(second).resolves.toBe('two')
    await vi.advanceTimersByTimeAsync(90_001)
    expect(child.kill).toHaveBeenCalledTimes(1)
    child.emit('exit', 0)
  })

  it('does not reclaim the helper for memory while a meeting holds it', async () => {
    const { holdParakeetWhile } = await import('./parakeet-hold')
    let recording = true
    holdParakeetWhile(() => recording)
    const first = api.parakeetTranscribe(speechChunk(16))
    const req = await waitForRequest(child, 'transcribe')
    child.emit('message', { type: 'result', id: req.id, text: 'one' })
    await first

    await api.parakeetReleaseIfIdle()
    expect(child.kill).not.toHaveBeenCalled()

    recording = false
    const released = api.parakeetReleaseIfIdle()
    expect(child.kill).toHaveBeenCalledTimes(1)
    child.emit('exit', 0)
    await released
  })

  it('parakeetReleaseIfIdle reclaims an idle helper without interrupting an active transcription', async () => {
    const active = api.parakeetTranscribe(speechChunk(16))
    const req = await waitForRequest(child, 'transcribe')

    // Must be a no-op while a request is in flight.
    await api.parakeetReleaseIfIdle()
    expect(child.kill).not.toHaveBeenCalled()

    child.emit('message', { type: 'result', id: req.id, text: 'done' })
    await expect(active).resolves.toBe('done')

    // Once idle, parakeetReleaseIfIdle terminates the helper so ONNX arena RAM returns to the OS.
    const releasing = api.parakeetReleaseIfIdle()
    expect(child.kill).toHaveBeenCalledTimes(1)
    child.emit('exit', 0)
    await expect(releasing).resolves.toBeUndefined()
  })
})

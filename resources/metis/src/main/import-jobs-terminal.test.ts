/**
 * Terminal import jobs must release the decode slot and must not leave a saved meeting behind
 * when a checkpoint write fails, or when cancel lands during save.
 */
import { describe, expect, it, vi } from 'vitest'
import { VAD_V2_MIN_FREE_MEMORY_BYTES } from '@shared/asr-hardware-preference'
import { ImportJobManager, type ImportJob, type ImportJobStore } from './import-jobs'

class MemoryStore implements ImportJobStore {
  readonly jobs = new Map<string, ImportJob>()
  readonly held = new Set<string>()
  readonly policyHeld = new Set<string>()

  async save(job: ImportJob): Promise<void> {
    this.jobs.set(job.jobId, structuredClone(job))
  }

  async list(): Promise<ImportJob[]> {
    return [...this.jobs.values()].filter((job) => !this.held.has(job.jobId)).map((job) => structuredClone(job))
  }

  async remove(jobId: string): Promise<void> {
    this.jobs.delete(jobId)
    this.held.delete(jobId)
    this.policyHeld.delete(jobId)
  }

  async markExistingJobsHeld(reason: 'policy' | 'restart' = 'restart') {
    for (const id of this.jobs.keys()) {
      this.held.add(id)
      if (reason === 'policy') this.policyHeld.add(id)
    }
    return {
      jobIds: [...this.held],
      policyHeldJobIds: [...this.policyHeld],
      inventoryOverflow: false,
      policyHoldOverflow: false
    }
  }

  async listHeldJobIds() {
    return {
      jobIds: [...this.held],
      policyHeldJobIds: [...this.policyHeld],
      inventoryOverflow: false,
      policyHoldOverflow: false
    }
  }

  async loadHeld(jobId: string): Promise<ImportJob | undefined> {
    const job = this.held.has(jobId) ? this.jobs.get(jobId) : undefined
    return job ? structuredClone(job) : undefined
  }

  async markHeld(jobId: string): Promise<boolean> {
    if (!this.jobs.has(jobId)) return false
    this.held.add(jobId)
    this.policyHeld.add(jobId)
    return true
  }

  async clearHold(jobId: string): Promise<void> {
    this.held.delete(jobId)
    this.policyHeld.delete(jobId)
  }
}

function createManager(overrides: Partial<ConstructorParameters<typeof ImportJobManager>[0]> = {}) {
  const store = new MemoryStore()
  const decode = vi.fn()
  const transcribe = vi.fn(async () => 'recognized speech')
  const saveMeeting = vi.fn(async () => 'saved-import.md')
  const enqueueIngest = vi.fn()
  const manager = new ImportJobManager({
    store,
    decode,
    transcribe,
    saveMeeting,
    enqueueIngest,
    generateRecap: vi.fn(async () => undefined),
    updateRecap: vi.fn(async () => {}),
    freeMemoryBytes: () => 2 * VAD_V2_MIN_FREE_MEMORY_BYTES,
    now: () => 1_700_000_000_000,
    newId: () => 'job-1',
    ...overrides
  })
  return { manager, store, decode, transcribe, saveMeeting, enqueueIngest }
}

const source = {
  path: '/safe/interview.mp3',
  name: 'interview.mp3',
  sizeBytes: 42,
  mtimeMs: 1_700_000_000_000
}

const SR = 16_000

function sineBurst(sec: number, amp = 0.3, hz = 220): Float32Array {
  const n = Math.round(sec * SR)
  const buf = new Float32Array(n)
  for (let i = 0; i < n; i++) buf[i] = amp * Math.sin((2 * Math.PI * hz * i) / SR)
  return buf
}

function silencePcm(sec: number): Float32Array {
  return new Float32Array(Math.round(sec * SR))
}

function concatPcm(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function oneWindowPcm(): Float32Array {
  return concatPcm(sineBurst(0.6), silencePcm(1.0))
}

function twoWindowPcm(): Float32Array {
  return concatPcm(sineBurst(0.6), silencePcm(1.0), sineBurst(0.6), silencePcm(1.0))
}

function flaky(store: MemoryStore) {
  const realSave = store.save.bind(store)
  const gate: { reject: (job: ImportJob) => boolean } = { reject: () => false }
  store.save = async (job) => {
    if (gate.reject(job)) throw new Error('ENOSPC: no space left on device')
    return realSave(job)
  }
  return gate
}

describe('a checkpoint write failure never keeps the decode slot', () => {
  it('releases the slot when the failure checkpoint cannot be written', async () => {
    let next = 0
    const onChange = vi.fn()
    const decode = vi.fn(async (job: ImportJob) => {
      if (job.jobId === 'job-1') throw new Error('decoder broke')
    })
    const { manager, store } = createManager({ onChange, decode, newId: () => `job-${++next}` })
    const gate = flaky(store)
    gate.reject = (job) => job.state === 'failed'
    await expect(manager.start({ ...source, name: 'first.m4a' })).rejects.toThrow('ENOSPC')
    expect(manager.get('job-1')).toMatchObject({ state: 'failed', error: 'decoder broke' })
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ state: 'failed', jobId: 'job-1' }))
    gate.reject = () => false
    await manager.start({ ...source, name: 'second.m4a' })
    expect(decode).toHaveBeenLastCalledWith(expect.objectContaining({ jobId: 'job-2', state: 'decoding' }))
  })

  it('a rejected admission checkpoint fails the job and lets a resume decode', async () => {
    const decode = vi.fn(async () => undefined)
    const { manager, store } = createManager({ decode })
    const gate = flaky(store)
    gate.reject = (job) => job.state !== 'queued'
    await expect(manager.start(source)).rejects.toThrow('ENOSPC')
    expect(decode).not.toHaveBeenCalled()
    expect(manager.get('job-1')?.state).toBe('failed')
    gate.reject = () => false
    await manager.resume('job-1')
    expect(decode).toHaveBeenCalledWith(expect.objectContaining({ jobId: 'job-1' }))
  })

  it('a rejected cancel checkpoint still frees the slot for the next import', async () => {
    let next = 0
    const onCancel = vi.fn()
    const onChange = vi.fn()
    const { manager, store, decode } = createManager({
      onCancel,
      onChange,
      newId: () => `job-${++next}`
    })
    const gate = flaky(store)
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
    gate.reject = (job) => job.state === 'cancelled'
    await expect(manager.cancel('job-1')).rejects.toThrow('ENOSPC')
    expect(onCancel).toHaveBeenCalledWith('job-1')
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ jobId: 'job-1', state: 'cancelled' }))
    expect(manager.get('job-1')).toMatchObject({ state: 'cancelled' })
    gate.reject = () => false
    await manager.start({ ...source, name: 'second.m4a' })
    expect(decode).toHaveBeenCalledTimes(2)
    expect(manager.get('job-2')?.state).toBe('decoding')
  })
})

describe('vad-v2 checkpoint and cancel reach a clean terminal state', () => {
  it('fails the import and frees the slot when the transcribing checkpoint cannot be written', async () => {
    let nextId = 0
    const onIdle = vi.fn()
    const onChange = vi.fn()
    const { manager, store, decode } = createManager({ onIdle, onChange, newId: () => `job-${++nextId}` })
    const gate = flaky(store)
    await manager.start({ ...source, name: 'first.m4a' })
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())

    gate.reject = (job) => job.state === 'transcribing'
    await expect(manager.finishDecoding('job-1')).resolves.toBeUndefined()

    expect(manager.get('job-1')).toMatchObject({ state: 'failed', error: 'ENOSPC: no space left on device' })
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ jobId: 'job-1', state: 'failed' }))
    expect(onIdle).toHaveBeenCalled()

    await manager.start({ ...source, name: 'second.wav' })
    expect(manager.get('job-2')?.state).toBe('decoding')
    expect(decode).toHaveBeenCalledTimes(2)
  })

  it('fails the import when a per-window transcription checkpoint cannot be written', async () => {
    let nextId = 0
    const onIdle = vi.fn()
    const { manager, store, decode } = createManager({ onIdle, newId: () => `job-${++nextId}` })
    const gate = flaky(store)
    await manager.start({ ...source, name: 'first.m4a' })
    await manager.acceptDecodedChunk('job-1', 0, 0, twoWindowPcm())

    gate.reject = (job) => job.state === 'transcribing' && job.cursor === 1
    await expect(manager.finishDecoding('job-1')).resolves.toBeUndefined()

    expect(manager.get('job-1')).toMatchObject({ state: 'failed', cursor: 1 })
    expect(manager.get('job-1')?.lines).toHaveLength(1)
    expect(onIdle).toHaveBeenCalled()

    await manager.start({ ...source, name: 'second.wav' })
    expect(manager.get('job-2')?.state).toBe('decoding')
    expect(decode).toHaveBeenCalledTimes(2)
  })

  it('deletes the saved meeting when cancelled while the meeting file is being written', async () => {
    let resolveSave: ((file: string) => void) | undefined
    const saveMeeting = vi.fn(
      (_meeting: unknown, beforeReplace?: () => void) =>
        new Promise<string>((resolve) => {
          beforeReplace?.()
          resolveSave = resolve
        })
    )
    const deleteMeeting = vi.fn(async () => {})
    const { manager, store, enqueueIngest } = createManager({ saveMeeting, deleteMeeting })
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
    const finishing = manager.finishDecoding('job-1')
    await vi.waitFor(() => expect(resolveSave).toBeTypeOf('function'))

    await manager.cancel('job-1')
    resolveSave!('saved-import.md')
    await finishing

    expect(deleteMeeting).toHaveBeenCalledWith('saved-import.md')
    expect(manager.get('job-1')).toMatchObject({ state: 'cancelled' })
    expect(manager.get('job-1')?.file).toBeUndefined()
    expect(store.jobs.has('job-1')).toBe(false)
    expect(enqueueIngest).not.toHaveBeenCalled()
  })

  it('deletes the saved meeting when cancelled while the saving checkpoint is being written', async () => {
    const deleteMeeting = vi.fn(async () => {})
    const { manager, store, enqueueIngest } = createManager({ deleteMeeting })
    const realSave = store.save.bind(store)
    let releaseSave: (() => void) | undefined
    store.save = async (job) => {
      if (job.state === 'saving') {
        await new Promise<void>((resolve) => {
          releaseSave = resolve
        })
      }
      await realSave(job)
    }
    await manager.start(source)
    await manager.acceptDecodedChunk('job-1', 0, 0, oneWindowPcm())
    const finishing = manager.finishDecoding('job-1')
    await vi.waitFor(() => expect(releaseSave).toBeTypeOf('function'))

    const cancelling = manager.cancel('job-1')
    releaseSave!()
    await cancelling
    await finishing

    expect(deleteMeeting).toHaveBeenCalledWith('saved-import.md')
    expect(manager.get('job-1')).toMatchObject({ state: 'cancelled' })
    expect(manager.get('job-1')?.file).toBeUndefined()
    expect(store.jobs.has('job-1')).toBe(false)
    expect(enqueueIngest).not.toHaveBeenCalled()
  })
})

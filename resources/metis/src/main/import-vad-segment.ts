import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { vadWindowsFromPcm, type VadWindow } from '@shared/vad'

const SAMPLE_RATE = 16_000
const SLAB_YIELD_EVERY = 20
const WORKER_TIMEOUT_MS = 120_000

export type VadImportWorkerState = 'idle' | 'running' | 'failed' | 'fallback'

const EDGES: Record<VadImportWorkerState, readonly VadImportWorkerState[]> = {
  idle: ['running', 'failed'],
  running: ['idle', 'failed'],
  failed: ['fallback'],
  fallback: []
}

export interface VadImportWorkerPort {
  postMessage(message: unknown, transferList?: readonly ArrayBuffer[]): void
  on(event: 'message', listener: (message: unknown) => void): void
  on(event: 'error', listener: (error: Error) => void): void
  on(event: 'exit', listener: (code: number) => void): void
  terminate(): Promise<number>
}

export interface VadImportSegment {
  pcm: Float32Array
  windows: VadWindow[]
  state: VadImportWorkerState
  transitions: VadImportWorkerState[]
}

export interface VadImportSegmentOptions {
  entryPath?: string
  entryExists?: (path: string) => boolean
  workerFactory?: (entryPath: string) => VadImportWorkerPort
}

export function defaultVadImportWorkerEntry(): string {
  return join(__dirname, 'vad-import-worker.js')
}

function nodeWorker(entryPath: string): VadImportWorkerPort {
  const worker = new Worker(entryPath)
  return {
    postMessage(message, transferList) {
      worker.postMessage(message, transferList ? [...transferList] : [])
    },
    on(event, listener) {
      if (event === 'message') worker.on('message', listener)
      else if (event === 'error') worker.on('error', listener)
      else worker.on('exit', listener)
    },
    terminate() {
      return worker.terminate()
    }
  }
}

function localSegment(slabs: Float32Array[]): { pcm: Float32Array; windows: VadWindow[] } {
  const total = slabs.reduce((sum, slab) => sum + slab.length, 0)
  const pcm = new Float32Array(total)
  let offset = 0
  for (const slab of slabs) {
    pcm.set(slab, offset)
    offset += slab.length
  }
  slabs.length = 0
  return { pcm, windows: vadWindowsFromPcm(pcm, SAMPLE_RATE) }
}

function transferable(slab: Float32Array): { buffer: ArrayBuffer; samples: number } {
  if (slab.byteOffset === 0 && slab.buffer instanceof ArrayBuffer && slab.byteLength === slab.buffer.byteLength) {
    return { buffer: slab.buffer, samples: slab.length }
  }
  const copy = new Float32Array(slab)
  return { buffer: copy.buffer, samples: copy.length }
}

function runWorker(
  port: VadImportWorkerPort,
  slabs: Float32Array[],
  onHandoff: () => void
): Promise<{ pcm: Float32Array; windows: VadWindow[] }> {
  return new Promise((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout>
    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    }
    const succeed = (value: { pcm: Float32Array; windows: VadWindow[] }): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    timer = setTimeout(() => fail(new Error('VAD worker timed out')), WORKER_TIMEOUT_MS)
    const handle = async (message: unknown): Promise<void> => {
      if (!message || typeof message !== 'object') return
      const kind = (message as { type?: unknown }).type
      if (kind === 'ready') {
        for (let i = 0; i < slabs.length; i++) {
          const slab = slabs[i]!
          const transferred = transferable(slab)
          if (i === 0) onHandoff()
          port.postMessage(
            { type: 'slab', pcm: transferred.buffer, samples: transferred.samples, last: i === slabs.length - 1 },
            [transferred.buffer]
          )
          if ((i + 1) % SLAB_YIELD_EVERY === 0 && i + 1 < slabs.length) {
            await new Promise((done) => setImmediate(done))
          }
        }
        return
      }
      if (kind === 'ok') {
        const pcm = (message as { pcm?: unknown }).pcm
        const windows = (message as { windows?: unknown }).windows
        if (!(pcm instanceof ArrayBuffer) || !Array.isArray(windows)) {
          fail(new Error('VAD worker returned an unusable result'))
          return
        }
        succeed({ pcm: new Float32Array(pcm), windows: windows as VadWindow[] })
        return
      }
      if (kind === 'error') {
        const text = (message as { message?: unknown }).message
        fail(new Error(typeof text === 'string' && text ? text : 'VAD worker failed'))
      }
    }
    port.on('message', (message) => {
      void handle(message).catch((error: unknown) => {
        fail(error instanceof Error ? error : new Error('VAD worker failed'))
      })
    })
    port.on('error', (error) => fail(error instanceof Error ? error : new Error('VAD worker failed')))
    port.on('exit', (code) => {
      if (!settled) fail(new Error(`VAD worker exited ${code}`))
    })
    port.postMessage({ type: 'start', sampleRate: SAMPLE_RATE })
  })
}

/**
 * Segment a whole import off the Electron main thread. Each slab is transferred,
 * the worker runs vadWindowsFromPcm, and the contiguous PCM comes back the same way.
 * If the worker never takes ownership, the state ends at `fallback` and today's
 * function runs on the slabs still held here.
 */
export async function segmentImportVad(
  slabs: Float32Array[],
  options: VadImportSegmentOptions = {}
): Promise<VadImportSegment> {
  const transitions: VadImportWorkerState[] = ['idle']
  let state: VadImportWorkerState = 'idle'
  const move = (next: VadImportWorkerState): void => {
    if (!EDGES[state].includes(next)) throw new Error(`VAD worker cannot move from ${state} to ${next}`)
    state = next
    transitions.push(next)
  }
  const finish = (body: { pcm: Float32Array; windows: VadWindow[] }): VadImportSegment => ({
    ...body,
    state,
    transitions
  })
  if (slabs.length === 0 || slabs.every((slab) => slab.length === 0)) return finish(localSegment(slabs))

  const entry = options.entryPath ?? defaultVadImportWorkerEntry()
  const exists = options.entryExists ?? existsSync
  if (!options.workerFactory && !exists(entry)) {
    move('failed')
    move('fallback')
    return finish(localSegment(slabs))
  }

  let port: VadImportWorkerPort
  try {
    port = (options.workerFactory ?? nodeWorker)(entry)
  } catch {
    move('failed')
    move('fallback')
    return finish(localSegment(slabs))
  }

  move('running')
  let handedOff = false
  try {
    const segmented = await runWorker(port, slabs, () => {
      handedOff = true
    })
    move('idle')
    return finish(segmented)
  } catch (error) {
    move('failed')
    if (handedOff) throw error
    move('fallback')
    return finish(localSegment(slabs))
  } finally {
    await port.terminate().catch(() => undefined)
  }
}

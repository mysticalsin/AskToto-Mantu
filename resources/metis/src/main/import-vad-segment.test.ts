import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { Worker } from 'node:worker_threads'
import { build } from 'esbuild'
import { afterAll, describe, expect, it } from 'vitest'
import { vadWindowsFromPcm } from '@shared/vad'
import { segmentImportVad, type VadImportWorkerPort } from './import-vad-segment'

const SAMPLE_RATE = 16_000
const SLAB_SAMPLES = SAMPLE_RATE * 12
const TWO_HOURS = SAMPLE_RATE * 2 * 60 * 60

function fillSpeech(pcm: Float32Array, offset: number): void {
  const cycle = SAMPLE_RATE * 5
  const talk = Math.round(SAMPLE_RATE * 2.5)
  for (let i = 0; i < pcm.length; i++) {
    const abs = offset + i
    const phase = abs % cycle
    const env = phase < talk ? (Math.floor(phase / 1600) % 2 === 0 ? 0.3 : 0.02) : 0.0002
    pcm[i] = abs & 1 ? env : -env
  }
}

function twoHourSlabs(): Float32Array[] {
  const slabs: Float32Array[] = []
  for (let offset = 0; offset < TWO_HOURS; offset += SLAB_SAMPLES) {
    const pcm = new Float32Array(Math.min(SLAB_SAMPLES, TWO_HOURS - offset))
    fillSpeech(pcm, offset)
    slabs.push(pcm)
  }
  return slabs
}

/** Longest gap a 5 ms timer observed while `fn` ran. A synchronous block cannot service the timer,
 *  so the gap is the main-thread stall, the same probe the throwaway harness used. */
async function longestSynchronousBlock(fn: () => Promise<void>): Promise<number> {
  const gaps: number[] = []
  let last = performance.now()
  const timer = setInterval(() => {
    const now = performance.now()
    gaps.push(now - last)
    last = now
  }, 5)
  await new Promise((resolve) => setImmediate(resolve))
  await fn()
  await new Promise((resolve) => setTimeout(resolve, 40))
  clearInterval(timer)
  return gaps.reduce((max, gap) => Math.max(max, gap), 0)
}

async function bundledWorkerEntry(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'vad-import-worker-'))
  const outfile = join(dir, 'vad-import-worker.mjs')
  await build({
    entryPoints: [join(__dirname, 'vad-import-worker.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    logLevel: 'silent'
  })
  return outfile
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

describe('import VAD worker', () => {
  let workerEntry: string | undefined

  afterAll(() => {
    if (workerEntry) rmSync(join(workerEntry, '..'), { recursive: true, force: true })
  })

  it('keeps the longest synchronous block of a 2 h import at or under 50 ms', async () => {
    const slabs = twoHourSlabs()
    expect(slabs).toHaveLength(TWO_HOURS / SLAB_SAMPLES)
    expect(slabs[0]?.length).toBe(SLAB_SAMPLES)
    workerEntry = await bundledWorkerEntry()
    let segmented: Awaited<ReturnType<typeof segmentImportVad>> | undefined
    const blockMs = await longestSynchronousBlock(async () => {
      segmented = await segmentImportVad(slabs, { entryPath: workerEntry, workerFactory: nodeWorker })
    })
    expect(segmented?.state).toBe('idle')
    expect(segmented?.transitions).toEqual(['idle', 'running', 'idle'])
    const reference = vadWindowsFromPcm(segmented!.pcm, SAMPLE_RATE)
    expect(reference.length).toBeGreaterThan(0)
    expect(segmented?.windows).toEqual(reference)
    // 50 ms is the budget. The probe period is 5 ms, so a pass means no synchronous stretch
    // approached the old whole-buffer scan. A structural miss (fallback, or windows that differ)
    // fails above even if the timer is noisy.
    expect(blockMs).toBeLessThanOrEqual(50)
  })

  it('falls back to vadWindowsFromPcm with identical windows when the worker cannot start', async () => {
    const slab = new Float32Array(SLAB_SAMPLES)
    fillSpeech(slab, 0)
    const expected = vadWindowsFromPcm(slab, SAMPLE_RATE)
    expect(expected.length).toBeGreaterThan(0)
    const result = await segmentImportVad([slab], {
      workerFactory() {
        throw new Error('worker down')
      }
    })
    expect(result.state).toBe('fallback')
    expect(result.transitions).toEqual(['idle', 'failed', 'fallback'])
    expect(result.windows).toEqual(expected)
    expect(result.pcm.length).toBe(slab.length)
  })
})

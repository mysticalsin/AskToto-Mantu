import { describe, expect, it } from 'vitest'
import { LOCAL_MODELS, getModel, spawnProfileFor, GPU_OFFLOAD_MIN_RAM_GB } from './local-models'
import { buildSpawnArgs } from './local-runtime'

const FOUR_B = getModel('qwen3.5-4b')

/**
 * Measured on the packaged build with the 4B, committed private bytes (the figure that competes for RAM
 * on a small machine — mmapped weights are reclaimable page cache and are NOT what pushed it over):
 *   -ngl 99, ctx 16384, parallel 2  ->  5611 MB
 *   -ngl 0,  ctx 8192,  parallel 2  ->  2811 MB
 *   -ngl 0,  ctx 4096,  parallel 1  ->  1946 MB
 * The dominant term is -ngl, not the context window.
 */
describe('spawnProfileFor — the sidecar must fit the machine it is on', () => {
  it('refuses GPU offload on an 8 GB machine, which is what put it over budget', () => {
    const p = spawnProfileFor(FOUR_B, 8, 8)
    expect(p.gpuLayers).toBe(0)
    // ~2811 MB measured at this shape, leaving roughly 5 GB of an 8 GB machine for the OS and the app.
    expect(p.ctxSize).toBeLessThanOrEqual(8192)
    expect(p.parallel).toBe(2) // a second concurrent ask must still have a slot
  })

  it('keeps the faster offloaded configuration once there is headroom', () => {
    const p = spawnProfileFor(FOUR_B, 32, 8)
    expect(p.gpuLayers).toBe(99)
    expect(p.ctxSize).toBe(FOUR_B.ctxSize)
  })

  it('switches exactly at the documented threshold, not somewhere near it', () => {
    expect(spawnProfileFor(FOUR_B, GPU_OFFLOAD_MIN_RAM_GB - 0.1, 8).gpuLayers).toBe(0)
    expect(spawnProfileFor(FOUR_B, GPU_OFFLOAD_MIN_RAM_GB, 8).gpuLayers).toBe(99)
  })

  it('never hands back a context larger than the model asked for', () => {
    for (const m of LOCAL_MODELS) {
      for (const ram of [4, 8, 12, 16, 64]) {
        expect(spawnProfileFor(m, ram, 8).ctxSize).toBeLessThanOrEqual(m.ctxSize)
        expect(spawnProfileFor(m, ram, 8).ctxSize).toBeGreaterThan(0)
      }
    }
  })

  it('gives the bundled 0.8B a slot big enough for an answer prompt on a squeezed 16 GB laptop', () => {
    // Found on a Mantu laptop (2026-11-12): 15.7 GB total, 3.1 GB free -> small profile -> 8192 / 2 slots = 4096
    // per slot, and every on-device answer failed with "request (4268 tokens) exceeds the available context size
    // (4096 tokens)". The 0.8B's KV cache is a fraction of the 4B's, so it keeps 8192 tokens per slot there.
    const small = getModel('qwen3.5-0.8b')
    const p = spawnProfileFor(small, 15.7, 3.1)
    expect(p.gpuLayers).toBe(0)
    expect(p.ctxSize / p.parallel).toBeGreaterThanOrEqual(8192)
    // The 4B keeps the measured 2811 MB shape.
    expect(spawnProfileFor(FOUR_B, 15.7, 3.1).ctxSize).toBe(8192)
  })

  it('the profile actually reaches the sidecar argv', () => {
    // A profile that is computed but not passed through would be a silent no-op — the whole point is the
    // flags llama-server receives.
    const small = spawnProfileFor(FOUR_B, 8, 8)
    const args = buildSpawnArgs({ gguf: 'g', mmproj: 'm', vision: false, ...small })
    expect(args[args.indexOf('-ngl') + 1]).toBe('0')
    expect(args[args.indexOf('-c') + 1]).toBe(String(small.ctxSize))
    expect(args[args.indexOf('--parallel') + 1]).toBe(String(small.parallel))

    const big = spawnProfileFor(FOUR_B, 64, 8)
    const bigArgs = buildSpawnArgs({ gguf: 'g', mmproj: 'm', vision: false, ...big })
    expect(bigArgs[bigArgs.indexOf('-ngl') + 1]).toBe('99')
  })
})

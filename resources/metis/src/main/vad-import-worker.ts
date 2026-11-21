import { parentPort } from 'node:worker_threads'
import { vadWindowsFromPcm } from '../shared/vad'

const port = parentPort
if (!port) throw new Error('VAD import worker requires a parent port')

const SAMPLE_RATE = 16_000
const slabs: Float32Array[] = []

port.on('message', (message: unknown) => {
  if (!message || typeof message !== 'object') return
  const kind = (message as { type?: unknown }).type
  if (kind === 'start') {
    const sampleRate = (message as { sampleRate?: unknown }).sampleRate
    if (sampleRate !== SAMPLE_RATE) {
      port.postMessage({ type: 'error', message: 'VAD worker sample rate is not 16 kHz' })
      return
    }
    port.postMessage({ type: 'ready' })
    return
  }
  if (kind !== 'slab') return
  const pcm = (message as { pcm?: unknown }).pcm
  const samples = (message as { samples?: unknown }).samples
  const last = (message as { last?: unknown }).last === true
  if (!(pcm instanceof ArrayBuffer) || typeof samples !== 'number' || !Number.isInteger(samples) || samples < 0) {
    port.postMessage({ type: 'error', message: 'VAD worker received a slab it cannot read' })
    return
  }
  slabs.push(new Float32Array(pcm, 0, samples))
  if (!last) return
  try {
    const total = slabs.reduce((sum, slab) => sum + slab.length, 0)
    const all = new Float32Array(total)
    let offset = 0
    for (const slab of slabs) {
      all.set(slab, offset)
      offset += slab.length
    }
    slabs.length = 0
    const windows = vadWindowsFromPcm(all, SAMPLE_RATE)
    const buffer = all.buffer as ArrayBuffer
    port.postMessage({ type: 'ok', windows, pcm: buffer }, [buffer])
  } catch (error) {
    slabs.length = 0
    port.postMessage({ type: 'error', message: error instanceof Error ? error.message : 'VAD worker failed' })
  }
})

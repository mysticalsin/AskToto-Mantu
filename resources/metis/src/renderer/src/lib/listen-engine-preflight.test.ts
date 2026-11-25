import { describe, expect, it, vi } from 'vitest'
import { gateStartEngine, noteAfterCapture } from './listen-engine-fallback'
import { RUNTIME_FALLBACK_NOTE } from './listen-notes'

const deps = (whisperAvailable: boolean, parakeetReady: boolean | Error) => ({
  whisperRuntimeAvailable: vi.fn(() => whisperAvailable),
  parakeetReady: vi.fn(async () => {
    if (parakeetReady instanceof Error) throw parakeetReady
    return parakeetReady
  })
})

describe('gateStartEngine preflight', () => {
  it('falls back to the on-device engine with one plain note when the selected runtime is missing and that engine is ready', async () => {
    const gate = await gateStartEngine('whisper', undefined, undefined, deps(false, true))
    expect(gate).toEqual({ ok: true, engine: 'parakeet', note: RUNTIME_FALLBACK_NOTE })
    expect(RUNTIME_FALLBACK_NOTE).not.toMatch(/[–—]/)
    expect(RUNTIME_FALLBACK_NOTE.split(/[.!?]\s/).length).toBe(1)
  })

  it('keeps the requested engine when its runtime is present, without touching the other engine', async () => {
    const d = deps(true, true)
    expect(await gateStartEngine('whisper', undefined, undefined, d)).toEqual({ ok: true, engine: 'whisper', note: null })
    expect(d.parakeetReady).not.toHaveBeenCalled()
  })

  it('stays on the requested engine when the fallback model is not ready or cannot be checked', async () => {
    expect(await gateStartEngine('whisper', undefined, undefined, deps(false, false))).toMatchObject({
      engine: 'whisper',
      note: null
    })
    expect(await gateStartEngine('whisper', undefined, undefined, deps(false, new Error('ipc down')))).toMatchObject({
      engine: 'whisper',
      note: null
    })
  })

  it('does not preflight other engines and still enforces the cloud-only gate first', async () => {
    const d = deps(false, true)
    expect(await gateStartEngine('parakeet', undefined, undefined, d)).toEqual({ ok: true, engine: 'parakeet', note: null })
    expect(d.whisperRuntimeAvailable).not.toHaveBeenCalled()
    const cloud = await gateStartEngine('whisper', { managed: true, inferenceMode: 'cloud-only' }, 'soniox', d)
    expect(cloud).toMatchObject({ ok: true, engine: 'cloud', note: null })
  })
})

describe('noteAfterCapture keeps the runtime fallback note', () => {
  it('does not wipe it when the on-device engine comes up', () => {
    expect(noteAfterCapture('parakeet', RUNTIME_FALLBACK_NOTE, null)).toBe(RUNTIME_FALLBACK_NOTE)
  })
})

import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { createOcrWatch, frameDigest, OCR_WATCH_INTERVAL_MS, type OcrWatchFrame } from './ocr-watch'

/**
 * COMPUTER-AC-21 — an unchanged frame is not read again.
 * COMPUTER-AC-22 — Private View or a closed screen gate never captures.
 * COMPUTER-AC-23 — a failed capture or read resolves to nothing and does not throw.
 */

interface Frame extends OcrWatchFrame {
  image: string
}

function harness(init?: { reader?: boolean; allowed?: boolean; privateView?: boolean }) {
  const state = {
    image: 'frame-a',
    text: 'Quarterly pipeline review notes',
    reader: init?.reader ?? true,
    allowed: init?.allowed ?? true,
    privateView: init?.privateView ?? false,
    generation: 0,
    throwCapture: false,
    throwRead: false
  }
  const capture = vi.fn(async (): Promise<Frame> => {
    if (state.throwCapture) throw new Error('Failed to get sources.')
    return { image: state.image, observation: { generation: state.generation } }
  })
  const read = vi.fn(async () => {
    if (state.throwRead) throw new Error('helper died')
    return state.text
  })
  const watch = createOcrWatch({
    capture,
    read,
    privateViewOn: () => state.privateView,
    screenAllowed: () => state.allowed,
    hasReader: () => state.reader
  })
  return { watch, state, capture, read }
}

describe('on-device OCR watch (COMPUTER-FR-24)', () => {
  it('COMPUTER-AC-21 — a second sample of the same frame does not read', async () => {
    const h = harness()
    const first = await h.watch.sample()
    expect(first.kind).toBe('fresh')
    if (first.kind === 'fresh') h.watch.remember(first.key)
    const second = await h.watch.sample()
    expect(second.kind).toBe('unchanged')
    expect(h.read).toHaveBeenCalledTimes(1)
    expect(h.capture).toHaveBeenCalledTimes(2)
  })

  it('reads again when the frame changes, and again when the observation generation changes', async () => {
    const h = harness()
    const first = await h.watch.sample()
    if (first.kind === 'fresh') h.watch.remember(first.key)
    h.state.image = 'frame-b'
    const changed = await h.watch.sample()
    expect(changed.kind).toBe('fresh')
    if (changed.kind === 'fresh') h.watch.remember(changed.key)
    h.state.generation = 1
    const revoked = await h.watch.sample()
    expect(revoked.kind).toBe('fresh')
    expect(h.read).toHaveBeenCalledTimes(3)
  })

  it('COMPUTER-AC-22 — Private View does not capture or read, and a later off sample does', async () => {
    const h = harness({ privateView: true })
    expect(await h.watch.sample()).toEqual({ kind: 'blocked' })
    expect(h.capture).not.toHaveBeenCalled()
    expect(h.read).not.toHaveBeenCalled()
    h.state.privateView = false
    expect((await h.watch.sample()).kind).toBe('fresh')
    expect(h.capture).toHaveBeenCalledTimes(1)
    expect(h.read).toHaveBeenCalledTimes(1)
  })

  it('COMPUTER-AC-22 — screen access off does not capture or read', async () => {
    const h = harness({ allowed: false })
    expect(await h.watch.sample()).toEqual({ kind: 'blocked' })
    expect(h.capture).not.toHaveBeenCalled()
    expect(h.read).not.toHaveBeenCalled()
  })

  it('does not look when this install has no on-device reader', async () => {
    const h = harness({ reader: false })
    expect(await h.watch.sample()).toEqual({ kind: 'idle' })
    expect(h.capture).not.toHaveBeenCalled()
    expect(h.read).not.toHaveBeenCalled()
  })

  it('drops a capture that finishes after Private View turns on, and does not read it', async () => {
    const h = harness()
    let gate: () => void = () => {}
    h.capture.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          gate = () => resolve({ image: 'secret-frame' })
        })
    )
    const pending = h.watch.sample()
    h.state.privateView = true
    gate()
    expect(await pending).toEqual({ kind: 'blocked' })
    expect(h.read).not.toHaveBeenCalled()
  })

  it('COMPUTER-AC-23 — a thrown capture resolves to nothing read', async () => {
    const h = harness()
    h.state.throwCapture = true
    await expect(h.watch.sample()).resolves.toEqual({
      kind: 'unread',
      message: 'Failed to get sources.',
      name: 'Error'
    })
    expect(h.read).not.toHaveBeenCalled()
  })

  it('COMPUTER-AC-23 — a thrown read resolves to a fresh frame with nothing read', async () => {
    const h = harness()
    h.state.throwRead = true
    const outcome = await h.watch.sample()
    expect(outcome.kind).toBe('fresh')
    if (outcome.kind === 'fresh') {
      expect(outcome.failed).toBe(true)
      expect(outcome.text).toBeNull()
    }
  })

  it('a sample already in flight does not start a second capture', async () => {
    const h = harness()
    let gate: () => void = () => {}
    h.capture.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          gate = () => resolve({ image: 'frame-a' })
        })
    )
    const pending = h.watch.sample()
    expect(await h.watch.sample()).toEqual({ kind: 'idle' })
    expect(h.capture).toHaveBeenCalledTimes(1)
    gate()
    expect((await pending).kind).toBe('fresh')
  })

  it('hashes the frame the same way twice and treats two pictures as different', () => {
    expect(frameDigest('frame-a')).toBe(frameDigest('frame-a'))
    expect(frameDigest('frame-a')).not.toBe(frameDigest('frame-b'))
    expect(OCR_WATCH_INTERVAL_MS).toBe(1_000)
  })

  it('does not mention a cloud vision client or a network read', () => {
    const source = readFileSync(new URL('./ocr-watch.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/\bfetch\b/)
    expect(source).not.toMatch(/https?:\/\//)
    expect(source).not.toMatch(/openai|anthropic|azure|google|cloudflare|vision provider/i)
  })
})

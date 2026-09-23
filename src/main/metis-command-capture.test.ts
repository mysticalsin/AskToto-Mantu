import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => vi.useRealTimers())

describe('explicit Métis command capture', () => {
  it('turns one bounded local PCM turn into an open-Notes proposal without executing', async () => {
    const { MetisCommandCapture } = await import('./metis-command-capture')
    const proposals: string[] = []
    const capture = new MetisCommandCapture({
      transcribe: async () => 'open notes',
      propose: (text: string) => {
        proposals.push(text)
        return true
      }
    })

    const lease = capture.begin(7)
    expect(lease.ok).toBe(true)
    if (!lease.ok) return
    const result = await capture.finish(7, lease.captureId, new Float32Array(16_000).fill(0.1))

    expect(result).toEqual({ ok: true, proposed: true })
    expect(proposals).toEqual(['open notes'])
  })

  it('rejects audio longer than an eight-second command turn before local ASR', async () => {
    const { MetisCommandCapture } = await import('./metis-command-capture')
    const transcribe = vi.fn(async () => 'open notes')
    const capture = new MetisCommandCapture({ transcribe, propose: () => true })
    const lease = capture.begin(7)
    expect(lease.ok).toBe(true)
    if (!lease.ok) return

    expect(await capture.finish(7, lease.captureId, new Float32Array(16_000 * 8 + 1).fill(0.1)))
      .toEqual({ ok: false, reason: 'invalid_audio' })
    expect(transcribe).not.toHaveBeenCalled()
  })

  it('rejects non-finite PCM before local ASR', async () => {
    const { MetisCommandCapture } = await import('./metis-command-capture')
    const transcribe = vi.fn(async () => 'open notes')
    const capture = new MetisCommandCapture({ transcribe, propose: () => true })
    const lease = capture.begin(7)
    expect(lease.ok).toBe(true)
    if (!lease.ok) return
    const samples = new Float32Array(16_000).fill(0.1)
    samples[100] = Number.NaN

    expect(await capture.finish(7, lease.captureId, samples)).toEqual({ ok: false, reason: 'invalid_audio' })
    expect(transcribe).not.toHaveBeenCalled()
  })

  it('rejects silent PCM rather than letting ASR hallucinate an action', async () => {
    const { MetisCommandCapture } = await import('./metis-command-capture')
    const transcribe = vi.fn(async () => 'open notes')
    const capture = new MetisCommandCapture({ transcribe, propose: () => true })
    const lease = capture.begin(7)
    expect(lease.ok).toBe(true)
    if (!lease.ok) return

    expect(await capture.finish(7, lease.captureId, new Float32Array(16_000)))
      .toEqual({ ok: false, reason: 'invalid_audio' })
    expect(transcribe).not.toHaveBeenCalled()
  })

  it('does not admit audio after the short main-owned capture lease expires', async () => {
    vi.useFakeTimers()
    const { MetisCommandCapture } = await import('./metis-command-capture')
    const transcribe = vi.fn(async () => 'open notes')
    const capture = new MetisCommandCapture({ transcribe, propose: () => true })
    const lease = capture.begin(7)
    expect(lease.ok).toBe(true)
    if (!lease.ok) return
    await vi.advanceTimersByTimeAsync(10_001)

    expect(await capture.finish(7, lease.captureId, new Float32Array(16_000).fill(0.1)))
      .toEqual({ ok: false, reason: 'capture_missing' })
    expect(transcribe).not.toHaveBeenCalled()
  })

  it('suppresses a late decode after the owner cancels the capture', async () => {
    const { MetisCommandCapture } = await import('./metis-command-capture')
    let resolveDecode!: (text: string) => void
    const transcribe = () => new Promise<string>((resolve) => { resolveDecode = resolve })
    const proposals: string[] = []
    const capture = new MetisCommandCapture({
      transcribe,
      propose: (text: string) => { proposals.push(text); return true }
    })
    const lease = capture.begin(7)
    expect(lease.ok).toBe(true)
    if (!lease.ok) return
    const completion = capture.finish(7, lease.captureId, new Float32Array(16_000).fill(0.1))

    expect(capture.cancel(7, lease.captureId)).toEqual({ ok: true })
    resolveDecode('open notes')
    expect(await completion).toEqual({ ok: false, reason: 'capture_cancelled' })
    expect(proposals).toEqual([])
  })

  it('refuses a second capture while local decoding is still in flight', async () => {
    const { MetisCommandCapture } = await import('./metis-command-capture')
    let resolveDecode!: (text: string) => void
    const capture = new MetisCommandCapture({
      transcribe: () => new Promise<string>((resolve) => { resolveDecode = resolve }),
      propose: () => true
    })
    const lease = capture.begin(7)
    expect(lease.ok).toBe(true)
    if (!lease.ok) return
    const completion = capture.finish(7, lease.captureId, new Float32Array(16_000).fill(0.1))

    expect(capture.begin(7)).toEqual({ ok: false, reason: 'busy' })
    resolveDecode('open notes')
    expect(await completion).toEqual({ ok: true, proposed: true })
  })

  it('bounds a stalled local decode without proposing late text or starting another native decode', async () => {
    vi.useFakeTimers()
    const { MetisCommandCapture } = await import('./metis-command-capture')
    let resolveDecode!: (text: string) => void
    const proposals: string[] = []
    const capture = new MetisCommandCapture({
      transcribe: () => new Promise<string>((resolve) => { resolveDecode = resolve }),
      propose: (text) => { proposals.push(text); return true }
    })
    const lease = capture.begin(7)
    expect(lease.ok).toBe(true)
    if (!lease.ok) return
    const completion = capture.finish(7, lease.captureId, new Float32Array(16_000).fill(0.1))

    await vi.advanceTimersByTimeAsync(15_001)
    expect(await completion).toEqual({ ok: false, reason: 'transcription_timeout' })
    expect(capture.begin(7)).toEqual({ ok: false, reason: 'busy' })
    resolveDecode('open notes')
    await vi.advanceTimersByTimeAsync(0)
    expect(proposals).toEqual([])
    expect(capture.begin(7).ok).toBe(true)
  })

  it('cancels a pending decode immediately but keeps its native decoder reserved until settled', async () => {
    vi.useFakeTimers()
    const { MetisCommandCapture } = await import('./metis-command-capture')
    let resolveDecode!: (text: string) => void
    const proposals: string[] = []
    const capture = new MetisCommandCapture({
      transcribe: () => new Promise<string>((resolve) => { resolveDecode = resolve }),
      propose: (text) => { proposals.push(text); return true }
    })
    const lease = capture.begin(7)
    expect(lease.ok).toBe(true)
    if (!lease.ok) return
    const completion = capture.finish(7, lease.captureId, new Float32Array(16_000).fill(0.1))
    let result: unknown
    void completion.then((value) => { result = value })

    expect(capture.cancel(7, lease.captureId)).toEqual({ ok: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(result).toEqual({ ok: false, reason: 'capture_cancelled' })
    expect(capture.begin(9)).toEqual({ ok: false, reason: 'busy' })

    resolveDecode('open notes')
    await vi.advanceTimersByTimeAsync(0)
    expect(proposals).toEqual([])
    expect(capture.begin(9).ok).toBe(true)
  })

  it('fails closed if proposal creation throws after a valid local transcription', async () => {
    const { MetisCommandCapture } = await import('./metis-command-capture')
    const capture = new MetisCommandCapture({
      transcribe: async () => 'open notes',
      propose: () => { throw new Error('proposal runtime unavailable') }
    })
    const lease = capture.begin(7)
    expect(lease.ok).toBe(true)
    if (!lease.ok) return

    expect(await capture.finish(7, lease.captureId, new Float32Array(16_000).fill(0.1)))
      .toEqual({ ok: false, reason: 'proposal_failed' })
  })

  it('accepts cancellation of the just-finished lease so a late Stop revokes its proposal', async () => {
    const { MetisCommandCapture } = await import('./metis-command-capture')
    const capture = new MetisCommandCapture({ transcribe: async () => 'open notes', propose: () => true })
    const lease = capture.begin(7)
    expect(lease.ok).toBe(true)
    if (!lease.ok) return
    expect(await capture.finish(7, lease.captureId, new Float32Array(16_000).fill(0.1)))
      .toEqual({ ok: true, proposed: true })

    expect(capture.cancel(7, lease.captureId)).toEqual({ ok: true })
    expect(capture.cancel(7, lease.captureId)).toEqual({ ok: false, reason: 'capture_missing' })
  })
})

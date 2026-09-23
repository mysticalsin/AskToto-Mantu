import { describe, expect, it, vi } from 'vitest'
import { MetisCommandCapture } from './metis-command-capture'

describe('command PCM IPC boundary', () => {
  it('rejects an untrusted sender before it can obtain or finish a capture', async () => {
    const { makeMetisCommandCaptureHandlers } = await import('./metis-command-capture-ipc')
    const transcribe = vi.fn(async () => 'open notes')
    const capture = new MetisCommandCapture({ transcribe, propose: () => true })
    const handlers = makeMetisCommandCaptureHandlers({
      capture,
      assertMainWindow: (event) => { if (event.sender.id !== 7) throw new Error('untrusted sender') },
      canBegin: () => null
    })

    expect(() => handlers.begin({ sender: { id: 8 } })).toThrow('untrusted sender')
    await expect(handlers.finish({ sender: { id: 8 } }, {
      captureId: 'a'.repeat(32), samples: new Float32Array(16_000).fill(0.1)
    })).rejects.toThrow('untrusted sender')
    expect(transcribe).not.toHaveBeenCalled()
  })

  it('admits only typed PCM under an explicit main-owned lease, never renderer transcript text', async () => {
    const { makeMetisCommandCaptureHandlers } = await import('./metis-command-capture-ipc')
    const transcribe = vi.fn(async () => 'open notes')
    const proposals: string[] = []
    const capture = new MetisCommandCapture({
      transcribe,
      propose: (text) => { proposals.push(text); return true }
    })
    const handlers = makeMetisCommandCaptureHandlers({
      capture,
      assertMainWindow: () => undefined,
      canBegin: () => null
    })
    const event = { sender: { id: 7 } }
    const lease = handlers.begin(event)
    expect(lease.ok).toBe(true)
    if (!lease.ok) return

    expect(await handlers.finish(event, { captureId: lease.captureId, text: 'open notes' }))
      .toEqual({ ok: false, reason: 'invalid_capture' })
    expect(transcribe).not.toHaveBeenCalled()
    expect(await handlers.finish(event, {
      captureId: lease.captureId,
      samples: new Float32Array(16_000).fill(0.1)
    })).toEqual({ ok: true, proposed: true })
    expect(proposals).toEqual(['open notes'])
  })

  it('does not arm a microphone lease during a meeting or when authorization/model is unavailable', async () => {
    const { makeMetisCommandCaptureHandlers } = await import('./metis-command-capture-ipc')
    const capture = new MetisCommandCapture({ transcribe: async () => 'open notes', propose: () => true })
    let unavailable: 'authorization_required' | 'model_unavailable' | 'meeting_in_progress' | null = 'authorization_required'
    const handlers = makeMetisCommandCaptureHandlers({
      capture,
      assertMainWindow: () => undefined,
      canBegin: () => unavailable
    })

    expect(handlers.begin({ sender: { id: 7 } })).toEqual({ ok: false, reason: 'authorization_required' })
    unavailable = 'model_unavailable'
    expect(handlers.begin({ sender: { id: 7 } })).toEqual({ ok: false, reason: 'model_unavailable' })
    unavailable = 'meeting_in_progress'
    expect(handlers.begin({ sender: { id: 7 } })).toEqual({ ok: false, reason: 'meeting_in_progress' })
  })

  it('notifies main to revoke an action when Stop arrives just after transcription proposed it', async () => {
    const { makeMetisCommandCaptureHandlers } = await import('./metis-command-capture-ipc')
    const onCancel = vi.fn()
    const capture = new MetisCommandCapture({ transcribe: async () => 'open notes', propose: () => true })
    const handlers = makeMetisCommandCaptureHandlers({ capture, assertMainWindow: () => undefined, canBegin: () => null, onCancel })
    const event = { sender: { id: 7 } }
    const lease = handlers.begin(event)
    expect(lease.ok).toBe(true)
    if (!lease.ok) return
    expect(await handlers.finish(event, { captureId: lease.captureId, samples: new Float32Array(16_000).fill(0.1) }))
      .toEqual({ ok: true, proposed: true })

    expect(handlers.cancel(event, { captureId: lease.captureId })).toEqual({ ok: true })
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('rechecks authorization before accepting PCM after the initial lease was granted', async () => {
    const { makeMetisCommandCaptureHandlers } = await import('./metis-command-capture-ipc')
    const transcribe = vi.fn(async () => 'open notes')
    const capture = new MetisCommandCapture({ transcribe, propose: () => true })
    let authorized = true
    const onCancel = vi.fn()
    const handlers = makeMetisCommandCaptureHandlers({
      capture,
      assertMainWindow: () => undefined,
      canBegin: () => authorized ? null : 'authorization_required',
      onCancel
    })
    const event = { sender: { id: 7 } }
    const lease = handlers.begin(event)
    expect(lease.ok).toBe(true)
    if (!lease.ok) return
    authorized = false

    expect(await handlers.finish(event, { captureId: lease.captureId, samples: new Float32Array(16_000).fill(0.1) }))
      .toEqual({ ok: false, reason: 'authorization_required' })
    expect(transcribe).not.toHaveBeenCalled()
    expect(onCancel).toHaveBeenCalledTimes(1)
  })
})

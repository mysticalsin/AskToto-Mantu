import { randomBytes } from 'node:crypto'
import { parseMetisCommandTranscript } from '@shared/metis-command-parse'

type CaptureDeps = {
  transcribe: (samples: Float32Array) => Promise<string>
  propose: (text: string) => boolean
}

export const COMMAND_CAPTURE_MAX_SAMPLES = 16_000 * 8
const COMMAND_CAPTURE_LEASE_MS = 10_000

export class MetisCommandCapture {
  private current: { ownerId: number; captureId: string } | null = null
  private processing: { ownerId: number; captureId: string; generation: number } | null = null
  private justFinished: { ownerId: number; captureId: string; expiresAt: number } | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private generation = 0

  constructor(private readonly deps: CaptureDeps) {}

  begin(ownerId: number): { ok: true; captureId: string } | { ok: false; reason: 'busy' } {
    if (this.processing) return { ok: false, reason: 'busy' }
    this.revoke()
    const captureId = randomBytes(16).toString('hex')
    this.current = { ownerId, captureId }
    this.timer = setTimeout(() => this.revoke(), COMMAND_CAPTURE_LEASE_MS)
    return { ok: true, captureId }
  }

  async finish(
    ownerId: number,
    captureId: string,
    samples: unknown
  ): Promise<{ ok: true; proposed: boolean } | { ok: false; reason: string }> {
    if (!this.current || this.current.ownerId !== ownerId || this.current.captureId !== captureId) {
      return { ok: false, reason: 'capture_missing' }
    }
    const generation = this.generation
    this.current = null
    this.clearTimer()
    if (!(samples instanceof Float32Array) || samples.length === 0 || samples.length > COMMAND_CAPTURE_MAX_SAMPLES) {
      return { ok: false, reason: 'invalid_audio' }
    }
    let energy = 0
    for (const sample of samples) {
      if (!Number.isFinite(sample)) return { ok: false, reason: 'invalid_audio' }
      energy += sample * sample
    }
    if (Math.sqrt(energy / samples.length) < 0.003) return { ok: false, reason: 'invalid_audio' }
    this.processing = { ownerId, captureId, generation }
    let text: string
    try {
      text = await this.deps.transcribe(samples)
    } catch {
      if (this.processing?.generation === generation) this.processing = null
      return { ok: false, reason: 'transcription_failed' }
    }
    if (generation !== this.generation) return { ok: false, reason: 'capture_cancelled' }
    this.processing = null
    // The renderer may press Stop after proposal creation but before its finish reply arrives.
    // Keep only this short one-shot identity so that Stop can still revoke the proposal.
    this.justFinished = { ownerId, captureId, expiresAt: Date.now() + COMMAND_CAPTURE_LEASE_MS }
    const parsed = parseMetisCommandTranscript(text)
    if (parsed.negation || parsed.ambiguous || parsed.candidates.length !== 1 || parsed.candidates[0].request.id !== 'desktop.open_notes') {
      return { ok: true, proposed: false }
    }
    try {
      return { ok: true, proposed: this.deps.propose(text) }
    } catch {
      return { ok: false, reason: 'proposal_failed' }
    }
  }

  cancel(ownerId: number, captureId: string): { ok: true } | { ok: false; reason: string } {
    const owned = (this.current?.ownerId === ownerId && this.current.captureId === captureId) ||
      (this.processing?.ownerId === ownerId && this.processing.captureId === captureId) ||
      (this.justFinished?.ownerId === ownerId && this.justFinished.captureId === captureId && Date.now() < this.justFinished.expiresAt)
    if (!owned) return { ok: false, reason: 'capture_missing' }
    this.revoke()
    return { ok: true }
  }

  revoke(): void {
    this.generation++
    this.current = null
    this.processing = null
    this.justFinished = null
    this.clearTimer()
  }

  private clearTimer(): void {
    if (!this.timer) return
    clearTimeout(this.timer)
    this.timer = null
  }
}

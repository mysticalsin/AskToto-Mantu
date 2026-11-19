/** A single Parakeet window should not take longer than 5 s to transcribe; the native engines get one more second. */
const NATIVE_STOP_DRAIN_NO_PROGRESS_MS = 6000
// Stop-only operational bound, aligned with main/whisper-import.ts's host request timeout. This is not a
// decode-performance promise or proof that a worker is hung; it only keeps shutdown finite when sealed
// outstanding work has made no progress for a prolonged period.
const WHISPER_STOP_DRAIN_NO_PROGRESS_MS = 180_000

/** How long Stop waits for queued audio to make progress before it gives up on what is left. */
export function stopDrainNoProgressMs(i: { engine: string; engineUnavailable: boolean }): number {
  return i.engine === 'parakeet' || i.engine === 'apple'
    ? NATIVE_STOP_DRAIN_NO_PROGRESS_MS
    : WHISPER_STOP_DRAIN_NO_PROGRESS_MS
}

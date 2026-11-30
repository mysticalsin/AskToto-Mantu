export const WHISPER_RUNTIME_MISSING_MSG = 'The optional Whisper runtime is not configured for this package.'

/**
 * Posts the Whisper `init` message and reports a failure instead of throwing.
 *
 * A missing Whisper runtime throws from the worker constructor. That rejection used to escape the
 * unawaited capture start and reach the crash reporter while Listen stayed on. The caller fails the
 * start once and does not construct the worker again.
 *
 * Returns null when the message was posted, otherwise the user-facing failure message.
 */
export function startWhisperInit(
  ensureWorker: () => Pick<Worker, 'postMessage'>,
  quality: string,
  bundled: boolean,
  language: string
): string | null {
  try {
    ensureWorker().postMessage({ type: 'init', quality, bundled, language, resetFollow: true })
    return null
  } catch (error) {
    return error instanceof Error && error.message ? error.message : WHISPER_RUNTIME_MISSING_MSG
  }
}

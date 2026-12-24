// G12: the timed cancel and the suggestion clocks live with the registry they release. Counts and
// latencies only; see infra/observability/responsiveness-recorder.ts.
export { askTiming } from './infra/observability/responsiveness-recorder'

/** Abort handle of one in-flight ask, keyed by the renderer's ask id. */
export type AskStreamRegistry = Map<string, { abort: () => void }>

/** Said in place of an answer that a sign-out ended. */
export const SIGNED_OUT_ANSWER = 'This stopped because you signed out.'

/**
 * Abort every in-flight ask and empty the registry. Used wherever the owner of those answers goes away:
 * the window is replaced, the app shuts down, or the session is cleared. At a session boundary this is the
 * only way a running answer stops, because askCancel is itself auth-gated (AUDIT-10): without it a provider
 * request keeps streaming, and billing, after sign-out. One handle that throws must not keep the rest alive.
 *
 * An aborted provider says nothing more. A window that lives on is told through `ended`; without it an answer, or
 * the summary a meeting is still waiting for, would look as if it were being written until the next start.
 */
export function abortAllAskStreams(streams: AskStreamRegistry, ended?: (id: string) => void): void {
  for (const [id, stream] of streams) {
    try {
      stream.abort()
    } catch {
      /* best-effort: keep tearing the others down */
    }
    try {
      ended?.(id)
    } catch {
      /* the window is gone: nobody is waiting there */
    }
  }
  streams.clear()
}

/** The renderer's answer id for a feedback rating: a non-blank string of at most 128 characters, else
 *  undefined so the rating falls back to the last ask instead of recording junk. */
export function boundedAnswerAskId(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw.trim().length > 0 && raw.length <= 128 ? raw : undefined
}

import { TimeoutError } from './with-timeout'

export const TIMEOUT_COPY =
  "Mantu Intelligence couldn't load your data in time. Check that your meetings folder is available, then try again."

/** Plain-language error for the screen. The technical message is logged by the caller, never shown. */
export function friendlyLoadError(err: Error): Error {
  if (err instanceof TimeoutError) return new Error(TIMEOUT_COPY)
  // Electron wraps a rejected IPC call as "Error invoking remote method 'brain:read': Error: <reason>"; the reason is
  // already plain language, the wrapper is plumbing.
  const wrapped = /^Error invoking remote method '[^']+': (?:Error: )?([\s\S]+)$/.exec(err.message)
  return wrapped?.[1] ? new Error(wrapped[1]) : err
}

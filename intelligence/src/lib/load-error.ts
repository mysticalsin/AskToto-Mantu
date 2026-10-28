import { TimeoutError } from './with-timeout'

export const TIMEOUT_COPY =
  "Mantu Intelligence couldn't load your data in time. Check that your meetings folder is available, then try again."

/** Plain-language error for the screen. The technical message is logged by the caller, never shown. */
export function friendlyLoadError(err: Error): Error {
  return err instanceof TimeoutError ? new Error(TIMEOUT_COPY) : err
}

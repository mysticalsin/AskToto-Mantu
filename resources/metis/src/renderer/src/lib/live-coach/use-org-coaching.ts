/**
 * Whether the organisation has turned coaching off. The policy bridge (`brain:governanceStatus`) is exposed to the
 * Intelligence window only, not to the overlay, so the overlay cannot read it yet and the coach stays available.
 * The coach IPC added in a later round carries the answer; this hook is where it will be read.
 */
export function useOrgCoachingOff(): boolean {
  return false
}

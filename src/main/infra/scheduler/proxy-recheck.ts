/** How often the system is asked for its proxy again: a laptop moves between the office proxy and a home network. */
const PROXY_RECHECK_MS = 30_000

/** Runs `check` now and then on the period, without keeping the process alive. */
export function runProxyRecheck(check: () => void): void {
  check()
  setInterval(check, PROXY_RECHECK_MS).unref?.()
}

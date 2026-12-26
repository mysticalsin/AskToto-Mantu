import { useEffect, useRef } from 'react'

/** Away for longer than this, regaining focus re-checks any parked provider. */
export const RECHECK_AFTER_MS = 5 * 60 * 1000

export function shouldRecheckOnFocus(lastAt: number, now: number): boolean {
  return now - lastAt > RECHECK_AFTER_MS
}

/** On app focus after 5+ minutes, ask main for its zero-token session check (never a model turn). It lifts a park
 *  the check itself made, or one whose login identity changed; the next settings poll shows the result. */
export function useLimitRecheckOnFocus(): void {
  const lastAt = useRef(Date.now())
  useEffect(() => {
    const onFocus = (): void => {
      const now = Date.now()
      if (!shouldRecheckOnFocus(lastAt.current, now)) return
      lastAt.current = now
      void window.toto.cliVerifySessions().catch(() => undefined)
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])
}

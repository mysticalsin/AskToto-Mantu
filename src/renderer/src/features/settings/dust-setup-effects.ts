/**
 * dust-setup-effects.ts — the background effects of the Dust setup card: the RFC 8628 device-code poll
 * while the browser consent step is open, and the automatic workspace pick.
 */
import { useEffect, type Dispatch, type SetStateAction } from 'react'
import { autoPickDustWorkspace } from '../dust-signin/dust-sign-in-flow'

/** 'starting' is the device-code mint. 'waiting' polls dustLoginPoll until the browser consent finishes. */
export type DustOAuthPhase = 'idle' | 'starting' | 'waiting' | 'picking' | 'finishing' | 'error'

export type DustOAuthState = {
  phase: DustOAuthPhase
  userCode: string | null
  verificationUri: string | null
  intervalSec: number
  expiresAt: number
  workspaces: Array<{ sId: string; name: string; role?: string }> | null
  error: string | null
}

export const DUST_OAUTH_IDLE: DustOAuthState = {
  phase: 'idle',
  userCode: null,
  verificationUri: null,
  intervalSec: 5,
  expiresAt: 0,
  workspaces: null,
  error: null
}

/**
 * Poll at the server-given cadence while waiting for the user to finish the browser step. RFC 8628:
 * 'pending' keeps the same interval, 'slow_down' adds 5s, anything else ends the loop.
 * Also tells main when the card stops showing 'starting', so a begin still in flight opens nothing.
 */
export function useDustOAuthPolling(oauth: DustOAuthState, setOauth: Dispatch<SetStateAction<DustOAuthState>>): void {
  // Main's begin is wanted only while the card shows 'starting'. When the phase moves on for any reason (another
  // action took over, the card unmounted, or the begin itself returned) main is told, and a begin still minting its
  // code returns without opening the consent page. After a begin that already returned there is nothing to drop.
  useEffect(() => {
    if (oauth.phase !== 'starting') return
    return () => void window.toto.dustLoginCancel()
  }, [oauth.phase])
  useEffect(() => {
    if (oauth.phase !== 'waiting') return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout>
    const tick = async (intervalSec: number): Promise<void> => {
      if (cancelled) return
      if (Date.now() > oauth.expiresAt) {
        setOauth((o) => (o.phase === 'waiting' ? { ...o, phase: 'error', error: 'Sign-in expired. Try again.' } : o))
        return
      }
      const r = await window.toto.dustLoginPoll()
      if (cancelled) return
      if (r.status === 'pending') {
        timer = setTimeout(() => void tick(intervalSec), intervalSec * 1000)
      } else if (r.status === 'slow_down') {
        timer = setTimeout(() => void tick(intervalSec), (intervalSec + 5) * 1000)
      } else if (r.status === 'ok') {
        setOauth((o) => (o.phase === 'waiting' ? { ...o, phase: 'picking', workspaces: r.workspaces ?? [] } : o))
      } else {
        setOauth((o) =>
          o.phase === 'waiting' ? { ...o, phase: 'error', error: r.error || 'Dust sign-in failed.' } : o
        )
      }
    }
    timer = setTimeout(() => void tick(oauth.intervalSec), oauth.intervalSec * 1000)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
    // Re-armed only when the phase enters 'waiting' — not on every render. (The device code that used to
    // key this lives in main now and never reaches the renderer.)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [oauth.phase])
}

/** The saved or policy workspace, or the only one, is used without asking; several with no match still show the picker. */
export function useAutoPickDustWorkspace(
  oauth: DustOAuthState,
  preferredId: string,
  pick: (sId: string) => Promise<void>
): void {
  const auto = oauth.phase === 'picking' ? autoPickDustWorkspace(oauth.workspaces ?? [], preferredId) : null
  useEffect(() => void (auto && pick(auto.sId)), [auto?.sId]) // eslint-disable-line react-hooks/exhaustive-deps
}

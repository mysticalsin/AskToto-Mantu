import { useCallback, useEffect, useRef, useState } from 'react'
import type { CallTypeListResult } from '../../../src/shared/call-type-catalog'

/**
 * The call-type calls of the Mantu Intelligence bridge. Declared here (not in brainAdapter's global)
 * so the bridge the host app's preload exposes can grow without touching the data adapter. Both are absent in
 * standalone/dev mode, where the views say so instead of showing stale numbers.
 */
export interface CallTypeBridge {
  getCallTypes?: () => Promise<CallTypeListResult>
  setCallType?: (
    file: string,
    callType: string
  ) => Promise<{ ok: true; changed: boolean; deferred?: boolean } | { ok: false; error: string }>
}

export const bridge = (): CallTypeBridge | undefined =>
  typeof window === 'undefined' ? undefined : (window.intelligence as unknown as CallTypeBridge | undefined)

export const canSetCallType = (): boolean => typeof bridge()?.setCallType === 'function'

/** Sets a call type; returns the user-facing error, or null on success. `note` is set when the update waits for a provider. */
export async function setCallType(file: string, callType: string): Promise<{ error: string | null; note?: string }> {
  const fn = bridge()?.setCallType
  if (!fn) return { error: 'Changing a call type works inside Métis.' }
  try {
    const r = await fn(file, callType)
    if (r.ok === false) return { error: r.error }
    return r.deferred ? { error: null, note: 'Saved. It will update when your AI provider is ready.' } : { error: null }
  } catch {
    return { error: 'Could not change the call type.' }
  }
}

/** Every meeting's call type, re-read on demand. Empty outside Métis. */
export function useCallTypes(): { map: CallTypeListResult; refresh: () => Promise<void>; loaded: boolean } {
  const [map, setMap] = useState<CallTypeListResult>({})
  const [loaded, setLoaded] = useState(false)
  const inFlightRef = useRef(false)
  const lastJsonRef = useRef<string | null>(null)
  const refresh = useCallback(async () => {
    const fn = bridge()?.getCallTypes
    if (!fn) return setLoaded(true)
    if (inFlightRef.current) return
    inFlightRef.current = true
    try {
      const next = await fn()
      let serialized: string | null = null
      try {
        serialized = JSON.stringify(next)
      } catch {
        serialized = null
      }
      if (serialized === null || serialized !== lastJsonRef.current) {
        lastJsonRef.current = serialized
        setMap(next)
      }
    } catch {
      /* keep the last list */
    } finally {
      inFlightRef.current = false
    }
    setLoaded(true)
  }, [])
  useEffect(() => {
    void refresh()
    if (!bridge()?.getCallTypes) return
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void refresh()
      }
    }
    const iv = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void refresh()
    }, 8000)
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange)
    }
    return () => {
      clearInterval(iv)
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
      }
    }
  }, [refresh])
  return { map, refresh, loaded }
}

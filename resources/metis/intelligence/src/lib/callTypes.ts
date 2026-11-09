import { useCallback, useEffect, useState } from 'react'
import type { CallTypeListResult } from '../../../src/shared/call-type-catalog'
import type { RecruitingModel } from '../../../src/shared/recruiting-model'

/**
 * The call-type and recruiting calls of the Mantu Intelligence bridge. Declared here (not in brainAdapter's global)
 * so the bridge the host app's preload exposes can grow without touching the data adapter. All three are absent in
 * standalone/dev mode, where the views say so instead of showing stale numbers.
 */
export interface CallTypeBridge {
  getCallTypes?: () => Promise<CallTypeListResult>
  setCallType?: (
    file: string,
    callType: string
  ) => Promise<{ ok: true; changed: boolean; deferred?: boolean } | { ok: false; error: string }>
  getRecruiting?: () => Promise<RecruitingModel>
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
  const refresh = useCallback(async () => {
    const fn = bridge()?.getCallTypes
    if (!fn) return setLoaded(true)
    try {
      setMap(await fn())
    } catch {
      /* keep the last list */
    }
    setLoaded(true)
  }, [])
  useEffect(() => {
    void refresh()
    const iv = setInterval(() => void refresh(), 8000)
    return () => clearInterval(iv)
  }, [refresh])
  return { map, refresh, loaded }
}

/** The recruiting context (candidates, roles, interviewer coaching). `null` until read; `unavailable` outside Métis. */
export function useRecruiting(): { model: RecruitingModel | null; unavailable: boolean; error: string | null; refresh: () => Promise<void> } {
  const [model, setModel] = useState<RecruitingModel | null>(null)
  const [error, setError] = useState<string | null>(null)
  const unavailable = typeof bridge()?.getRecruiting !== 'function'
  const refresh = useCallback(async () => {
    const fn = bridge()?.getRecruiting
    if (!fn) return
    try {
      setModel(await fn())
      setError(null)
    } catch {
      setError('Could not read the recruiting context. Try again in a moment.')
    }
  }, [])
  useEffect(() => {
    void refresh()
  }, [refresh])
  return { model, unavailable, error, refresh }
}

import { useCallback, useEffect, useState } from 'react'
import type {
  GovernanceStatusView,
  SecondPassStartView,
  SecondPassStatusView
} from '../../../src/shared/brain-governance-ipc'

/**
 * The governance calls of the Mantu Intelligence bridge (S4): what the organisation's policy allows, and the
 * "Analyse past calls" run. Declared here so the bridge the host app exposes can grow without touching the data adapter.
 * All three are absent in standalone/dev mode, where the views simply do not offer the action.
 */
export interface GovernanceBridge {
  getGovernance?: () => Promise<GovernanceStatusView>
  getSecondPassStatus?: () => Promise<SecondPassStatusView | null>
  startSecondPass?: () => Promise<SecondPassStartView>
}

const bridge = (): GovernanceBridge | undefined =>
  typeof window === 'undefined' ? undefined : (window.intelligence as unknown as GovernanceBridge | undefined)

export const canAnalysePast = (): boolean => typeof bridge()?.startSecondPass === 'function'

const POLL_MS = 2000

/** Policy and second-pass progress. Polls only while a run is going. `unavailable` outside Métis. */
export function useSecondPass(): {
  status: SecondPassStatusView | null
  governance: GovernanceStatusView | null
  unavailable: boolean
  message: string | null
  /** The start was asked for and not answered yet: the count of open calls is read first. */
  starting: boolean
  start: () => Promise<void>
} {
  const [status, setStatus] = useState<SecondPassStatusView | null>(null)
  const [governance, setGovernance] = useState<GovernanceStatusView | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const unavailable = !canAnalysePast()

  const refresh = useCallback(async () => {
    const b = bridge()
    if (!b?.getSecondPassStatus) return
    const keepLast = (): void => {}
    // Apart: the count reads every stored call, and the policy neither waits for it nor fails with it.
    await Promise.all([
      b.getSecondPassStatus().then(setStatus, keepLast),
      b.getGovernance?.().then(setGovernance, keepLast)
    ])
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])
  const running = status?.running === true
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => void refresh(), POLL_MS)
    return () => clearInterval(t)
  }, [running, refresh])

  const start = useCallback(async () => {
    const b = bridge()
    if (!b?.startSecondPass) return
    setMessage(null)
    setStarting(true)
    try {
      const r = await b.startSecondPass()
      if ('reason' in r) setMessage(START_REFUSED[r.reason])
    } catch {
      setMessage('Could not start the analysis.')
    }
    await refresh()
    setStarting(false)
  }, [refresh])

  return { status, governance, unavailable, message, starting, start }
}

const START_REFUSED: Record<Extract<SecondPassStartView, { started: false }>['reason'], string> = {
  running: 'The analysis is already running.',
  'policy-off': 'Your organisation has switched the opportunity analysis off.',
  'no-provider': 'Connect an AI provider first, then try again.',
  'nothing-to-do': 'Every call is already analysed.',
  'signed-out': 'Sign in with your Mantu account first.'
}

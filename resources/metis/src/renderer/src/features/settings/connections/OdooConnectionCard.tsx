import { useEffect, useRef, useState } from 'react'
import type { JSX } from 'react'
import type { OdooPublicStatus } from '@shared/odoo-mcp'
import {
  OdooConnectionView,
  type OdooConnectionDraft,
  type OdooConnectionPhase
} from './OdooConnectionView'

const EMPTY: OdooConnectionDraft = { baseUrl: '', database: '', login: '', credential: '' }

type TestResult = { ok: true; uid: number } | { ok: false; error?: { message?: string } }
type ConnectResult = { ok: true; status: OdooPublicStatus } | { ok: false; error?: { message?: string } }
type DisconnectResult = { ok: true; status: OdooPublicStatus } | { ok: false; error?: { message?: string } }

export interface OdooConnectionActionsDeps {
  getDraft: () => OdooConnectionDraft
  setDraft: (next: OdooConnectionDraft) => void
  getPhase: () => OdooConnectionPhase
  setPhase: (phase: OdooConnectionPhase) => void
  setStatus: (status: OdooPublicStatus) => void
  api: {
    test: (input: OdooConnectionDraft) => Promise<TestResult>
    connect: (input: OdooConnectionDraft) => Promise<ConnectResult>
    disconnect: () => Promise<DisconnectResult>
  }
}

function sameDraft(left: OdooConnectionDraft, right: OdooConnectionDraft): boolean {
  return (
    left.baseUrl === right.baseUrl &&
    left.database === right.database &&
    left.login === right.login &&
    left.credential === right.credential
  )
}

function messageOf(error: { message?: string } | undefined): string {
  return error?.message || 'Could not reach Odoo.'
}

/** Test and Connect capture the draft from the click. A later edit drops a stale test result. */
export function createOdooConnectionActions(deps: OdooConnectionActionsDeps) {
  return {
    onDraft(next: OdooConnectionDraft): void {
      deps.setDraft(next)
      const phase = deps.getPhase().phase
      if (phase === 'error' || phase === 'tested' || phase === 'testing') {
        deps.setPhase({ phase: 'idle', message: null })
      }
    },
    onTest(): void {
      const snapshot = { ...deps.getDraft() }
      deps.setPhase({ phase: 'testing', message: null })
      void deps.api.test(snapshot).then((result) => {
        if (!sameDraft(deps.getDraft(), snapshot) || deps.getPhase().phase !== 'testing') return
        if (result.ok) deps.setPhase({ phase: 'tested', message: 'Credential accepted.' })
        else deps.setPhase({ phase: 'error', message: messageOf(result.error) })
      })
    },
    onConnect(): void {
      const snapshot = { ...deps.getDraft() }
      deps.setPhase({ phase: 'connecting', message: null })
      void deps.api.connect(snapshot).then((result) => {
        if (result.ok && result.status.connected) {
          deps.setStatus(result.status)
          deps.setDraft(EMPTY)
          deps.setPhase({ phase: 'idle', message: null })
          return
        }
        if (!result.ok) deps.setPhase({ phase: 'error', message: messageOf(result.error) })
      })
    },
    onDisconnect(): void {
      void deps.api.disconnect().then((result) => {
        if (result.ok) deps.setStatus(result.status)
        else deps.setPhase({ phase: 'error', message: messageOf(result.error) })
      })
    }
  }
}

/** Settings > Connections row. Credentials go to main; this card never writes them into status text. */
export function OdooConnectionCard(): JSX.Element {
  const [status, setStatus] = useState<OdooPublicStatus>({ connected: false })
  const [draft, setDraftState] = useState<OdooConnectionDraft>(EMPTY)
  const [phase, setPhaseState] = useState<OdooConnectionPhase>({ phase: 'idle', message: null })
  const draftRef = useRef(draft)
  const phaseRef = useRef(phase)
  const actions = createOdooConnectionActions({
    getDraft: () => draftRef.current,
    setDraft: (next) => {
      draftRef.current = next
      setDraftState(next)
    },
    getPhase: () => phaseRef.current,
    setPhase: (next) => {
      phaseRef.current = next
      setPhaseState(next)
    },
    setStatus,
    api: window.toto.odooMcp
  })

  useEffect(() => {
    let cancelled = false
    void window.toto.odooMcp.status().then((result) => {
      if (!cancelled && result.ok) setStatus(result.status)
    })
    return () => {
      cancelled = true
    }
  }, [])

  return (
    <OdooConnectionView
      status={status}
      phase={phase}
      draft={draft}
      onDraft={actions.onDraft}
      onTest={actions.onTest}
      onConnect={actions.onConnect}
      onDisconnect={actions.onDisconnect}
    />
  )
}

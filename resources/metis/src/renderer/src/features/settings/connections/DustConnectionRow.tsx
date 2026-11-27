import { useRef, useState } from 'react'
import type { JSX } from 'react'
import type { DustAgent, PublicSettings } from '@shared/ipc'
import { useConfirm } from '../../../ui/confirm-context'
import { useDustSignIn } from '../../dust-signin/use-dust-sign-in'
import { dustAgentsOutcome, listDustAgentsSafe } from '../dust-setup-calls'
import { DustConnectionView } from './DustConnectionView'
import { dustConnectionFacts, dustConnectionStatus } from './dust-connection-status'
import { signOutDust } from './dust-sign-out'

/** Dust beside the other connections: one sign-in, status, agent, and sign-out. */
export function DustConnectionRow({
  settings,
  patch,
  clearKey,
  refresh
}: {
  settings: PublicSettings
  patch: (next: Partial<PublicSettings>) => Promise<unknown> | void
  clearKey: (provider: 'dust') => Promise<void>
  refresh: () => Promise<unknown> | void
}): JSX.Element {
  const flow = useDustSignIn({ settings, patch, refresh })
  const confirm = useConfirm()
  const [signOutError, setSignOutError] = useState<string | null>(null)
  const [agents, setAgents] = useState<DustAgent[] | null>(null)
  const [agentsError, setAgentsError] = useState<string | null>(null)
  const seenWs = useRef<string | null>(null)
  const loadGen = useRef(0)
  const facts = dustConnectionFacts(settings)
  const status = dustConnectionStatus(facts)
  const canList = status.kind === 'connected' || status.kind === 'needs-agent'
  const workspaceId = facts.workspaceId.trim()
  if (!canList) seenWs.current = null
  else if (seenWs.current !== workspaceId) {
    seenWs.current = workspaceId
    const gen = ++loadGen.current
    void listDustAgentsSafe().then((result) => {
      if (loadGen.current !== gen) return
      const outcome = dustAgentsOutcome(result)
      setAgents(outcome.agents)
      setAgentsError(outcome.error)
    })
  }
  return DustConnectionView({
    status,
    phase: flow.state,
    agents,
    agentsLoading: canList && agents === null && !agentsError,
    agentsError,
    agentId: facts.agentId.trim(),
    agentsLocked: settings.managedKeys.includes('providerModels'),
    signOutError,
    onSignIn: () => void flow.start(),
    onCancel: () => flow.cancel(),
    onChoose: (workspace) => void flow.choose(workspace),
    onSignOut: () => {
      void signOutDust({
        settings,
        patch,
        clearKey,
        confirm,
        onAccepted: () => {
          loadGen.current += 1
        }
      }).then((result) => {
        if (!result.cancelled) {
          flow.cancel()
          void window.toto.dustLoginCancel()
        }
        if (result.ok) {
          setAgents(null)
          setAgentsError(null)
          void Promise.resolve(refresh()).catch(() => {})
        } else if (!result.cancelled) {
          seenWs.current = null
        }
        setSignOutError(result.ok || result.cancelled ? null : result.error)
      })
    },
    onAgent: (id) => {
      const agentId = id.trim()
      if (!agentId) return
      void patch({ providerModels: { ...settings.providerModels, dust: agentId } })
    }
  })
}

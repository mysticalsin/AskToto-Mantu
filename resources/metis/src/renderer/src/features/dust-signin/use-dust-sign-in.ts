import { useEffect, useRef, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { DustSignInFlow, type DustSignInState, type DustWorkspace } from './dust-sign-in-flow'

/** React binding of the one Dust sign-in flow. Main keeps the device code and the tokens. */
export function useDustSignIn(opts: {
  settings: PublicSettings | null | undefined
  patch: (next: Partial<PublicSettings>) => Promise<unknown> | void
  refresh: () => Promise<unknown> | void
}): {
  state: DustSignInState
  start: () => Promise<void>
  cancel: () => void
  choose: (workspace: DustWorkspace) => Promise<void>
} {
  const [state, setState] = useState<DustSignInState>({ phase: 'idle' })
  const setStateRef = useRef(setState)
  setStateRef.current = setState
  const latest = useRef(opts)
  latest.current = opts
  const flowRef = useRef<DustSignInFlow | null>(null)
  if (flowRef.current === null) {
    const created = new DustSignInFlow({
      begin: () => window.toto.dustLoginBegin(),
      poll: () => window.toto.dustLoginPoll(),
      pick: (id) => window.toto.dustLoginPickWorkspace(id),
      installCli: () => window.toto.dustInstallCli(),
      useDust: async () => {
        const current = latest.current
        const settings = current.settings
        if (!settings) {
          await current.refresh()
          return
        }
        const list = settings.allowedProviders
        if (list && !list.includes('dust')) {
          await current.refresh()
          return
        }
        const locked = settings.managedKeys?.includes('provider') ?? false
        if (!locked && settings.provider !== 'dust') await current.patch({ provider: 'dust' })
        await current.refresh()
      },
      preferredWorkspaceId: () => latest.current.settings?.dustWorkspaceId ?? '',
      now: () => Date.now(),
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    })
    created.subscribe((next) => setStateRef.current(next))
    flowRef.current = created
  }
  useEffect(() => {
    const active = flowRef.current
    return () => {
      active?.cancel()
      void window.toto.dustLoginCancel()
    }
  }, [])
  const flow = flowRef.current as DustSignInFlow
  return {
    state,
    start: () => flow.start(),
    cancel: () => {
      flow.cancel()
      void window.toto.dustLoginCancel()
    },
    choose: (workspace) => flow.choose(workspace)
  }
}

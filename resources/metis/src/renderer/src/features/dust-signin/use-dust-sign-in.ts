import { useEffect, useMemo, useRef, useState } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { DustSignInFlow, type DustSignInState } from './dust-sign-in-flow'

/** React binding of DustSignInFlow over window.toto (main keeps the device code and tokens). */
export function useDustSignIn(opts: {
  settings: PublicSettings | null | undefined
  /** Settings patch from useSettings. */
  patch: (p: Partial<PublicSettings>) => Promise<unknown> | void
  /** Re-reads settings from main. */
  refresh: () => Promise<unknown> | void
}): { state: DustSignInState; flow: DustSignInFlow } {
  // The flow lives for the whole mount; it reads the latest settings and callbacks through this ref.
  const latest = useRef(opts)
  latest.current = opts
  const flow = useMemo(
    () =>
      new DustSignInFlow({
        begin: () => window.toto.dustLoginBegin(),
        poll: () => window.toto.dustLoginPoll() as Promise<{ status: string; error?: string }>,
        pick: (id) => window.toto.dustLoginPickWorkspace(id),
        installCli: () => window.toto.dustInstallCli(),
        useDust: async () => {
          const { settings, patch, refresh } = latest.current
          const locked = settings?.managedKeys?.includes('provider') ?? false
          if (!locked && settings?.provider !== 'dust') await patch({ provider: 'dust' })
          else await refresh()
        },
        preferredWorkspaceId: () => latest.current.settings?.dustWorkspaceId ?? '',
        now: () => Date.now(),
        wait: (ms) => new Promise((r) => setTimeout(r, ms))
      }),
    []
  )
  const [state, setState] = useState<DustSignInState>(flow.current)
  useEffect(() => {
    const off = flow.subscribe(setState)
    return () => {
      off()
      flow.cancel()
    }
  }, [flow])
  return { state, flow }
}

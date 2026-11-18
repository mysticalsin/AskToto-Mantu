import type { IpcMain } from 'electron'
import { createCoachAnalyzeFn, type CoachCallDeps } from '../features/live-coach/coach-call'
import { registerLiveCoachIpc } from '../ipc/live-coach-ipc'
import type { AuthorizeSender } from '../ipc/sender-auth'

export interface LiveCoachWiringDeps {
  ipcMain: Pick<IpcMain, 'handle'>
  authorizeSender: AuthorizeSender
  requireAuth(): boolean
  /** Resolved on every check: the provider seam reads live settings and keys. */
  providerDeps(): CoachCallDeps
  /** The organisation's coaching switch (the same source as `coaching` in the governance status). */
  coachingAllowed(): boolean
  /** True only when the policy is readable and turns coaching off; the renderer hides the coach then. */
  coachingOff(): boolean
}

/**
 * Registers the live coach model check behind the shared sender authorizer. Hangs off `createOwnerSessionWiring`, so
 * index.ts gains no lines. The provider seam is the one live translation uses.
 */
export function bootstrapLiveCoach(deps: LiveCoachWiringDeps): void {
  registerLiveCoachIpc({
    ipcMain: deps.ipcMain,
    authorizeSender: deps.authorizeSender,
    requireAuth: deps.requireAuth,
    analyze: (request, signal) => createCoachAnalyzeFn(deps.providerDeps())(request, signal),
    coachingAllowed: deps.coachingAllowed,
    coachingOff: deps.coachingOff
  })
}

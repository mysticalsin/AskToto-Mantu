/**
 * dust-setup-calls.ts — small pure pieces of the Dust setup card's IPC handling, kept out of DustSetup.tsx:
 * a list call that never rejects, and the native sign-in start.
 */
import { type DustAgent, type DustAgentsResponse, type PublicSettings } from '@shared/ipc'
import { DUST_EMPTY_AGENTS_ERROR } from '@shared/dust-validate'
import type { ProviderId } from '@shared/providers'
import { friendlyDustSignInError } from '../dust-signin/dust-sign-in-flow'
import { pickReadyProvider } from './provider-readiness'
import { DUST_OAUTH_IDLE, type DustOAuthState } from './dust-setup-effects'

export const DUST_LOAD_AGENTS_ERROR = 'Could not load your agents. Check the key + workspace, then retry.'

/** `dustListAgents` that never rejects: a dropped IPC reads as a failed load, so `loading` always settles. */
export const listDustAgentsSafe = (): Promise<DustAgentsResponse> =>
  window.toto.dustListAgents().catch(() => ({ ok: false, error: DUST_LOAD_AGENTS_ERROR }))

/**
 * Step 1 of the native sign-in: mint a device code and return the state to show ('waiting' with the code,
 * or 'error'). The device code never reaches the renderer. Main keeps it and polls with its own copy.
 * `live` says whether the card still wants this sign-in; a dropped start returns idle without asking main
 * to open the consent page.
 */
export async function beginDustSignIn(live: () => boolean): Promise<DustOAuthState> {
  const failed = (error: string): DustOAuthState => ({ ...DUST_OAUTH_IDLE, phase: 'error', error })
  try {
    if (!live()) return DUST_OAUTH_IDLE
    const r = await window.toto.dustLoginBegin()
    if (!r.ok || !r.userCode)
      return failed(r.error ? friendlyDustSignInError(r.error) : 'Could not start Dust sign-in.')
    return {
      phase: 'waiting',
      userCode: r.userCode,
      verificationUri: r.verificationUri ?? null,
      intervalSec: r.intervalSec || 5,
      expiresAt: Date.now() + (r.expiresInSec || 300) * 1000,
      workspaces: null,
      error: null
    }
  } catch {
    // A rejected IPC lands in the error state instead of leaving the card on "starting".
    return failed('Could not start Dust sign-in. Try again.')
  }
}

/** What a list answer means for the card: an empty or failed list is an error, never a loaded picker. */
export function dustAgentsOutcome(r: DustAgentsResponse): { agents: DustAgent[] | null; error: string | null } {
  if (r.ok && r.agents && r.agents.length > 0) return { agents: r.agents, error: null }
  return {
    agents: r.ok && r.agents ? r.agents : null,
    error: r.error || (r.ok ? DUST_EMPTY_AGENTS_ERROR : DUST_LOAD_AGENTS_ERROR)
  }
}

/** The provider to switch to when Dust's key is removed while Dust is the active provider. */
export function dustRemoveFallbackProvider(settings: PublicSettings): ProviderId {
  return pickReadyProvider(
    'dust',
    settings.hasKeys,
    settings.cliConnected ?? {},
    settings.dustWorkspaceId,
    settings.providerModels,
    settings.allowedProviders
  )
}

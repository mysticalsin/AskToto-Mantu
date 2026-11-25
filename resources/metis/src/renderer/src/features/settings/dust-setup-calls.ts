/**
 * dust-setup-calls.ts — small pure pieces of the Dust setup card's IPC handling, kept out of DustSetup.tsx: a list
 * call that never rejects, and the card message for each way importing the local Dust CLI session can fail.
 */
import {
  DUST_BASE_AGENT_ID,
  type DustAgent,
  type DustAgentsResponse,
  type DustCliImport,
  type PublicSettings
} from '@shared/ipc'
import { DUST_EMPTY_AGENTS_ERROR } from '@shared/dust-validate'
import type { ProviderId } from '@shared/providers'
import { pickReadyProvider } from './provider-readiness'
import { DUST_CREDENTIAL_STORE } from './credential-store'
import { DUST_OAUTH_IDLE, type DustOAuthState } from './dust-setup-effects'

export const DUST_LOAD_AGENTS_ERROR = 'Could not load your agents. Check the key + workspace, then retry.'

/** `dustListAgents` that never rejects: a dropped IPC reads as a failed load, so `loading` always settles. */
export const listDustAgentsSafe = (): Promise<DustAgentsResponse> =>
  window.toto.dustListAgents().catch(() => ({ ok: false, error: DUST_LOAD_AGENTS_ERROR }))

/**
 * Step 1 of the native sign-in: start the managed Dust CLI install in the background, mint a device code, and
 * return the state to show ('waiting' with the code, or 'error'). The device code deliberately never reaches the renderer — main keeps it
 * and polls with its own copy (see the dustLoginBegin handler); the user code is what the screen needs. `live`
 * says whether the card still wants this sign-in once the install is done; a dropped start returns idle without
 * asking main to open the consent page.
 */
export async function beginDustSignIn(live: () => boolean): Promise<DustOAuthState> {
  const failed = (error: string): DustOAuthState => ({ ...DUST_OAUTH_IDLE, phase: 'error', error })
  try {
    // The managed CLI (Spotlight Ref only) installs in the background; sign-in never waits on it or fails with it.
    void window.toto.dustInstallCli().catch(() => {})
    if (!live()) return DUST_OAUTH_IDLE
    const r = await window.toto.dustLoginBegin()
    if (!r.ok || !r.userCode) return failed(r.error || 'Could not start Dust sign-in.')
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

/**
 * The settings patch after a CLI session import made Dust active. If the session belongs to a DIFFERENT workspace
 * than before, a previously-picked base/thinking agent sId is meaningless there, so both go back to the defaults
 * instead of carrying a foreign workspace's agent across.
 */
export function dustImportPatch(
  settings: PublicSettings,
  workspaceId: string | undefined
): { wsChanged: boolean; patch: Partial<PublicSettings> } {
  const wsChanged = !!settings.dustWorkspaceId && !!workspaceId && settings.dustWorkspaceId !== workspaceId
  if (!wsChanged) return { wsChanged, patch: { provider: 'dust' } }
  const providerModelsThinking = { ...settings.providerModelsThinking }
  delete providerModelsThinking.dust
  const providerModels = { ...settings.providerModels, dust: DUST_BASE_AGENT_ID }
  return { wsChanged, patch: { provider: 'dust', providerModels, providerModelsThinking } }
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

/** The card state for a failed CLI session import. */
export function dustImportFailureState(r: DustCliImport): { busy: false; ok: false; msg: string } {
  // Blocked Keychain read, not a missing session — ask to allow access, same as the mount-time live
  // check (decideDustLiveCheck), instead of misdirecting into a needless re-login.
  if (r.accessDenied) {
    return {
      busy: false,
      ok: false,
      msg: r.error || `Allow Métis to access your Dust CLI session in ${DUST_CREDENTIAL_STORE}, then try again.`
    }
  }
  if (r.incomplete) {
    // `dust login`'s browser OAuth step finished but its separate interactive terminal
    // workspace-picker step never did — point back at that terminal instead of retrying blind.
    return {
      busy: false,
      ok: false,
      msg: 'Almost there. Finish picking your workspace in the terminal from `dust login` (arrow keys, then Enter). Then click Import again.'
    }
  }
  return {
    busy: false,
    ok: false,
    msg:
      r.error || 'No Dust CLI session found. Run `dust login` in a terminal first, or use the automatic sign-in above.'
  }
}

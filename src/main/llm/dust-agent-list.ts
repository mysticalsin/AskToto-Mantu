import { DUST_EMPTY_AGENTS_ERROR } from '@shared/dust-validate'
import type { DustAgent, DustAgentsResponse, Settings } from '@shared/ipc'
import { PROVIDERS } from '@shared/providers'
import { createDustApi, scrubDustLogText } from './dust-client'

/** Views merged for the agent picker and the Spotlight Ref gate. `list` is the user-pickable set;
 *  `all` / `workspace` / `published` include managed agents that `view:list` can omit (Spotlight Ref
 *  `GOr913Zr5V` is one). Without a `view` string @dust-tt/client 1.2.6 sends no query param and Dust
 *  returns a restricted/empty set. */
const DUST_AGENT_LIST_VIEWS = ['all', 'workspace', 'published', 'list'] as const

type DustAgentRaw = {
  sId?: string
  name?: string
  description?: string
  status?: string
  model?: { providerId?: string; modelId?: string }
}

function mapActiveDustAgents(raw: DustAgentRaw[]): DustAgent[] {
  return raw
    .filter((a) => a && a.sId && (a.status === undefined || a.status === 'active'))
    .map((a) => ({
      sId: a.sId as string,
      name: a.name || (a.sId as string),
      description: a.description || '',
      modelProviderId: a.model?.providerId,
      modelId: a.model?.modelId
    }))
}

/** Live Dust agent list for a specific key (testApiKey may pass an unsaved paste). */
export async function fetchDustAgentList(apiKey: string, settings: Settings): Promise<DustAgentsResponse> {
  if (!apiKey) return { ok: false, error: 'Paste and Save your Dust API key first.' }
  if (!settings.dustWorkspaceId) return { ok: false, error: 'Add your Dust workspace ID first.' }
  try {
    const api = createDustApi({
      baseURL: settings.dustBaseUrl || PROVIDERS.dust.baseUrl,
      workspaceId: settings.dustWorkspaceId,
      apiKey
    })
    const results = await Promise.all(DUST_AGENT_LIST_VIEWS.map((view) => api.getAgentConfigurations({ view })))
    const bySid = new Map<string, DustAgent>()
    let lastError: string | null = null
    let anyOk = false
    for (const r of results) {
      if (r.isErr()) {
        lastError = scrubDustLogText(r.error.message, apiKey)
        continue
      }
      anyOk = true
      for (const agent of mapActiveDustAgents(r.value as DustAgentRaw[])) {
        if (!bySid.has(agent.sId)) bySid.set(agent.sId, agent)
      }
    }
    if (!anyOk) return { ok: false, error: lastError || 'Could not load your Dust agents.' }
    const agents = [...bySid.values()].sort((x, y) => x.name.localeCompare(y.name))
    if (agents.length === 0) return { ok: false, error: DUST_EMPTY_AGENTS_ERROR }
    return { ok: true, agents }
  } catch (e) {
    return { ok: false, error: scrubDustLogText(e instanceof Error ? e.message : String(e), apiKey) }
  }
}

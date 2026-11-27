export interface DustConnectionFacts {
  hasKey: boolean
  workspaceId: string
  agentId: string
  allowed: boolean
}

export type DustConnectionStatus =
  | { kind: 'off' }
  | { kind: 'needs-agent' }
  | { kind: 'connected'; workspaceId: string; agentId: string }
  | { kind: 'blocked'; message: string }

const BLOCKED = 'Your organisation does not allow Dust. An admin has to allow it before you can sign in.'

export function dustConnectionStatus(facts: DustConnectionFacts): DustConnectionStatus {
  if (!facts.allowed) return { kind: 'blocked', message: BLOCKED }
  const workspaceId = facts.workspaceId.trim()
  const agentId = facts.agentId.trim()
  if (!facts.hasKey || !workspaceId) return { kind: 'off' }
  if (!agentId) return { kind: 'needs-agent' }
  return { kind: 'connected', workspaceId, agentId }
}

export function dustConnectionFacts(settings: {
  hasKeys: Readonly<Record<string, boolean>>
  dustWorkspaceId: string
  providerModels: Readonly<Record<string, string | undefined>>
  allowedProviders?: readonly string[] | null
}): DustConnectionFacts {
  const list = settings.allowedProviders
  return {
    hasKey: !!settings.hasKeys.dust,
    workspaceId: settings.dustWorkspaceId,
    agentId: settings.providerModels.dust ?? '',
    allowed: !list || list.includes('dust')
  }
}

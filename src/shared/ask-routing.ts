/**
 * OPERATOR.md Ask routing law (Tony 8:03 / 10:14pm).
 *
 * 1. Connected + working Claude CLI or Codex CLI is first for every user question.
 * 2. Operator-hosted API keys only after quota or rate limit from that CLI.
 * 3. Dust is retrieval only. Never a general-chat row.
 * 4. Both CLIs: last-clicked is primary, the other is next, then Operator keys.
 * 5. CLI kind stays `cli`. Tokens stay on the seat. Not vault rows.
 * 6. Seats never store raw LLM keys. Heartbeat fundedProviders are IDs only.
 */
import { PROVIDERS, PROVIDER_IDS, isDustReady, type ProviderId } from './providers'


/**
 * The CLIs Ask can run, in pick order: Claude Code, Codex, Gemini CLI. (Cursor agent has no reliable stdin one-shot,
 * so it is detect-only.)
 */
export const CLI_PROVIDER_IDS = ['claude-cli', 'codex-cli', 'gemini-cli'] as const
export type CliProviderId = (typeof CLI_PROVIDER_IDS)[number]

/** Provider IDs Operator may host. IDs only — never a raw key, CLI token, Dust, or local. */
export const OPERATOR_HOSTED_PROVIDER_IDS = [
  'anthropic',
  'openai',
  'nvidia',
  'deepseek',
  'minimax',
  'kimi',
  'openrouter',
  'groq',
  'mistral',
  'grok',
  'gemini'
] as const

export type OperatorHostedProviderId = (typeof OPERATOR_HOSTED_PROVIDER_IDS)[number]

export const DUST_RETRIEVAL_ONLY = true

export type AskRouteTier = 'cli' | 'operator' | 'fail'

export type AskRoute = {
  provider: string
  tier: AskRouteTier
}

export function isCliProviderId(id: string): id is CliProviderId {
  return (CLI_PROVIDER_IDS as readonly string[]).includes(id)
}

export function isDustChatForbidden(provider: string, pinnedDust: boolean): boolean {
  return provider === 'dust' && !pinnedDust
}

/** IDs heartbeat may advertise as Operator-hosted. Never CLI tokens, Dust or local. */
export function isOperatorHostedProviderId(id: string): id is OperatorHostedProviderId {
  return (OPERATOR_HOSTED_PROVIDER_IDS as readonly string[]).includes(id)
}

export function filterFundedProviders(ids: Iterable<string>): string[] {
  return [...new Set([...ids].filter((id) => typeof id === 'string' && isOperatorHostedProviderId(id)))]
}

/** Working CLIs in last-clicked order. Disconnected or allowlist-blocked CLIs are omitted. */
export function workingCliOrder(input: {
  cliConnected: Record<string, boolean | undefined>
  lastClickedCli?: string | null
  allowed?: string[] | null
}): CliProviderId[] {
  const working = CLI_PROVIDER_IDS.filter((id) => {
    if (!input.cliConnected[id]) return false
    if (input.allowed && !input.allowed.includes(id)) return false
    return true
  })
  if (working.length <= 1) return working
  const last = input.lastClickedCli
  if (last && isCliProviderId(last) && working.includes(last)) {
    return [last, ...working.filter((id) => id !== last)]
  }
  return working
}

export function pickWorkingCliPrimary(input: {
  cliConnected: Record<string, boolean | undefined>
  lastClickedCli?: string | null
  allowed?: string[] | null
}): CliProviderId | undefined {
  return workingCliOrder(input)[0]
}

export function nextLastClickedCli(
  last: string | null | undefined,
  retired: string,
  connected: Record<string, boolean | undefined>
): CliProviderId | null {
  return (
    pickWorkingCliPrimary({
      cliConnected: { ...connected, [retired]: false },
      lastClickedCli: last === retired ? null : last
    }) ?? null
  )
}

/**
 * Next route for a user question.
 * `exhausted` is only quota / rate-limit (429, spent Pro or Max, Codex usage cap).
 * Transport blips and credential-reject are not exhaustion.
 */
export function nextAskRoute(input: {
  cliConnected: Record<string, boolean | undefined>
  lastClickedCli?: string | null
  allowed?: string[] | null
  exhausted?: Iterable<string>
  fundedProviders?: string[]
}): AskRoute {
  const exhausted = new Set(input.exhausted ?? [])
  for (const cli of workingCliOrder(input)) {
    if (!exhausted.has(cli)) return { provider: cli, tier: 'cli' }
  }
  const funded = filterFundedProviders(input.fundedProviders ?? [])
  const allowedFunded = input.allowed ? funded.filter((p) => input.allowed!.includes(p)) : funded
  if (allowedFunded[0]) return { provider: allowedFunded[0], tier: 'operator' }
  return { provider: '', tier: 'fail' }
}

/**
 * The provider of a profile that never chose one: a connected CLI, then a stored API key, then Dust. Undefined
 * when nothing is ready. The on-device model is not named here: Ask already floors to it after every other route.
 */
export function firstReadyProvider(input: {
  cliConnected: Record<string, boolean | undefined>
  lastClickedCli?: string | null
  allowed?: string[] | null
  hasKey: (id: ProviderId) => boolean
  customBaseUrl: string
  dustWorkspaceId: string
  providerModels: Partial<Record<string, string>>
}): ProviderId | undefined {
  const cli = nextAskRoute(input)
  if (cli.tier === 'cli') return cli.provider as ProviderId
  const usable = (id: ProviderId): boolean => (!input.allowed || input.allowed.includes(id)) && input.hasKey(id)
  const keyed = PROVIDER_IDS.find((id) => {
    const { kind } = PROVIDERS[id]
    if (kind === 'cli' || kind === 'local' || kind === 'dust' || !usable(id)) return false
    return id !== 'custom' || (/^https:\/\//i.test(input.customBaseUrl) && !!input.providerModels.custom)
  })
  if (keyed) return keyed
  return usable('dust') && isDustReady({ dust: true }, input.dustWorkspaceId, input.providerModels) ? 'dust' : undefined
}

/** Shown instead of a provider-specific error when the person has connected nothing at all. */
export const CONNECT_AI_NOTICE = 'Connect an AI: sign in to an AI CLI, add an API key, or set up Dust in Settings → AI.'

/** No saved provider key and no connected CLI. The cloud speech token is not an answer provider. */
export function nothingConnected(s: {
  hasKeys?: Partial<Record<string, boolean>>
  cliConnected?: Partial<Record<string, boolean>>
}): boolean {
  return !PROVIDER_IDS.some((id) => s.hasKeys?.[id] || s.cliConnected?.[id])
}

export function dustIsGeneralChat(): false {
  return false
}

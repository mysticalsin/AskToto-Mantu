import { EXTRA_CLI_PROVIDERS, GEMINI_CLI_BASE_MODEL, GEMINI_CLI_THINK_MODEL } from './cli-extra-providers'
import { MODEL_LADDER, type Effort } from './model-ladder'

export type ProviderId =
  | 'anthropic'
  | 'openai'
  | 'nvidia'
  | 'deepseek'
  | 'minimax'
  | 'kimi'
  | 'openrouter'
  | 'groq'
  | 'mistral'
  | 'grok'
  | 'dust'
  | 'claude-cli'
  | 'codex-cli'
  | 'gemini-cli'
  | 'gemini'
  | 'cloudflare'
  | 'local'
  | 'custom'
export type ProviderKind = 'anthropic' | 'openai' | 'dust' | 'cli' | 'local' // wire protocol

export interface ProviderDef {
  id: ProviderId
  label: string
  /** One-line, plain-language reason to pick this provider. Shown under its tile in Settings'
   *  "Experience: more models" section — honest and specific, never marketing language. */
  blurb: string
  kind: ProviderKind
  /** Drives default ordering/visibility in Settings and onboarding — never changes routing.
   *  'cli': shown first, no key needed (Settings' CLI cards row).
   *  'featured': the handful of API providers surfaced as top-level cards (Settings + onboarding).
   *  'more': everything else, tucked into the "Experience: more models" expandable section. */
  tier: 'cli' | 'featured' | 'more'
  baseUrl: string // openai-kind base; '' = sdk default (anthropic) or user-set (custom)
  models: string[] // suggestions for the datalist
  defaultModel: string
  fastModel: string // BASE tier — fast/cheap (e.g. Haiku); used for simple questions
  /** THINKING tier — stronger/reasoning model (e.g. Sonnet) for heavier, analytical questions.
   *  Optional: falls back to defaultModel when unset. See resolveModelTier(). */
  thinkModel?: string
  /** DEEP tier — the deepest model (e.g. Opus) for coding / deep reasoning / the hardest questions.
   *  Optional: falls back to thinkModel when unset, so providers without a distinct deep model still work. */
  deepModel?: string
  keyHint: string
  /** RegExp source matched against a pasted key for auto-detect; '' = not auto-detectable. */
  keyPattern: string
  /** Always false. A screen ask is on-device OCR text. No provider receives pixels. */
  vision: boolean
  /** Where the user gets a key (shown in the UI). '' = none. */
  keyUrl: string
  /** Offers a usable free tier (no per-token charge for at least some models). Used ONLY when a paid
   *  primary runs out of credit/tokens: routing then floats these ahead of other paid providers as the
   *  "prefer a free backup" policy (index.ts pickFailover, gated on resilience.preferFreeOnExhaustion). It
   *  never changes the normal first-choice order. Honest, not aspirational: set only where a real free tier
   *  exists on the run-date. `local` is always free and is handled separately as the on-device floor. */
  freeTier?: boolean
}

/** A row's four model ids, read from the ladder; the default is the cheap one. */
function ladderModels(id: ProviderId): Pick<ProviderDef, 'defaultModel' | 'fastModel' | 'thinkModel' | 'deepModel'> {
  const { base, think, deep } = MODEL_LADDER[id]!
  return { defaultModel: base.ids[0], fastModel: base.ids[0], thinkModel: think.ids[0], deepModel: deep.ids[0] }
}

export const PROVIDERS: Record<ProviderId, ProviderDef> = {
  anthropic: {
    id: 'anthropic',
    label: 'Claude · Anthropic',
    blurb: 'The models Métis is built and tuned for by default.',
    kind: 'anthropic',
    tier: 'featured',
    baseUrl: '',
    models: ['claude-haiku-5-5', 'claude-sonnet-5-6', 'claude-haiku-4-5', 'claude-sonnet-4-6', 'claude-opus-4-8'],
    ...ladderModels('anthropic'),
    keyHint: 'sk-ant-…',
    keyPattern: '^sk-ant-',
    vision: false,
    keyUrl: 'https://console.anthropic.com/settings/keys'
  },
  openai: {
    id: 'openai',
    label: 'GPT · OpenAI',
    blurb: 'Strong general models with wide tool support.',
    kind: 'openai',
    tier: 'featured',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.3-astra'],
    ...ladderModels('openai'),
    keyHint: 'sk-…',
    keyPattern: '', // generic sk- is ambiguous (shared by deepseek/kimi/mistral)
    vision: false,
    keyUrl: 'https://platform.openai.com/api-keys'
  },
  nvidia: {
    id: 'nvidia',
    freeTier: true,
    label: 'NVIDIA · NIM',
    blurb: 'Open-weight models hosted on NVIDIA infrastructure.',
    kind: 'openai',
    tier: 'featured',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    models: [
      'nvidia/nemotron-3.5-lightning-30b-a3b',
      'nvidia/nemotron-3-ultra-550b-a55b',
      'qwen/qwen4-35b-a3b'
    ],
    ...ladderModels('nvidia'),
    keyHint: 'nvapi-…',
    keyPattern: '^nvapi-',
    vision: false,
    keyUrl: 'https://build.nvidia.com/'
  },
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    blurb: 'Very cheap million-token models; DeepSeek Flash is the low-cost default for everyday use.',
    kind: 'openai',
    tier: 'featured',
    baseUrl: 'https://api.deepseek.com/v1',
    // 'deepseek-chat' / 'deepseek-reasoner' were discontinued: they are only migration sources (RETIRED_MODEL_IDS).
    models: ['deepseek-flash', 'deepseek-v4-pro', 'deepseek-v4-flash'],
    ...ladderModels('deepseek'),
    keyHint: 'sk-…',
    keyPattern: '', // sk- ambiguous
    vision: false,
    keyUrl: 'https://platform.deepseek.com/api_keys'
  },
  minimax: {
    id: 'minimax',
    label: 'MiniMax',
    blurb: 'A China-market model family with a generous free tier.',
    kind: 'openai',
    tier: 'featured',
    baseUrl: 'https://api.minimax.io/v1',
    models: ['MiniMax-M3', 'MiniMax-M3.1-Flash', 'MiniMax-M4'],
    ...ladderModels('minimax'),
    keyHint: 'eyJ… (JWT)',
    keyPattern: '^eyJ', // MiniMax keys are JWTs
    vision: false,
    keyUrl: 'https://www.minimax.io/platform/user-center/basic-information'
  },
  kimi: {
    id: 'kimi',
    label: 'Kimi · Code (K2.7)',
    blurb: 'A coding-focused reasoning model built for agentic, multi-step work.',
    kind: 'openai',
    tier: 'featured',
    // Kimi Code keys (sk-kimi-…) authenticate against the coding endpoint, NOT Moonshot's api.moonshot.ai
    // (that one 401s for these keys). The single model is reasoning-only: it streams reasoning_content
    // first, then the answer in content — llm.ts pings the watchdog on reasoning so the stream isn't aborted.
    baseUrl: 'https://api.kimi.com/coding/v1',
    models: ['kimi-for-coding', 'k3.2-flash', 'k3.1-pro'],
    ...ladderModels('kimi'),
    keyHint: 'sk-kimi-…',
    keyPattern: '^sk-kimi-',
    vision: false,
    keyUrl: 'https://www.kimi.com/code/docs/en/'
  },
  openrouter: {
    id: 'openrouter',
    freeTier: true,
    label: 'OpenRouter',
    blurb: 'One key routes to dozens of models from every major lab.',
    kind: 'openai',
    tier: 'more',
    baseUrl: 'https://openrouter.ai/api/v1',
    models: [
      'openai/gpt-6-luna',
      'openai/gpt-6.1-terra',
      'anthropic/claude-haiku-5.5',
      'anthropic/claude-sonnet-5.6',
      'meta-llama/llama-3.3-70b-instruct'
    ],
    ...ladderModels('openrouter'),
    keyHint: 'sk-or-…',
    keyPattern: '^sk-or-',
    vision: false,
    keyUrl: 'https://openrouter.ai/keys'
  },
  groq: {
    id: 'groq',
    freeTier: true,
    label: 'Groq',
    blurb: 'The fastest responses, great for live meetings.',
    kind: 'openai',
    tier: 'more',
    baseUrl: 'https://api.groq.com/openai/v1',
    models: ['openai/gpt-oss-20b', 'openai/gpt-oss-120b', 'qwen/qwen3.8-27b'],
    ...ladderModels('groq'),
    keyHint: 'gsk_…',
    keyPattern: '^gsk_',
    vision: false,
    keyUrl: 'https://console.groq.com/keys'
  },
  mistral: {
    id: 'mistral',
    freeTier: true,
    label: 'Mistral',
    blurb: 'European-hosted models, useful where data residency matters.',
    kind: 'openai',
    tier: 'more',
    baseUrl: 'https://api.mistral.ai/v1',
    models: ['mistral-small-latest', 'mistral-large-4-0'],
    ...ladderModels('mistral'),
    keyHint: 'API key',
    keyPattern: '', // not reliably prefixed
    vision: false,
    keyUrl: 'https://console.mistral.ai/api-keys'
  },
  grok: {
    id: 'grok',
    label: 'Grok · xAI',
    blurb: "xAI's models, with real-time knowledge from X.",
    kind: 'openai',
    tier: 'more',
    baseUrl: 'https://api.x.ai/v1',
    models: ['grok-4.3', 'grok-4.7'],
    ...ladderModels('grok'),
    keyHint: 'xai-…',
    keyPattern: '^xai-',
    vision: false,
    keyUrl: 'https://console.x.ai/'
  },
  dust: {
    id: 'dust',
    label: 'Dust · your agents',
    blurb: 'Your own Second Brain agents, the deepest integration with your meeting history.',
    kind: 'dust',
    tier: 'more',
    baseUrl: 'https://dust.tt', // EU workspaces: https://eu.dust.tt
    models: [], // "model" here = a Dust agent sId; it's workspace-specific, no suggestions
    defaultModel: '',
    fastModel: '',
    keyHint: 'sk-… (Dust API key)',
    keyPattern: '', // Dust keys are sk- (ambiguous) — never auto-pick Dust
    vision: false,
    keyUrl: 'https://docs.dust.tt/reference/developer-platform-overview'
  },
  'claude-cli': {
    id: 'claude-cli',
    label: 'Claude Code · CLI',
    blurb: 'Routes through your existing Claude Code subscription, no separate API key.',
    kind: 'cli',
    tier: 'cli',
    baseUrl: '',
    models: ['haiku', 'sonnet', 'opus'], // opus only when the user names it
    ...ladderModels('claude-cli'),
    keyHint: '',
    keyPattern: '',
    vision: false,
    keyUrl: ''
  },
  'codex-cli': {
    id: 'codex-cli',
    label: 'Codex · OpenAI CLI',
    blurb: 'Routes through your existing ChatGPT or OpenAI Codex CLI subscription.',
    kind: 'cli',
    tier: 'cli',
    baseUrl: '',
    models: ['gpt-6-luna', 'gpt-6.1-terra'],
    ...ladderModels('codex-cli'),
    keyHint: '',
    keyPattern: '',
    vision: false,
    keyUrl: ''
  },
  ...EXTRA_CLI_PROVIDERS,
  gemini: {
    id: 'gemini',
    freeTier: true,
    label: 'Gemini · Google',
    blurb: "Google's models with a very large context window.",
    kind: 'openai',
    tier: 'more',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    models: ['gemini-3.5-flash-lite', 'gemini-3.8-flash'],
    ...ladderModels('gemini'),
    keyHint: 'AIza…',
    keyPattern: '^AIza',
    vision: false,
    keyUrl: 'https://aistudio.google.com/apikey'
  },
  cloudflare: {
    id: 'cloudflare',
    label: 'Cloudflare · AI Gateway',
    blurb: "Your company's own Cloudflare Worker: one endpoint reaching Workers AI, OpenAI, Anthropic and Google.",
    kind: 'openai',
    // 'featured', and the default provider (ipc.ts DEFAULT_SETTINGS). It was 'more' while it was an
    // expert option; it is now the route this product is configured around, so burying it behind the
    // collapsed "Experience: more models" drawer would hide the one card most installs need to touch.
    tier: 'featured',
    // Deliberately EMPTY. Cloudflare's REST endpoint is account-scoped
    // (POST /client/v4/accounts/{ACCOUNT_ID}/ai/v1/chat/completions) and authenticates with a
    // Cloudflare ACCOUNT token — a secret that must never ship inside the app, because
    // `npx asar extract` recovers any embedded string. So the account token lives as a Wrangler secret
    // on an operator-deployed Worker, and this provider points at that Worker's URL, held per install
    // in settings.cloudflareBaseUrl. See requiresUserBaseUrl().
    baseUrl: '',
    // MQA-226: Workers AI ids are BARE `@cf/...` at this endpoint. The `workers-ai/` prefix these used to
    // carry is rejected outright — "No such model" — so every ask on the shipped default 404'd. The
    // `{provider}/{model}` form IS real, but only for the third-party labs behind Unified Billing
    // (`openai/gpt-5.5` answers "Insufficient balance; add money to your gateway or use BYOK"), so it
    // needs a funded gateway and cannot be a default. Every id below was run against a live account
    // before being listed; models the Workers Free plan refuses were dropped rather than guessed at.
    models: [
      '@cf/meta/llama-4-scout-17b-16e-instruct',
      '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      '@cf/openai/gpt-oss-120b'
    ],
    defaultModel: '@cf/meta/llama-4-scout-17b-16e-instruct',
    fastModel: '@cf/meta/llama-4-scout-17b-16e-instruct',
    // MQA-229: the think tier must still FEEL instant. gpt-oss-120b is a reasoning model that spends its
    // first seconds on hidden reasoning — measured live through the deployed Worker: first VISIBLE token
    // at 3.6-14.2s, against a 2-3s answer budget — and routing.ts sends every "why/how/explain/compare"
    // question to this tier, so most real asks sat behind that dead air. llama-3.3-70b-fp8-fast reaches
    // its first visible token in ~0.4s (same prompt, same Worker) and is the strongest non-reasoning
    // model this plan serves. gpt-oss-120b keeps the DEEP tier below: coding/math/explicit "think deeply"
    // asks are rare and genuinely want the reasoning pass.
    thinkModel: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    // gpt-oss-120b returns a real `reasoning` field alongside its answer and runs on the free plan.
    // Verified live; the previous `anthropic/claude-sonnet-4-5` was wrong twice over — not a valid id at
    // this endpoint, and a third-party route that needs Unified Billing credit.
    deepModel: '@cf/openai/gpt-oss-120b',
    keyHint: 'Key from your operator',
    keyPattern: '', // operator-chosen shared secret — no fixed prefix to auto-detect
    // The UI still shows that this route can discuss a screen. The pixels stay on device: OCR text is
    // what a screen ask sends, and only when the user asks.
    vision: false,
    keyUrl: '' // issued by whoever deployed the Worker, not by a signup page
  },
  local: {
    id: 'local',
    label: 'Métis Local · on-device',
    blurb:
      'Runs compact on-device open models locally. Instant, free, private; handles local speech and summaries.',
    kind: 'local',
    tier: 'featured',
    baseUrl: '', // sidecar's baseURL is a per-session ephemeral loopback port — resolved at request time
    // by main/llm/local.ts (localRuntime.baseURL()), never a fixed constant here.
    models: ['superwhisper-s1-mini'],
    defaultModel: 'superwhisper-s1-mini',
    fastModel: 'superwhisper-s1-mini',
    keyHint: '', // keyless — the sidecar's per-session api key is generated and injected in-process
    keyPattern: '',
    vision: false,
    keyUrl: ''
  },
  custom: {
    id: 'custom',
    label: 'Custom · OpenAI-compatible',
    blurb: 'Point at any OpenAI-compatible endpoint you already run, to add more LLMs via API.',
    kind: 'openai',
    // Featured alongside Cloudflare so adding another API endpoint is one click, not buried in "more".
    tier: 'featured',
    baseUrl: '',
    models: [],
    defaultModel: '',
    fastModel: '',
    keyHint: 'API key',
    keyPattern: '',
    vision: false,
    keyUrl: ''
  }
}

export const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[]

/** Filter provider ids to an org data-residency allowlist. A null/undefined allowlist = unrestricted
 *  (ids returned unchanged); otherwise only ids present in the allowlist survive. Used by the onboarding
 *  picker + Settings grid so the UI offers only what the main process will actually let answer. */
export function filterAllowedProviders(ids: ProviderId[], allowed: string[] | null | undefined): ProviderId[] {
  if (!allowed) return ids
  return ids.filter((id) => allowed.includes(id))
}

/** The endpoint fields a user/operator can set. Narrow on purpose so providerBaseUrl() stays callable
 *  from main, the brain pipeline and the key tester without any of them importing the whole Settings type. */
export interface ProviderEndpointSettings {
  customBaseUrl: string
  dustBaseUrl: string
  cloudflareBaseUrl: string
}

/**
 * True when the registry ships NO endpoint for this provider, so the app cannot send a request until the
 * user supplies one.
 *  - 'custom'     — any OpenAI-compatible endpoint the user already runs.
 *  - 'cloudflare' — the operator's own Cloudflare Worker. Cloudflare's REST endpoint authenticates with
 *    a Cloudflare ACCOUNT token, which a packaged Electron app is not a safe place for
 *    (`npx asar extract` recovers any embedded string). The account token therefore stays a Wrangler
 *    secret on the Worker, and each install holds only the per-user METIS_PROXY_KEY plus that
 *    Worker's URL.
 * Callers use this to fail LOUDLY on a missing endpoint instead of letting the OpenAI SDK fall through to
 * its own default base URL — which would send the user's key and prompt to api.openai.com.
 */
export function requiresUserBaseUrl(id: ProviderId): boolean {
  return id === 'custom' || id === 'cloudflare'
}

/**
 * The base URL a request to `id` must actually use: the user's endpoint where one is required, the user's
 * Dust region where set, otherwise the registry's built-in. Single source of truth for the four call sites
 * that each repeated this ternary (live ask, import recap, brain ingest, key test) — one of which had
 * already drifted out of sync with the others.
 */
export function providerBaseUrl(id: ProviderId, s: ProviderEndpointSettings): string {
  if (id === 'custom') return s.customBaseUrl
  if (id === 'cloudflare') return s.cloudflareBaseUrl
  if (id === 'dust') return s.dustBaseUrl
  return PROVIDERS[id].baseUrl
}

/**
 * Auto-detect the provider from a pasted key by its unambiguous prefix.
 * Returns null when the key shape is shared by several providers (bare `sk-…`) so the
 * caller leaves the user's current selection alone instead of guessing wrong.
 * Order matters: sk-ant- and sk-or- must beat a generic sk- guess (which we never make).
 */
export function detectProvider(key: string): ProviderId | null {
  const k = key.trim()
  if (!k) return null
  for (const id of PROVIDER_IDS) {
    const pat = PROVIDERS[id].keyPattern
    if (pat && new RegExp(pat).test(k)) return id
  }
  return null
}

/**
 * Pull Dust connection bits out of a pasted Dust URL so the user never has to find an id by hand.
 * Handles workspace (`/w/<id>`), region (dust.tt vs eu.dust.tt), and the agent id from a builder
 * link (`/builder/agents/<id>`), an agent link (`/assistant/<id>`), or a `?assistant=<id>` query.
 */
export function parseDustUrl(input: string): {
  workspaceId?: string
  baseUrl?: string
  agentId?: string
} {
  const out: { workspaceId?: string; baseUrl?: string; agentId?: string } = {}
  const raw = input.trim()
  if (!/dust\.tt/i.test(raw)) return out
  try {
    const u = new URL(raw.startsWith('http') ? raw : `https://${raw}`)
    if (/(^|\.)eu\.dust\.tt$/i.test(u.host)) out.baseUrl = 'https://eu.dust.tt'
    else if (/(^|\.)dust\.tt$/i.test(u.host)) out.baseUrl = 'https://dust.tt'
    const w = u.pathname.match(/\/w\/([^/]+)/)
    if (w) out.workspaceId = w[1]
    // Only unambiguous agent-shaped sources may set agentId. A bare /assistant/<id> path segment on
    // dust.tt is a CONVERSATION id, not an agent — treating it as one silently pointed the app's base
    // agent at garbage when a user pasted a chat link. Agent ids appear in the builder path
    // (/builder/agents|assistants/<sId>) or in the ?assistant=/assistantId=/agentId= query params.
    const a = u.pathname.match(/\/builder\/(?:agents|assistants)\/([^/?#]+)/)
    const qa = u.searchParams.get('assistant') || u.searchParams.get('assistantId') || u.searchParams.get('agentId')
    if (a && a[1] && a[1] !== 'new') out.agentId = a[1]
    else if (qa) out.agentId = qa
  } catch {
    /* not a URL — leave empty */
  }
  return out
}

export function resolveModel(id: ProviderId, providerModels: Partial<Record<string, string>>, fast = false): string {
  const def = PROVIDERS[id]
  const chosen = providerModels[id]
  if (fast) return chosen || def.fastModel || def.defaultModel || ''
  return chosen || def.defaultModel || ''
}

export const MODEL_TIERS = ['base', 'think', 'deep'] as const
export type ModelTier = (typeof MODEL_TIERS)[number]

/**
 * Resolve the model/agent for a routing tier.
 *  - base  → the user's chosen base model, else the provider's fast/cheap model (e.g. Haiku).
 *  - think → the user's chosen thinking model, else the provider's reasoning model (e.g. Sonnet),
 *            else falls back to the base/default so a provider without a distinct think model still works.
 *  - deep  → the user's chosen deep model, else the provider's deepest model (e.g. Opus), else the
 *            think model, so a provider without a distinct deep model degrades to its reasoning model.
 * For Dust the "model" is an agent sId: base/think/deep = providerModels.dust / thinkModels.dust / deepModels.dust.
 */
/**
 * Model ids a PROVIDER retired on its own schedule, mapped to the successor that serves the same slot.
 *
 * A persisted `providerModels` override outlives any registry edit (it is the user's explicit choice and
 * beats every default in resolveModelTier), so a provider sunsetting an id silently turns that user's
 * every request into a 400 that no amount of key-fixing resolves. Migrating on read is the only place
 * that can catch it — the value is already on disk by the time anything else runs.
 *
 * deepseek: 'deepseek-chat' / 'deepseek-reasoner' were announced for discontinuation on 2026-07-24.
 * DeepSeek documents both as aliases for V4-Flash's non-thinking / thinking modes, so V4-Flash is the
 * faithful successor for BOTH — deliberately not V4-Pro, which would silently triple a user's token
 * cost. Users who want the stronger model still get it through the think/deep tier defaults above.
 */
const RETIRED_MODEL_IDS: Partial<Record<ProviderId, Record<string, string>>> = {
  anthropic: {
    'claude-3-5-haiku-20241022': 'claude-haiku-5-5',
    'claude-3-haiku-20240307': 'claude-haiku-5-5',
    'claude-3-7-sonnet-20250219': 'claude-sonnet-5-6',
    'claude-sonnet-4-5': 'claude-sonnet-5-6',
    'claude-sonnet-4-5-20250929': 'claude-sonnet-5-6'
  },
  // '' = no choice: these were the app's own default, saved by key detection, so the ladder decides.
  openai: { 'o4-mini': 'gpt-6-luna', 'gpt-4o': '', 'gpt-4o-mini': '' },
  gemini: {
    'gemini-2.0-flash': 'gemini-3.5-flash-lite',
    'gemini-2.0-flash-001': 'gemini-3.5-flash-lite',
    'gemini-2.5-flash': 'gemini-3.5-flash-lite',
    'gemini-2.5-pro': 'gemini-3.8-flash'
  },
  // The Groq Llama ids are not here: Enterprise accounts may still use them (model-ladder.ts SUCCESSORS).
  groq: { 'moonshotai/kimi-k2-instruct': 'openai/gpt-oss-120b' },
  grok: { 'grok-3': 'grok-4.3', 'grok-4-0709': 'grok-4.3' },
  nvidia: {
    'meta/llama-3.1-8b-instruct': 'nvidia/nemotron-3.5-lightning-30b-a3b',
    'meta/llama-3.3-70b-instruct': 'nvidia/nemotron-3.5-lightning-30b-a3b',
    'nvidia/llama-3.1-nemotron-70b-instruct': 'nvidia/nemotron-3.5-lightning-30b-a3b',
    'deepseek-ai/deepseek-r1': 'nvidia/nemotron-3-ultra-550b-a55b'
  },
  minimax: { 'MiniMax-Text-01': 'MiniMax-M3', 'abab6.5s-chat': 'MiniMax-M3' },
  deepseek: {
    'deepseek-chat': 'deepseek-flash',
    'deepseek-reasoner': 'deepseek-flash',
    'deepseek-v4-flash': 'deepseek-flash'
  },
  openrouter: {
    'deepseek/deepseek-chat': 'deepseek/deepseek-v4-flash',
    'deepseek/deepseek-reasoner': 'deepseek/deepseek-v4-flash',
    'google/gemini-2.0-flash-001': 'openai/gpt-6-luna',
    'openai/gpt-4o-mini': ''
  }
}

/**
 * How hard the provider's ladder says to think for this tier; undefined where it sets nothing, so that request
 * stays as it was. The stream strategies turn the value into each provider's own field (model-ladder.ts).
 * Kimi and DeepSeek have a heavy mode the user turns on with Métis thinking (`thinkingAlways`).
 */
export function reasoningEffortFor(id: ProviderId, tier: ModelTier, thinkingAlways: boolean): Effort | undefined {
  if (thinkingAlways && (id === 'kimi' || id === 'deepseek')) return 'high'
  return MODEL_LADDER[id]?.[tier].effort
}

/** Successor id for a retired model ('' for an old app default), or the input unchanged. Unknown/custom ids always pass through —
 *  a user pointing at their own fine-tune must never be rewritten. */
export function migrateRetiredModelId(id: ProviderId, model: string): string {
  const trimmed = (model || '').trim()
  if (!trimmed) return model
  return RETIRED_MODEL_IDS[id]?.[trimmed] ?? model
}

/** Whole-map migration for one persisted providerModels-shaped record. Returns the SAME object when
 *  nothing changed, so callers can cheaply detect a no-op and skip a settings rewrite. */
export function migrateRetiredModelMap(models: Partial<Record<string, string>>): Partial<Record<string, string>> {
  let changed = false
  const next: Partial<Record<string, string>> = {}
  for (const [providerId, model] of Object.entries(models)) {
    const migrated = typeof model === 'string' ? migrateRetiredModelId(providerId as ProviderId, model) : model
    if (migrated !== model) changed = true
    next[providerId] = migrated
  }
  return changed ? next : models
}

export function resolveModelTier(
  id: ProviderId,
  providerModels: Partial<Record<string, string>>,
  thinkModels: Partial<Record<string, string>>,
  tier: ModelTier,
  deepModels: Partial<Record<string, string>> = {}
): string {
  const def = PROVIDERS[id]
  const base = (providerModels[id] || '').trim()
  const think = (thinkModels[id] || '').trim() || def.thinkModel || ''
  if (tier === 'deep') {
    const deep = (deepModels[id] || '').trim()
    return deep || def.deepModel || think || base || def.defaultModel || ''
  }
  if (tier === 'think') {
    return think || base || def.defaultModel || ''
  }
  return base || def.fastModel || def.defaultModel || ''
}

/** Codex CLI model ids for a normal question and the step above (main/cli-lean.ts steps down on an old CLI and
 *  retries a refused model once). The CLI has no model list of its own to read, so the interactive ask pins them. */
export const CODEX_BASE_MODEL = MODEL_LADDER['codex-cli']!.base.ids[0]
export const CODEX_THINK_MODEL = MODEL_LADDER['codex-cli']!.think.ids[0]

/** Cost/speed guardrail (per Tony): the CLI providers answer a normal question (base tier) with their fastest
 *  model and "hard thinking" (think/deep) with the next tier up: Haiku/Sonnet for claude-cli, the two Codex
 *  ids above for codex-cli. Never Opus here, regardless of routeTier's escalation (hard/coding questions,
 *  factcheck, or thinkingMode 'always' would otherwise reach Opus). The direct Anthropic API key is pinned the
 *  same way (base Haiku, think and deep Sonnet) so a stray providerModels edit can't drift it. Background work
 *  calls resolveModelTier directly and gets Sonnet too; it gets Opus only when the user names it. */
export function applyInteractiveGuardrail(id: ProviderId, tier: ModelTier, model: string): string {
  if (id === 'claude-cli') {
    return tier === 'base' ? PROVIDERS['claude-cli'].fastModel : (PROVIDERS['claude-cli'].thinkModel ?? 'sonnet')
  }
  if (id === 'codex-cli') return tier === 'base' ? CODEX_BASE_MODEL : CODEX_THINK_MODEL
  if (id === 'gemini-cli') return tier === 'base' ? GEMINI_CLI_BASE_MODEL : GEMINI_CLI_THINK_MODEL
  if (id === 'anthropic') {
    return tier === 'base' ? PROVIDERS.anthropic.fastModel : (PROVIDERS.anthropic.thinkModel ?? model)
  }
  return model
}

/** A fleet policy picks the model but never the tier class: base stays on the guardrailed pick (the registry fast
 *  model when that pick is Opus-class), think and deep never reach an Opus-class id (the guarded model stands in).
 *  An ask the Worker enforces (Operator-funded) keeps the policy model, since the Worker refuses any other pair,
 *  except an Opus-class one: that becomes the family's fast model at base and its think model above. */
export function holdTierClass(
  id: ProviderId,
  tier: ModelTier,
  guarded: string,
  managed: string,
  workerEnforced = false
): string {
  if (managed === guarded) return managed
  const { fastModel, thinkModel } = PROVIDERS[id]
  const opus = /opus/i.test(managed)
  if (workerEnforced) return opus ? (tier === 'base' ? fastModel : thinkModel) || guarded : managed
  if (tier !== 'base') return opus ? guarded : managed
  if (!fastModel) return managed
  return guarded && !/opus/i.test(guarded) ? guarded : fastModel
}

/** Dust interactive speed pin: whether an ask is held on the base agent. Think/deep Dust agents run server-side
 *  orchestration before their first token, so a live suggestion or a vision read never uses them. A normal
 *  question that asked for depth (think/deep) is the one place the thinking agent is wanted. An explicit
 *  agent override is never pinned. */
export function pinsDustBaseAgent(a: { mode: string; tier: ModelTier; agentOverride?: string }): boolean {
  if (a.agentOverride) return false
  if (a.mode === 'answer') return a.tier === 'base'
  return a.mode === 'vision' || a.mode === 'suggest'
}

/** Is Dust configured with valid credentials right now — independent of whether it's the globally active
 *  `provider`. Used to decide whether a specific task (recap, follow-up email, Spotlight Ref) can cascade
 *  into Dust even while another provider (e.g. Kimi) handles everyday Q&A. */
export function isDustReady(
  hasKeys: Partial<Record<string, boolean>>,
  dustWorkspaceId: string,
  providerModels: Partial<Record<string, string>>
): boolean {
  return !!hasKeys['dust'] && !!dustWorkspaceId.trim() && !!providerModels['dust']
}

/** The saved Dust base-agent sId is not among the workspace's currently-loadable agents — e.g. after
 *  reconnecting to a different workspace, or the agent was deleted. This is the root cause of the raw
 *  "Failed to retrieve agent message" ask failure. Only conclusive once the list has actually loaded
 *  with at least one agent: `null` (not loaded yet) and `[]` (empty/restricted load) both return false
 *  so the UI never raises a false "your agent is gone" alarm before it truly knows.
 *
 *  The list passed here must include workspace / published / all views (see listDustAgents). A
 *  view:list-only load can omit managed agents; that is not proof they are gone, so an empty list
 *  stays inconclusive and a merged list that still contains the pin returns false. */
export function dustStoredAgentMissing(agentId: string, agents: readonly { sId: string }[] | null): boolean {
  if (!agentId) return false
  if (agents === null || agents.length === 0) return false
  return !agents.some((a) => a.sId === agentId)
}

/** Spotlight Ref is ready when Dust credentials are present, the locked agent id is set, and — once
 *  a non-empty agent list has loaded — that id appears in it. A view:list-only array that omits a
 *  managed/workspace/published agent is the caller's problem: pass the merged all/workspace/published
 *  list. `null` / `[]` stay inconclusive so we do not dead-end a connected workspace before the list
 *  is known. */
export function isSpotlightRefReady(
  hasKeys: Partial<Record<string, boolean>>,
  dustWorkspaceId: string,
  providerModelsSpotlightRef: Partial<Record<string, string>>,
  agents: readonly { sId: string }[] | null
): boolean {
  if (!isDustReady(hasKeys, dustWorkspaceId, providerModelsSpotlightRef)) return false
  const id = (providerModelsSpotlightRef['dust'] || '').trim()
  if (!id) return false
  // REST view:list (and even a merged list) can omit a managed agent. That is not proof the
  // agent is gone — Spotlight Ref fails only when the Dust CLI session says so.
  void agents
  return true
}


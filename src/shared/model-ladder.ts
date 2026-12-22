/**
 * Cheapest first, one step up only when a question needs it: the one place that names each provider's models and
 * the request settings for each step. Ids were checked on the providers' public pages on 2026-12-22.
 * Pure and import-free (providers.ts reads it, so even a type import back would be a cycle). Ids are provider ids.
 */
export type Effort = 'none' | 'minimal' | 'low' | 'medium' | 'high'
/** The same three names as providers.ts ModelTier. */
type Tier = 'base' | 'think' | 'deep'

export interface LadderStep {
  /** First is what gets asked; the next is tried once when the provider refuses the model itself. */
  ids: readonly [string, ...string[]]
  /** How hard to think on this step. Unset: the provider's own default. */
  effort?: Effort
  /** Whether temperature may be sent. */
  sampling: boolean
  /** Whether the first candidate reads pictures. */
  images: boolean
}

type Ladder = Record<Tier, LadderStep>

const step = (ids: LadderStep['ids'], effort: Effort | undefined, sampling: boolean, images: boolean): LadderStep => ({
  ids,
  effort,
  sampling,
  images
})

export const MODEL_LADDER: Readonly<Record<string, Ladder | undefined>> = {
  // Claude: the settings come from claudeParams (by model id); these efforts are what reasoningEffortFor asks for.
  anthropic: {
    base: step(['claude-haiku-5-5', 'claude-haiku-4-5'], 'low', false, true),
    think: step(['claude-sonnet-5-6', 'claude-sonnet-4-6'], 'medium', false, true),
    deep: step(['claude-sonnet-5-6', 'claude-sonnet-4-6'], 'high', false, true)
  },
  openai: {
    base: step(['gpt-6-luna', 'gpt-4o-mini'], 'none', false, true),
    think: step(['gpt-6.1-terra', 'gpt-6-luna'], 'low', false, true),
    deep: step(['gpt-6.1-terra', 'gpt-6-luna'], 'medium', false, true)
  },
  gemini: {
    base: step(['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'], 'minimal', false, true),
    think: step(['gemini-3.8-flash', 'gemini-3.6-flash'], 'low', false, true),
    deep: step(['gemini-3.8-flash', 'gemini-3.6-flash'], 'medium', false, true)
  },
  deepseek: {
    base: step(['deepseek-flash', 'deepseek-v4-flash'], 'none', true, true),
    think: step(['deepseek-flash', 'deepseek-v4-flash'], 'low', false, true),
    deep: step(['deepseek-v4-pro', 'deepseek-flash'], 'high', false, false)
  },
  grok: {
    base: step(['grok-4.3', 'grok-4.3-latest'], 'none', true, true),
    think: step(['grok-4.3', 'grok-4.3-latest'], 'medium', true, true),
    deep: step(['grok-4.7', 'grok-4.3'], 'medium', true, true)
  },
  groq: {
    base: step(['openai/gpt-oss-20b', 'llama-3.1-8b-instant'], 'low', true, false),
    think: step(['openai/gpt-oss-120b', 'openai/gpt-oss-20b'], 'medium', true, false),
    deep: step(['openai/gpt-oss-120b', 'openai/gpt-oss-20b'], 'high', true, false)
  },
  mistral: {
    base: step(['mistral-small-latest', 'mistral-small-2603'], 'none', true, true),
    think: step(['mistral-small-latest', 'mistral-small-2603'], 'high', true, true),
    deep: step(['mistral-large-4-0', 'mistral-large-latest'], 'high', true, true)
  },
  nvidia: {
    base: step(['nvidia/nemotron-3.5-lightning-30b-a3b', 'qwen/qwen4-35b-a3b'], 'none', true, false),
    think: step(['nvidia/nemotron-3-ultra-550b-a55b', 'qwen/qwen4-35b-a3b'], 'none', true, false),
    deep: step(['nvidia/nemotron-3-ultra-550b-a55b', 'qwen/qwen4-35b-a3b'], 'high', true, false)
  },
  minimax: {
    base: step(['MiniMax-M3', 'MiniMax-M3.1-Flash'], 'none', false, true),
    think: step(['MiniMax-M3', 'MiniMax-M3.1-Flash'], 'medium', false, true),
    deep: step(['MiniMax-M4', 'MiniMax-M3'], 'high', false, true)
  },
  kimi: {
    base: step(['kimi-for-coding'], 'low', false, true),
    think: step(['k3.2-flash', 'kimi-for-coding'], 'low', false, true),
    deep: step(['k3.1-pro', 'kimi-for-coding'], 'low', false, true)
  },
  openrouter: {
    base: step(['openai/gpt-6-luna', 'openai/gpt-4o-mini'], 'none', false, true),
    think: step(['openai/gpt-6.1-terra', 'openai/gpt-6-luna'], 'low', false, true),
    deep: step(['openai/gpt-6.1-terra', 'openai/gpt-6-luna'], 'medium', false, true)
  },
  // CLIs: the user's own login resolves these; only the ids matter, the settings travel as CLI flags.
  'claude-cli': {
    base: step(['haiku'], undefined, false, false),
    think: step(['sonnet'], undefined, false, false),
    deep: step(['sonnet'], undefined, false, false)
  },
  'codex-cli': {
    base: step(['gpt-6-luna', 'gpt-5.6-luna'], 'low', false, false),
    think: step(['gpt-6.1-terra', 'gpt-6-luna'], 'medium', false, false),
    deep: step(['gpt-6.1-terra', 'gpt-6-luna'], 'medium', false, false)
  },
  'gemini-cli': {
    base: step(['flash-lite'], undefined, false, false),
    think: step(['flash'], undefined, false, false),
    deep: step(['flash'], undefined, false, false)
  }
}

const STEPS: readonly Tier[] = ['base', 'think', 'deep']

/** The step that names `model`: the one asking it first wins over one that only falls back to it. */
function stepFor(id: string, model: string): LadderStep | undefined {
  const ladder = MODEL_LADDER[id]
  if (!ladder) return undefined
  const steps = STEPS.map((t) => ladder[t])
  return steps.find((s) => s.ids[0] === model) ?? steps.find((s) => s.ids.includes(model))
}

/** false = never attach a picture; undefined = the ladder does not know this model. */
export function acceptsImages(id: string, model: string): boolean | undefined {
  return stepFor(id, model)?.images
}

/** Ids some accounts can still use: replaced only after the provider has refused them. */
const SUCCESSORS: Readonly<Record<string, Readonly<Record<string, string>> | undefined>> = {
  groq: { 'llama-3.1-8b-instant': 'openai/gpt-oss-20b', 'llama-3.3-70b-versatile': 'openai/gpt-oss-120b' }
}

/** What to try after a provider refused `model` itself. A saved pick outside the ladder falls to the base model. */
export function nextCandidate(id: string, model: string): string | undefined {
  const ladder = MODEL_LADDER[id]
  if (!ladder) return undefined
  const successor = SUCCESSORS[id]?.[model]
  if (successor) return successor
  const s = stepFor(id, model)
  const next = s ? s.ids[s.ids.indexOf(model) + 1] : ladder.base.ids[0]
  return next === model ? undefined : next
}

// ─── Session memory ──────────────────────────────────────────────────────────────

/** Refused id -> the one that answered, for this run of the app only. */
const working = new Map<string, string>()

export const workingModel = (id: string, model: string): string => working.get(`${id}\0${model}`) ?? model
export const rememberModel = (id: string, refused: string, answered: string): void =>
  void working.set(`${id}\0${refused}`, answered)
export const resetModelMemory = (): void => working.clear()

/**
 * True only when the provider says the model itself does not exist, is retired or is not allowed for this account.
 * A rate limit, a bad key, a server fault, a network error or a refused parameter is never one.
 */
export function isModelUnavailable(message: string): boolean {
  const status = Number(/^(\d{3})\b/.exec(message)?.[1] ?? 0)
  if (status && ![400, 403, 404, 410].includes(status)) return false
  if (/reasoning_effort|thinking|temperature|parameter|max_tokens|image|response_format|prompt_cache/i.test(message)) {
    return false
  }
  if (status === 404 || status === 410) return true
  return (
    /model_not_found|model_decommissioned|model[ _]not[ _]exist|invalid[ _]model|unknown model|not a valid model|decommissioned|no endpoints found|not found for account|does not have access to (the )?model/i.test(
      message
    ) ||
    /(\bmodels?\b|models\/)[^\n]{0,100}?\b(not found|does not exist|not supported|not available|not allowed|no longer available|retired|deprecated|shut ?down|no access)/i.test(
      message
    )
  )
}

interface DoneHandlers {
  onDone?(usage: unknown, completion?: object): void
}

/**
 * The handlers, with the model that really answers added to the completion when it is not the one asked for, so
 * logs and usage name it. A CLI reports no completion, so one is made. `#effort` is not part of an id.
 */
export function namingModel<H extends DoneHandlers>(handlers: H, asked: string, answering: string): H {
  const [model = answering] = answering.split('#')
  if (model === asked.split('#')[0]) return handlers
  return {
    ...handlers,
    onDone: (usage: unknown, completion?: object) =>
      handlers.onDone?.(usage, { status: 'complete', model, ...completion })
  }
}

interface FallbackOptions {
  providerId: string
  model: string
  beforeProviderAttempt?: () => void | Promise<void>
  handlers: DoneHandlers & { onDelta: (text: string) => void; onError: (message: string) => void }
}

/**
 * Run a stream; when the provider refuses the model before any text, run it once more with the next candidate and
 * remember that one once it answers. Everything else goes to the caller's own onError unchanged.
 */
export function withModelFallback<T extends FallbackOptions>(
  opts: T,
  run: (o: T) => { abort: () => void }
): { abort: () => void } {
  const model = workingModel(opts.providerId, opts.model)
  const next = nextCandidate(opts.providerId, model)
  if (!next) return run({ ...opts, model, handlers: namingModel(opts.handlers, opts.model, model) })
  let aborted = false
  let streamed = false
  let retried = false
  let current: { abort: () => void } | undefined
  const attempt = (m: string): void => {
    current = run({
      ...opts,
      model: m,
      handlers: {
        ...namingModel(opts.handlers, opts.model, m),
        onDelta: (text: string) => {
          if (retried && !streamed) rememberModel(opts.providerId, opts.model, m)
          streamed = true
          opts.handlers.onDelta(text)
        },
        onError: (message: string) => {
          if (retried || streamed || aborted || !isModelUnavailable(message)) return opts.handlers.onError(message)
          retried = true
          // The request context is revalidated before any replay; a refusal there ends the ask.
          void Promise.resolve()
            .then(() => opts.beforeProviderAttempt?.())
            .then(() => {
              if (!aborted) attempt(next)
            })
            .catch((e: unknown) => opts.handlers.onError(e instanceof Error ? e.message : String(e)))
        }
      }
    })
  }
  attempt(model)
  return {
    abort: () => {
      aborted = true
      current?.abort()
    }
  }
}

// ─── Request settings ────────────────────────────────────────────────────────────

export interface WireParams {
  /** Spread into the chat completion body. Empty when nothing should be sent. */
  fields: Record<string, unknown>
  /** undefined: the ladder does not know this model, so the caller keeps its own rule. */
  sampling?: boolean
  /** Hidden reasoning will use part of the output budget. */
  thinks: boolean
}

/** The "how hard to think" fields of an OpenAI-compatible provider, in that provider's own shape. */
export function wireParams(id: string, model: string, effort?: Effort): WireParams {
  const known = stepFor(id, model)
  // No ladder (custom, local, ...): the caller's value goes through as it always did.
  if (!MODEL_LADDER[id]) return { fields: effort ? { reasoning_effort: effort } : {}, thinks: false }
  // A model the ladder does not name gets nothing it might refuse; Kimi and DeepSeek think unless told.
  if (!known && id !== 'kimi' && id !== 'deepseek') return { fields: {}, thinks: false }
  const e = effort ?? known?.effort
  const thinks = !!e && e !== 'none' && e !== 'minimal'
  let fields: Record<string, unknown> = {}
  if (e) {
    if (id === 'openrouter') fields = { reasoning: { effort: e } }
    else if (id === 'nvidia') fields = { chat_template_kwargs: { enable_thinking: e !== 'none' } }
    else if (id === 'minimax') fields = e === 'none' ? { thinking: { type: 'disabled' } } : {}
    else if (id === 'deepseek') {
      fields =
        e === 'none' ? { thinking: { type: 'disabled' } } : { thinking: { type: 'enabled' }, reasoning_effort: e }
    } else fields = { reasoning_effort: e }
  }
  const sampling = known && (id === 'deepseek' ? e === 'none' : known.sampling)
  return { fields, sampling, thinks }
}

export interface ClaudeRequest {
  sampling: boolean
  maxTokens: number
  body: { thinking?: { type: 'disabled' }; output_config?: { effort: 'low' | 'medium' | 'high' } }
}

/**
 * Claude Messages settings by capability. Only families known to accept sampling values get them, so a future id
 * stays safe. Thinking counts toward max_tokens, so models that think by default get room or have it turned off.
 */
export function claudeParams(
  model: string,
  ask: { mode: string; effort?: Effort; maxOutputTokens?: number }
): ClaudeRequest {
  const sampling = /claude-(3-|haiku-4-|sonnet-4(-|$)|opus-4(-[0-6](-|$)|-2|$))/i.test(model)
  const takesEffort = /claude-(haiku-5|sonnet-5|sonnet-4-6|opus-4-[5-9]|opus-5)/i.test(model)
  const haiku = /claude-haiku-5/i.test(model)
  const thinksByDefault = haiku || /claude-(sonnet-5|opus-5|fable|mythos)/i.test(model)
  const fallbackEffort = haiku ? 'low' : /claude-sonnet-(5|4-6)/i.test(model) ? 'medium' : undefined
  const wanted = ask.effort ?? fallbackEffort
  const effort = wanted === 'none' || wanted === 'minimal' ? 'low' : wanted
  // Only Haiku lets thinking be turned off: for a live suggestion, and when a caller set a tight ceiling.
  const off = haiku && (ask.mode === 'suggest' || ask.maxOutputTokens !== undefined)
  const thinking = thinksByDefault && !off
  const plain = ask.mode === 'recap' ? 8192 : 4096
  const maxTokens =
    ask.maxOutputTokens !== undefined ? ask.maxOutputTokens + (thinking ? 4096 : 0) : thinking ? plain * 2 : plain
  return {
    sampling,
    maxTokens,
    body: {
      ...(off ? { thinking: { type: 'disabled' as const } } : {}),
      ...(takesEffort && effort ? { output_config: { effort } } : {})
    }
  }
}

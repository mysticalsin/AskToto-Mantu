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
  /** Whether temperature may be sent. Only rows that wireParams reads set it. */
  sampling?: boolean
  /** Whether the first candidate reads pictures. */
  images: boolean
}

type Ladder = Record<Tier, LadderStep>

const step = (ids: LadderStep['ids'], effort: Effort | undefined, images: boolean, sampling?: boolean): LadderStep => ({
  ids,
  effort,
  images,
  sampling
})

export const MODEL_LADDER: Readonly<Record<string, Ladder | undefined>> = {
  // Claude: the settings come from claudeParams (by model id); these efforts are what reasoningEffortFor asks for.
  anthropic: {
    base: step(['claude-haiku-5-5', 'claude-haiku-4-5'], 'low', true),
    think: step(['claude-sonnet-5-6', 'claude-sonnet-4-6'], 'medium', true),
    deep: step(['claude-sonnet-5-6', 'claude-sonnet-4-6'], 'high', true)
  },
  openai: {
    base: step(['gpt-6-luna', 'gpt-4o-mini'], 'none', true, false),
    think: step(['gpt-6.1-terra', 'gpt-6-luna'], 'low', true, false),
    deep: step(['gpt-6.1-terra', 'gpt-6-luna'], 'medium', true, false)
  },
  gemini: {
    // 3.1-flash-lite is cheaper, but Google shuts it down on 2027-05-07, so it is only the second candidate.
    base: step(['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'], 'minimal', true, false),
    think: step(['gemini-3.8-flash', 'gemini-3.6-flash'], 'low', true, false),
    deep: step(['gemini-3.8-flash', 'gemini-3.6-flash'], 'medium', true, false)
  },
  deepseek: {
    base: step(['deepseek-flash', 'deepseek-v4-flash'], 'none', true, true),
    think: step(['deepseek-flash', 'deepseek-v4-flash'], 'low', true, false),
    deep: step(['deepseek-v4-pro', 'deepseek-flash'], 'high', false, false)
  },
  grok: {
    base: step(['grok-4.3', 'grok-4.3-latest'], 'none', true, true),
    think: step(['grok-4.3', 'grok-4.3-latest'], 'medium', true, true),
    deep: step(['grok-4.7', 'grok-4.3'], 'medium', true, true)
  },
  groq: {
    base: step(['openai/gpt-oss-20b'], 'low', false, true),
    think: step(['openai/gpt-oss-120b', 'openai/gpt-oss-20b'], 'medium', false, true),
    deep: step(['openai/gpt-oss-120b', 'openai/gpt-oss-20b'], 'high', false, true)
  },
  mistral: {
    base: step(['mistral-small-latest', 'mistral-small-2603'], 'none', true, true),
    think: step(['mistral-small-latest', 'mistral-small-2603'], 'high', true, true),
    deep: step(['mistral-large-4-0', 'mistral-large-latest'], 'high', true, true)
  },
  nvidia: {
    base: step(['nvidia/nemotron-3.5-lightning-30b-a3b', 'qwen/qwen4-35b-a3b'], 'none', false, true),
    think: step(['nvidia/nemotron-3-ultra-550b-a55b', 'qwen/qwen4-35b-a3b'], 'none', false, true),
    deep: step(['nvidia/nemotron-3-ultra-550b-a55b', 'qwen/qwen4-35b-a3b'], 'high', false, true)
  },
  minimax: {
    // M3.1-Flash is cheaper but cannot turn thinking off, so it cannot answer at once; M3 can.
    base: step(['MiniMax-M3', 'MiniMax-M3.1-Flash'], 'none', true, false),
    think: step(['MiniMax-M3', 'MiniMax-M3.1-Flash'], 'medium', true, false),
    deep: step(['MiniMax-M4', 'MiniMax-M3'], 'high', true, false)
  },
  kimi: {
    base: step(['kimi-for-coding'], 'low', true, false),
    think: step(['k3.2-flash', 'kimi-for-coding'], 'low', true, false),
    deep: step(['k3.1-pro', 'kimi-for-coding'], 'low', true, false)
  },
  openrouter: {
    base: step(['openai/gpt-6-luna', 'openai/gpt-4o-mini'], 'none', true, false),
    think: step(['openai/gpt-6.1-terra', 'openai/gpt-6-luna'], 'low', true, false),
    deep: step(['openai/gpt-6.1-terra', 'openai/gpt-6-luna'], 'medium', true, false)
  },
  // CLIs: the user's own login resolves these; only the ids matter, the settings travel as CLI flags.
  'claude-cli': {
    base: step(['haiku'], undefined, false),
    think: step(['sonnet'], undefined, false),
    deep: step(['sonnet'], undefined, false)
  },
  'codex-cli': {
    base: step(['gpt-6-luna'], 'low', false),
    think: step(['gpt-6.1-terra', 'gpt-6-luna'], 'medium', false),
    deep: step(['gpt-6.1-terra', 'gpt-6-luna'], 'medium', false)
  },
  'gemini-cli': {
    base: step(['flash-lite'], undefined, false),
    think: step(['flash'], undefined, false),
    deep: step(['flash'], undefined, false)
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

/**
 * Retired or superseded id -> the id of the same level that replaces it. A saved setting is never rewritten: the
 * id is asked as saved, and only when the provider refuses it is its successor tried. Some accounts can still use
 * some of these (Groq's Llama ids on Enterprise, the older OpenAI ids).
 */
const SUCCESSORS: Readonly<Record<string, Readonly<Record<string, string>> | undefined>> = {
  anthropic: {
    'claude-3-5-haiku-20241022': 'claude-haiku-5-5',
    'claude-3-haiku-20240307': 'claude-haiku-5-5',
    'claude-3-7-sonnet-20250219': 'claude-sonnet-5-6',
    'claude-sonnet-4-5': 'claude-sonnet-5-6',
    'claude-sonnet-4-5-20250929': 'claude-sonnet-5-6'
  },
  openai: { 'o4-mini': 'gpt-6-luna', 'gpt-4o-mini': 'gpt-6-luna', 'gpt-4o': 'gpt-6.1-terra' },
  gemini: {
    'gemini-2.0-flash': 'gemini-3.5-flash-lite',
    'gemini-2.0-flash-001': 'gemini-3.5-flash-lite',
    'gemini-2.5-flash': 'gemini-3.5-flash-lite',
    'gemini-2.5-pro': 'gemini-3.8-flash'
  },
  groq: {
    'llama-3.1-8b-instant': 'openai/gpt-oss-20b',
    'llama-3.3-70b-versatile': 'openai/gpt-oss-120b',
    'moonshotai/kimi-k2-instruct': 'openai/gpt-oss-120b'
  },
  grok: { 'grok-3-mini': 'grok-4.3', 'grok-3': 'grok-4.3', 'grok-4': 'grok-4.3', 'grok-4-0709': 'grok-4.3' },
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
    'openai/gpt-4o-mini': 'openai/gpt-6-luna'
  }
}

/** A retired id is also refused with a 400 that only says the model is unknown (DeepSeek's "Model Not Exist"). */
function isRetiredRefusal(id: string, model: string, message: string): boolean {
  return (
    !!SUCCESSORS[id]?.[model] &&
    /^400\b/.test(message) &&
    /model not exist|not a valid model|invalid model|unknown model|model[^\n]{0,80}(does not exist|not found)/i.test(
      message
    )
  )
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

/** Refused id -> the one that answered. Kept 10 minutes, and per key: a new key may be allowed the first one. */
const working = new Map<string, { model: string; until: number }>()
const MEMORY_MS = 10 * 60_000

/** A short fingerprint, so the key itself is not copied into the map. */
function memoryKey(id: string, model: string, key = ''): string {
  let h = 0
  for (let i = 0; i < key.length; i++) h = (Math.imul(h, 31) + key.charCodeAt(i)) | 0
  return `${id}\0${model}\0${h}`
}

export function workingModel(id: string, model: string, key?: string): string {
  const known = working.get(memoryKey(id, model, key))
  return known && Date.now() < known.until ? known.model : model
}
/** A refused model another one answered for. Recorded once per refused id, so the person is told once. */
export interface ModelSwap {
  provider: string
  from: string
  to: string
  at: number
}
const swapped = new Set<string>()
let lastSwap: ModelSwap | null = null
export const latestModelSwap = (): ModelSwap | null => lastSwap

export function rememberModel(id: string, refused: string, answered: string, key?: string): void {
  working.set(memoryKey(id, refused, key), { model: answered, until: Date.now() + MEMORY_MS })
  const [from = refused] = refused.split('#')
  const [to = answered] = answered.split('#')
  if (from === to || swapped.has(`${id}\0${from}`)) return
  swapped.add(`${id}\0${from}`)
  lastSwap = { provider: id, from, to, at: Date.now() }
}

export function resetModelMemory(): void {
  working.clear()
  swapped.clear()
  lastSwap = null
}

/**
 * True only when the provider says the model itself does not exist, is retired or is not allowed for this account:
 * a 404, 410 or 403 that names a model. A CLI reports no status, so its text must name the model and say it is
 * gone. Groq answers 400 for a retired model, so its own word for that also counts.
 */
export function isModelUnavailable(message: string): boolean {
  if (
    /<!doctype|<html|policy|deployment|reasoning_effort|thinking|temperature|parameter|max_tokens|image/i.test(message)
  ) {
    return false
  }
  const status = Number(/^(\d{3})\b/.exec(message)?.[1] ?? 0)
  if (status === 400) return /\bmodel\b[^\n]{0,100}decommissioned/i.test(message)
  if (status && ![403, 404, 410].includes(status)) return false
  if (!/\bmodels?\b|models\/|model_not_found|no endpoints found/i.test(message)) return false
  return (
    status > 0 ||
    /not found|does not exist|not supported|not available|not allowed|no longer available|retired|deprecated|decommissioned|shut ?down/i.test(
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
  apiKey?: string
  /** A company policy pins this model for the provider: no other model may be tried. */
  modelPinned?: boolean
  /** The operator pays for the ask and allows exactly this model. */
  viaOperator?: boolean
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
  if (opts.modelPinned || opts.viaOperator) return run(opts)
  const model = workingModel(opts.providerId, opts.model, opts.apiKey)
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
          if (retried && !streamed) rememberModel(opts.providerId, opts.model, m, opts.apiKey)
          streamed = true
          opts.handlers.onDelta(text)
        },
        onError: (message: string) => {
          if (aborted) return
          const gone = isModelUnavailable(message) || isRetiredRefusal(opts.providerId, model, message)
          if (retried || streamed || !gone) return opts.handlers.onError(message)
          retried = true
          // The request context is revalidated before any replay; a refusal there ends the ask.
          void Promise.resolve()
            .then(() => opts.beforeProviderAttempt?.())
            .then(() => {
              if (!aborted) attempt(next)
            })
            .catch((e: unknown) => {
              if (!aborted) opts.handlers.onError(e instanceof Error ? e.message : String(e))
            })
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
  // The older mini model takes temperature and no effort setting.
  if (/(^|\/)gpt-4o-mini$/.test(model)) return { fields: {}, sampling: true, thinks: false }
  // No ladder (custom, local, ...): the caller's value goes through as it always did.
  if (!MODEL_LADDER[id]) return { fields: effort ? { reasoning_effort: effort } : {}, thinks: false }
  // A model the ladder does not name gets nothing it might refuse; Kimi and DeepSeek think unless told.
  if (!known && id !== 'kimi' && id !== 'deepseek') return { fields: {}, thinks: false }
  const e = effort ?? known?.effort
  // MiniMax M3.1-Flash and M4 always think: only the depth can be set, and unset means the maximum.
  const alwaysThinks = id === 'minimax' && /M3\.1|M4/.test(model)
  const thinks = alwaysThinks || (!!e && e !== 'none' && e !== 'minimal')
  let fields: Record<string, unknown> = {}
  if (e) {
    if (id === 'openrouter') fields = { reasoning: { effort: e } }
    else if (id === 'nvidia') fields = { chat_template_kwargs: { enable_thinking: e !== 'none' } }
    else if (alwaysThinks) fields = { reasoning_effort: e === 'none' || e === 'minimal' ? 'low' : e }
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

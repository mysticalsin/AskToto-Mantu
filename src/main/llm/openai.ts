import { createHash } from 'node:crypto'
import OpenAI from 'openai'
import type { AskStart } from '@shared/ipc'
import { isOpenAICloudCacheEligible, mapOpenAIUsage, unsupportedCacheUsage } from '@shared/operator'
import { PROVIDERS, requiresUserBaseUrl, type ProviderId } from '@shared/providers'
import { wireParams, withModelFallback } from '@shared/model-ladder'
import { type StreamCompletion, type StreamOptions, type StreamHandle, errMsg, idleWatchdog, userText } from './shared'
import { noteHeadroomFromHeaders, type HeaderBag } from './usage-headroom'
import { modelSupportsVision } from '../features/screen-ocr/visual-escalation'

/** Naming the library is what loads it: see LAZY_SDK_IMPORTS in electron.vite.config.ts. */
export const loadOpenAILibrary = (): unknown => 'mock' in OpenAI

/** Endpoints that 400'd on prompt-cache fields. Retry without them and stay stripped. */
const cacheUnsupported = new Set<string>()

/** Bounded LRU SDK client cache keyed by (baseURL, sha256(apiKey)) so repeat asks reuse SDK setup and keep-alive pools. */
const MAX_CACHED_CLIENTS = 16
const openaiClientCache = new Map<string, OpenAI>()

function getOpenAIClient(apiKey: string, baseURL?: string): OpenAI {
  if ('mock' in OpenAI) return new OpenAI({ apiKey, baseURL: baseURL || undefined })
  const keyHash = createHash('sha256').update(apiKey).digest('hex')
  const cacheKey = `${baseURL || ''}\0${keyHash}`
  const cached = openaiClientCache.get(cacheKey)
  if (cached) {
    openaiClientCache.delete(cacheKey)
    openaiClientCache.set(cacheKey, cached)
    return cached
  }
  const client = new OpenAI({ apiKey, baseURL: baseURL || undefined, maxRetries: 0 })
  if (openaiClientCache.size >= MAX_CACHED_CLIENTS) {
    const oldest = openaiClientCache.keys().next().value
    if (oldest !== undefined) openaiClientCache.delete(oldest)
  }
  openaiClientCache.set(cacheKey, client)
  return client
}

function cacheEndpointKey(opts: StreamOptions): string {
  return `${opts.providerId}::${opts.baseURL || 'api.openai.com'}`
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function openaiMessages(
  req: AskStart,
  system: string,
  breakpoint = false,
  cachedPrefix?: string,
  volatile?: string,
  includeVisionImage = false
): any[] {
  const systemContent =
    breakpoint && cachedPrefix !== undefined
      ? [
          { type: 'text', text: cachedPrefix, prompt_cache_breakpoint: true },
          ...(volatile ? [{ type: 'text', text: volatile }] : [])
        ]
      : system
  const msgs: any[] = [{ role: 'system', content: systemContent }]
  for (const t of req.history) msgs.push({ role: t.role, content: t.content })
  if (includeVisionImage && req.visionImage) {
    msgs.push({
      role: 'user',
      content: [
        { type: 'text', text: userText(req) },
        { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${req.visionImage}`, detail: 'auto' } }
      ]
    })
  } else {
    msgs.push({ role: 'user', content: userText(req) })
  }
  return msgs
}

/** The 400/422 error body (lowercased) if this is an OpenAI-compatible param rejection, else null. */
function rejectionBody(e: unknown): string | null {
  if (!(e instanceof OpenAI.APIError)) return null
  if (e.status !== 400 && e.status !== 422) return null
  return (String(e.message ?? '') + JSON.stringify((e as any).error ?? '')).toLowerCase()
}
/**
 * Two OPTIONAL params can each be rejected independently by some endpoints (local models, certain proxies):
 * `stream_options.include_usage` (usage reporting) and `reasoning_effort` (Kimi effort control). They are
 * detected separately so a rejection of ONE never causes the other to be silently dropped on retry.
 */
function isStreamOptionsRejection(e: unknown): boolean {
  const body = rejectionBody(e)
  return !!body && (body.includes('stream_options') || body.includes('include_usage'))
}
function isReasoningEffortRejection(e: unknown): boolean {
  const body = rejectionBody(e)
  return !!body && /reasoning|thinking|chat_template_kwargs/.test(body)
}
/** MQA-100: `response_format` is only ever set for on-device extraction (llama-server supports it and
 *  converts it to a GBNF grammar). It joins the same drop-on-rejection ladder as the two params above so
 *  a runtime that does not implement it degrades to unconstrained decoding — which is exactly today's
 *  behaviour — instead of failing the request outright. 'grammar' is matched too because llama.cpp
 *  reports the conflict in those terms. */
function isResponseFormatRejection(e: unknown): boolean {
  const body = rejectionBody(e)
  return !!body && (body.includes('response_format') || body.includes('json_schema') || body.includes('grammar'))
}
function isPromptCacheRejection(e: unknown): boolean {
  const body = rejectionBody(e)
  return (
    !!body &&
    (body.includes('prompt_cache') ||
      body.includes('cache_key') ||
      body.includes('prompt_cache_key') ||
      body.includes('prompt_cache_options') ||
      body.includes('prompt_cache_breakpoint'))
  )
}
function isVisionImageRejection(e: unknown): boolean {
  const body = rejectionBody(e)
  return (
    !!body &&
    (body.includes('image_url') ||
      body.includes('multimodal') ||
      body.includes('does not support image') ||
      body.includes('vision is not supported') ||
      body.includes('invalid content type'))
  )
}

/** Resolve the completion ceiling without changing established cloud-provider budgets. */
export function outputTokenBudget(model: string, mode: AskStart['mode'], override?: number, thinks = false): number {
  // gpt-oss always reasons inside the same ceiling, so a small one could end before any answer.
  if (override !== undefined) return /gpt-oss/i.test(model) ? override + 4096 : override
  const fixedTemperature = /(^|\/)o\d/i.test(model) || /kimi-for-coding/i.test(model)
  return fixedTemperature || thinks || mode === 'recap' ? 8192 : 4096
}

/** Answer text of one delta: a string, or the text parts of a chunked list (Mistral reasoning models). */
function deltaText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((c) => (c?.type === 'text' && typeof c.text === 'string' ? c.text : '')).join('')
}

/** OpenAI-compatible (GPT, Kimi/Moonshot, custom base URL) — the default for any non-cli/dust/anthropic kind. */
export function streamOpenAI(opts: StreamOptions): StreamHandle {
  return withModelFallback(opts, streamOpenAIModel)
}

function streamOpenAIModel(opts: StreamOptions): StreamHandle {
  // Guard against silently falling through to the SDK's default baseURL (api.openai.com) when a
  // provider whose endpoint the USER supplies has none configured — without this, a misconfigured
  // 'custom' entry would send its key
  // and model to OpenAI's real backend instead of failing loudly.
  if (requiresUserBaseUrl(opts.providerId) && !opts.baseURL) {
    // Fire asynchronously so the caller has already stored the returned handle before onError runs.
    // A synchronous onError re-enters attempt()/failover in index.ts and its streams.set would be
    // clobbered by this dummy handle, leaving Cancel/quit unable to abort the real fallback stream.
    queueMicrotask(() =>
      opts.handlers.onError(`No endpoint URL set for ${PROVIDERS[opts.providerId].label}. Open Settings and add one.`)
    )
    return { abort: () => {} }
  }
  const client = getOpenAIClient(opts.apiKey, opts.baseURL || undefined)
  const controller = new AbortController()
  const wd = idleWatchdog(() => {
    opts.handlers.onError('Stream timed out — no response from the model.')
    controller.abort()
  }, opts.idleMs)
  void (async () => {
    // OpenAI reasoning models (o-series, GPT-5 and later) reject `max_tokens` (they use `max_completion_tokens`)
    // and a custom `temperature`, so the params branch.
    const isOSeries = /(^|\/)o\d/i.test(opts.model) || (opts.providerId === 'openai' && /^gpt-[5-9]/i.test(opts.model))
    const boundedOss = opts.maxOutputTokens !== undefined && /gpt-oss/i.test(opts.model)
    const wire = wireParams(opts.providerId, opts.model, boundedOss ? 'low' : opts.reasoningEffort)
    // Some reasoning models reject a CUSTOM temperature — only the default (1) is allowed, and sending
    // any other value 400s. OpenAI o-series and Kimi Code's kimi-for-coding both behave this way, so we
    // omit `temperature` entirely for them (and let the provider use its required default).
    const fixedTemperature =
      isOSeries || (wire.sampling === undefined ? /kimi-for-coding/i.test(opts.model) : !wire.sampling)
    // Reasoning-only models (o-series, kimi-for-coding, grok-4) spend a big chunk of the budget on hidden
    // reasoning BEFORE the answer, so give them more headroom or the answer can come back empty
    // (esp. on vision, where describing the image eats tokens). o-series uses max_completion_tokens.
    const maxTokens = outputTokenBudget(opts.model, opts.req.mode, opts.maxOutputTokens, wire.thinks)

    // Inner function: build params + run the streaming loop. `includeUsage` controls whether
    // stream_options.include_usage is sent — some providers 400 on it, triggering a retry without it.
    const wantCache =
      isOpenAICloudCacheEligible(opts.providerId, opts.kind, !!opts.llamaSlotOptions) &&
      !cacheUnsupported.has(cacheEndpointKey(opts))
    const wantVisionImage = Boolean(opts.req.visionImage && modelSupportsVision(opts.providerId, opts.model))
    const doStream = async (
      includeUsage: boolean,
      includeEffort: boolean,
      includeResponseFormat = true,
      includePromptCache = wantCache,
      includeVisionImage = wantVisionImage
    ): Promise<{
      usage: ReturnType<typeof mapOpenAIUsage>
      sawReasoning: boolean
      sawContent: boolean
      completion: StreamCompletion
    }> => {
      const cachedPrefix = opts.systemParts?.cachedPrefix ?? opts.system
      const volatile = opts.systemParts?.volatile ?? ''
      const params: any = {
        model: opts.model,
        stream: true,
        messages: openaiMessages(opts.req, opts.system, includePromptCache, cachedPrefix, volatile, includeVisionImage)
      }
      if (includePromptCache) {
        if (opts.promptCacheKey) params.prompt_cache_key = opts.promptCacheKey
        params.prompt_cache_options = { mode: 'explicit', ttl: '30m' }
      }
      // Ask the provider to include token usage in the final stream chunk (else onDone reports blank).
      // Omitted on retry when the provider rejected it (isStreamOptionsRejection).
      if (includeUsage) params.stream_options = { include_usage: true }
      // The "how hard to think" fields have their OWN flag (independent of stream_options) so a rejection of one
      // never drops the other. Which fields, per provider and model, is model-ladder.ts wireParams.
      if (includeEffort) Object.assign(params, wire.fields)
      // MQA-100: constrained decoding for the on-device extraction path. llama-server compiles this into
      // a GBNF grammar and masks every token that would break JSON syntax, so the output is guaranteed
      // parseable — the 0.8B bundled model otherwise emits an unterminated object often enough to fail a
      // real meeting ("No complete JSON object in model output"). Set ONLY by brain/ingest.ts for local;
      // every other caller leaves it undefined and its request body is byte-identical.
      if (includeResponseFormat && opts.responseFormat) params.response_format = opts.responseFormat
      if (isOSeries) {
        params.max_completion_tokens = maxTokens
      } else {
        params.max_tokens = maxTokens
      }
      if (!fixedTemperature) params.temperature = opts.temperature
      // llama-server per-slot prompt-cache pinning (PLAN.md §4.3) — an explicit two-key copy, never a
      // spread, so this narrow carrier can never smuggle extra fields (messages/model/stream) through it.
      // Only main/llm/local.ts ever sets llamaSlotOptions; every other caller leaves it undefined, so this
      // is a no-op and their request bodies stay byte-identical to before this field existed.
      if (opts.llamaSlotOptions) {
        if (opts.llamaSlotOptions.id_slot !== undefined) params.id_slot = opts.llamaSlotOptions.id_slot
        if (opts.llamaSlotOptions.cache_prompt !== undefined) params.cache_prompt = opts.llamaSlotOptions.cache_prompt
      }

      type ChatStream = AsyncIterable<{
        choices?: {
          delta?: { content?: unknown; reasoning_content?: string; reasoning?: unknown }
          finish_reason?: unknown
        }[]
        usage?: unknown
      }>
      const apiCall = client.chat.completions.create(params, { signal: controller.signal })
      // Budget pre-emption: snapshot the provider's rate-limit headers (returned on EVERY response,
      // success included) so routing can skip this provider BEFORE it 429s next time (usage-headroom.ts).
      // `.withResponse()` exposes the raw Response without changing the stream we consume; guarded so an SDK
      // that lacks it, or a proxy that omits the headers, degrades to today's behaviour (fail-open).
      let stream: ChatStream
      const withResponse = (
        apiCall as unknown as { withResponse?: () => Promise<{ data: ChatStream; response?: { headers?: HeaderBag } }> }
      ).withResponse
      if (typeof withResponse === 'function') {
        const wr = await withResponse.call(apiCall)
        noteHeadroomFromHeaders(opts.providerId as ProviderId, wr.response?.headers)
        stream = wr.data
      } else {
        stream = (await apiCall) as unknown as ChatStream
      }
      let usage: unknown
      let sawReasoning = false
      let sawContent = false
      let finishReason: string | undefined
      for await (const chunk of stream) {
        const choice = chunk.choices?.[0]
        const delta = choice?.delta
        // Reasoning-only models (e.g. Kimi Code's kimi-for-coding) stream their thinking as
        // `reasoning_content` BEFORE any answer `content`. Keep the stall-watchdog alive during that phase
        // so it doesn't abort the stream while the model is reasoning; the answer arrives in `content`.
        if (delta?.reasoning_content || delta?.reasoning || Array.isArray(delta?.content)) {
          wd.ping()
          sawReasoning = true
        }
        const d = deltaText(delta?.content)
        if (d) {
          wd.ping()
          sawContent = true
          opts.handlers.onDelta(d)
        }
        const u = (chunk as { usage?: unknown }).usage
        if (u) usage = u
        if (typeof choice?.finish_reason === 'string' && choice.finish_reason) {
          finishReason = choice.finish_reason
        }
      }
      const mapped = includePromptCache
        ? mapOpenAIUsage(usage)
        : unsupportedCacheUsage(
            (usage as { prompt_tokens?: number } | undefined)?.prompt_tokens,
            (usage as { completion_tokens?: number } | undefined)?.completion_tokens
          )
      return {
        usage: mapped,
        sawReasoning,
        sawContent,
        completion: {
          status: finishReason === 'stop' ? 'complete' : 'incomplete',
          reason: finishReason || 'unexpected_eof'
        }
      }
    }

    try {
      let usageResult: {
        usage: ReturnType<typeof mapOpenAIUsage>
        sawReasoning: boolean
        sawContent: boolean
        completion: StreamCompletion
      }
      // Optional params are sent first; on a param rejection, drop ONLY the one the provider named.
      // Prompt-cache fields join the same ladder: a 400 strips them once and marks the endpoint
      // unsupported so later asks do not keep paying the extra round trip.
      try {
        usageResult = await doStream(true, true, true, wantCache, wantVisionImage)
      } catch (e1) {
        if (controller.signal.aborted) throw e1
        const dropUsage = isStreamOptionsRejection(e1)
        const dropEffort = isReasoningEffortRejection(e1)
        const dropFormat = isResponseFormatRejection(e1)
        const dropCache = isPromptCacheRejection(e1)
        const dropVision = wantVisionImage && isVisionImageRejection(e1)
        if (!dropUsage && !dropEffort && !dropFormat && !dropCache && !dropVision) throw e1
        if (dropCache) cacheUnsupported.add(cacheEndpointKey(opts))
        try {
          usageResult = await doStream(
            !dropUsage,
            !dropEffort,
            !dropFormat,
            wantCache && !dropCache,
            wantVisionImage && !dropVision
          )
        } catch (e2) {
          if (controller.signal.aborted) throw e2
          const dropCache2 = isPromptCacheRejection(e2)
          const dropVision2 = wantVisionImage && isVisionImageRejection(e2)
          if (dropCache2) cacheUnsupported.add(cacheEndpointKey(opts))
          if (
            !isStreamOptionsRejection(e2) &&
            !isReasoningEffortRejection(e2) &&
            !isResponseFormatRejection(e2) &&
            !dropCache2 &&
            !dropVision2
          )
            throw e2
          usageResult = await doStream(false, false, false, false, false)
        }
      }
      wd.clear()
      // The model spent its whole budget on hidden reasoning and never produced an answer (seen on
      // Kimi Code's kimi-for-coding under a tight token budget). onDone with empty content would render
      // as the idle "Ask a question…" placeholder — indistinguishable from never having asked — so
      // surface it as a real, actionable error instead.
      if (usageResult.sawReasoning && !usageResult.sawContent) {
        opts.handlers.onError('The model produced only reasoning and no answer — try again or raise the token budget.')
        return
      }
      opts.handlers.onDone(usageResult.usage, usageResult.completion)
    } catch (e) {
      wd.clear()
      if (controller.signal.aborted) return
      opts.handlers.onError(errMsg(e))
    }
  })()
  return {
    abort: () => {
      wd.clear()
      controller.abort()
    }
  }
}

import { createHash } from 'node:crypto'
import Anthropic from '@anthropic-ai/sdk'
import type { AskStart } from '@shared/ipc'
import { mapAnthropicUsage, type CacheTtl } from '@shared/operator'
import { claudeParams, isModelUnavailable, withModelFallback } from '@shared/model-ladder'
import { type StreamCompletion, type StreamOptions, type StreamHandle, errMsg, idleWatchdog, userText } from './shared'

/** Naming the library is what loads it: see LAZY_SDK_IMPORTS in electron.vite.config.ts. */
export const loadAnthropicLibrary = (): unknown => 'mock' in Anthropic

const MAX_CACHED_CLIENTS = 16
const anthropicClientCache = new Map<string, Anthropic>()

function getAnthropicClient(apiKey: string): Anthropic {
  if ('mock' in Anthropic) return new Anthropic({ apiKey })
  const cacheKey = createHash('sha256').update(apiKey).digest('hex')
  const cached = anthropicClientCache.get(cacheKey)
  if (cached) {
    anthropicClientCache.delete(cacheKey)
    anthropicClientCache.set(cacheKey, cached)
    return cached
  }
  const client = new Anthropic({ apiKey })
  if (anthropicClientCache.size >= MAX_CACHED_CLIENTS) {
    const oldest = anthropicClientCache.keys().next().value
    if (oldest !== undefined) anthropicClientCache.delete(oldest)
  }
  anthropicClientCache.set(cacheKey, client)
  return client
}

function anthropicMessages(req: AskStart, includeVisionImage = true): Anthropic.MessageParam[] {
  const msgs: Anthropic.MessageParam[] = req.history.map((t) => ({ role: t.role, content: t.content }))
  if (includeVisionImage && req.visionImage) {
    msgs.push({
      role: 'user',
      content: [
        {
          type: 'image',
          source: { type: 'base64', media_type: 'image/jpeg', data: req.visionImage }
        },
        { type: 'text', text: userText(req) }
      ]
    })
  } else {
    msgs.push({ role: 'user', content: userText(req) })
  }
  return msgs
}

function isTtlRejection(e: unknown): boolean {
  const blob =
    `${e instanceof Error ? e.message : String(e)} ${JSON.stringify((e as { error?: unknown })?.error ?? '')}`.toLowerCase()
  return (
    (blob.includes('400') || blob.includes('invalid')) &&
    (blob.includes('ttl') || blob.includes('cache_control') || blob.includes('1h'))
  )
}

function isVisionRejection(e: unknown): boolean {
  const status = (e as { status?: number })?.status
  const blob =
    `${e instanceof Error ? e.message : String(e)} ${JSON.stringify((e as { error?: unknown })?.error ?? '')}`.toLowerCase()
  // A refused model is not a refused picture: it goes to the next candidate instead.
  if (isModelUnavailable(errMsg(e))) return false
  return status === 400 || blob.includes('400') || blob.includes('image') || blob.includes('invalid_request_error')
}

function systemBlocks(opts: StreamOptions, ttl: CacheTtl): Anthropic.TextBlockParam[] {
  const cached = opts.systemParts?.cachedPrefix ?? opts.system
  const volatile = opts.systemParts?.volatile ?? ''
  const cacheControl =
    ttl === '1h'
      ? ({ type: 'ephemeral', ttl: '1h' } as Anthropic.TextBlockParam['cache_control'] & { ttl: '1h' })
      : ({ type: 'ephemeral' } as Anthropic.TextBlockParam['cache_control'])
  const blocks: Anthropic.TextBlockParam[] = [{ type: 'text', text: cached, cache_control: cacheControl }]
  if (volatile) blocks.push({ type: 'text', text: volatile })
  return blocks
}

export function streamAnthropic(opts: StreamOptions): StreamHandle {
  return withModelFallback(opts, streamClaudeModel)
}

function streamClaudeModel(opts: StreamOptions): StreamHandle {
  let settled = false
  let aborted = false
  let wd: { ping: () => void; clear: () => void }
  let usedTtl: CacheTtl = '1h'
  let includeVision = Boolean(opts.req.visionImage)
  let usedVision = includeVision
  let emittedText = false
  let current: ReturnType<Anthropic['messages']['stream']> | null = null
  const fail = (e: unknown): void => {
    if (settled || aborted) return // user-initiated abort isn't an error
    settled = true
    wd?.clear()
    opts.handlers.onError(errMsg(e))
  }
  const client = getAnthropicClient(opts.apiKey)
  // Sampling, effort, thinking and the output ceiling depend on the model: see claudeParams.
  const params = claudeParams(opts.model, {
    mode: opts.req.mode,
    effort: opts.reasoningEffort,
    maxOutputTokens: opts.maxOutputTokens
  })

  const start = (ttl: CacheTtl): ReturnType<Anthropic['messages']['stream']> => {
    usedTtl = ttl
    usedVision = includeVision && Boolean(opts.req.visionImage)
    const stream = client.messages.stream({
      model: opts.model,
      max_tokens: params.maxTokens,
      ...(params.sampling ? { temperature: opts.temperature } : {}),
      ...params.body,
      // Breakpoint on the last STABLE system block. 1h TTL: meetings have coffee-break gaps.
      system: systemBlocks(opts, ttl),
      messages: anthropicMessages(opts.req, usedVision)
    })
    current = stream
    return stream
  }

  const maybeRetry = (e: unknown): boolean => {
    if (usedTtl === '1h' && isTtlRejection(e)) {
      wd.clear()
      attach(start('5m'))
      return true
    }
    if (usedVision && !emittedText && isVisionRejection(e)) {
      includeVision = false
      wd.clear()
      attach(start(usedTtl))
      return true
    }
    return false
  }

  const attach = (stream: ReturnType<Anthropic['messages']['stream']>): void => {
    wd = idleWatchdog(() => {
      if (settled) return
      settled = true
      opts.handlers.onError('Stream timed out — no response from the model.')
      aborted = true
      stream.abort()
    }, opts.idleMs)
    stream.on('text', (t: string) => {
      if (current !== stream || settled || aborted) return
      emittedText = true
      wd.ping()
      opts.handlers.onDelta(t)
    })
    stream.on('error', (e: unknown) => {
      if (current !== stream || settled || aborted) return
      if (maybeRetry(e)) return
      fail(e)
    })
    stream
      .finalMessage()
      .then((m: { usage?: unknown; stop_reason?: unknown }) => {
        if (current !== stream || settled || aborted) return
        settled = true
        wd.clear()
        const stopReason = typeof m.stop_reason === 'string' && m.stop_reason ? m.stop_reason : 'unexpected_eof'
        if (stopReason === 'refusal' && !emittedText) {
          opts.handlers.onError(
            'Claude declined to answer this request. Reword it, or pick another provider in Settings.'
          )
          return
        }
        const completion: StreamCompletion = {
          status: stopReason === 'end_turn' || stopReason === 'stop_sequence' ? 'complete' : 'incomplete',
          reason: stopReason
        }
        opts.handlers.onDone(mapAnthropicUsage(m.usage, usedTtl), completion)
      })
      .catch((e: unknown) => {
        if (current !== stream || settled || aborted) return
        if (maybeRetry(e)) return
        fail(e)
      })
  }

  attach(start('1h'))
  return {
    abort: () => {
      aborted = true
      wd?.clear()
      current?.abort()
    }
  }
}

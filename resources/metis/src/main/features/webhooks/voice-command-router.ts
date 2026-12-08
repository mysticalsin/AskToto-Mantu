import type { VoiceCommandRoute } from '@shared/local-tools'
import { signWebhookPayload, validateWebhookUrl } from './meeting-webhooks'

const SAFE_CLI_TARGET = /^[a-zA-Z0-9._-]{1,40}$/

export interface MatchedVoiceCommand {
  route: VoiceCommandRoute
  prompt: string
  rawUtterance: string
}

export interface StreamingResponseLike {
  ok: boolean
  status: number
  headers: { get(name: string): string | null }
  text(): Promise<string>
  body?: ReadableStream<Uint8Array> | null
}

export type VoiceCommandFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }
) => Promise<StreamingResponseLike>

export type VoiceCommandDispatchResult =
  | {
      ok: true
      kind: 'webhook'
      routeId: string
      httpStatus: number
      responseText: string
      chunks: string[]
    }
  | {
      ok: true
      kind: 'cli'
      routeId: string
      cli: string
      prompt: string
      args: string[]
      argvPreview: string
    }
  | {
      ok: false
      kind: 'webhook' | 'cli'
      routeId: string
      error: string
      httpStatus?: number
    }

function normalizePhrase(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function stripLeadingTrigger(rawUtterance: string, normalizedTrigger: string): string {
  const triggerTokens = normalizedTrigger.split(' ').filter(Boolean)
  if (triggerTokens.length === 0) return rawUtterance.trim()
  const tokenPattern = triggerTokens
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('[\\s,.;:!?-]+')
  const re = new RegExp(`^\\s*${tokenPattern}(?:[\\s,.;:!?-]+|$)`, 'i')
  return rawUtterance.replace(re, '').trim()
}

export function matchVoiceCommandRoute(
  utterance: string,
  routes: readonly VoiceCommandRoute[]
): MatchedVoiceCommand | null {
  const normUtterance = normalizePhrase(utterance)
  if (!normUtterance) return null

  let best: { route: VoiceCommandRoute; normTrigger: string } | null = null
  for (const route of routes) {
    if (!route.enabled) continue
    const normTrigger = normalizePhrase(route.triggerPhrase)
    if (!normTrigger) continue
    const matchesExact = normUtterance === normTrigger
    const matchesPrefix = normUtterance.startsWith(`${normTrigger} `)
    if (!matchesExact && !matchesPrefix) continue
    if (!best || normTrigger.length > best.normTrigger.length) {
      best = { route, normTrigger }
    }
  }

  if (!best) return null
  return {
    route: best.route,
    prompt: stripLeadingTrigger(utterance, best.normTrigger),
    rawUtterance: utterance
  }
}

function extractSseChunk(dataLine: string): string {
  const trimmed = dataLine.trim()
  if (!trimmed || trimmed === '[DONE]') return ''
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (typeof parsed === 'string') return parsed
    if (parsed && typeof parsed === 'object') {
      const rec = parsed as Record<string, unknown>
      if (typeof rec.delta === 'string') return rec.delta
      if (typeof rec.text === 'string') return rec.text
      if (typeof rec.content === 'string') return rec.content
      if (typeof rec.response === 'string') return rec.response
    }
  } catch {
    // Plain-text SSE payload
  }
  return trimmed
}

async function readSseStream(
  res: StreamingResponseLike,
  onChunk?: (chunk: string) => void
): Promise<string[]> {
  const chunks: string[] = []
  const emitFromBuffer = (lines: string[]) => {
    for (const line of lines) {
      if (!line.startsWith('data:')) continue
      const piece = extractSseChunk(line.slice(5))
      if (!piece) continue
      chunks.push(piece)
      onChunk?.(piece)
    }
  }

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let pending = ''
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      pending += decoder.decode(value, { stream: true })
      const lines = pending.split(/\r?\n/)
      pending = lines.pop() ?? ''
      emitFromBuffer(lines)
    }
    pending += decoder.decode()
    if (pending) emitFromBuffer(pending.split(/\r?\n/))
    return chunks
  }

  const raw = await res.text()
  emitFromBuffer(raw.split(/\r?\n/))
  return chunks
}

function extractJsonText(raw: string): string {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'string') return parsed
    if (parsed && typeof parsed === 'object') {
      const rec = parsed as Record<string, unknown>
      for (const key of ['response', 'text', 'message', 'output', 'content']) {
        if (typeof rec[key] === 'string') return rec[key]
      }
    }
    return JSON.stringify(parsed)
  } catch {
    return raw
  }
}

export function formatCliHandoff(route: VoiceCommandRoute, prompt: string): VoiceCommandDispatchResult {
  const cli = route.target.trim()
  if (!SAFE_CLI_TARGET.test(cli)) {
    return {
      ok: false,
      kind: 'cli',
      routeId: route.id,
      error: 'Invalid CLI target name'
    }
  }
  const args = prompt ? [prompt] : []
  const escapedPrompt = prompt.replace(/"/g, '\\"')
  const argvPreview = prompt ? `${cli} "${escapedPrompt}"` : cli
  return {
    ok: true,
    kind: 'cli',
    routeId: route.id,
    cli,
    prompt,
    args,
    argvPreview
  }
}

export interface DispatchVoiceCommandOptions {
  match: MatchedVoiceCommand
  fetchImpl?: VoiceCommandFetch
  secret?: string
  now?: () => number
  timeoutMs?: number
  onChunk?: (chunk: string) => void
}

export async function dispatchVoiceCommand(
  options: DispatchVoiceCommandOptions
): Promise<VoiceCommandDispatchResult> {
  const { match } = options
  const { route, prompt } = match

  if (route.targetKind === 'cli') {
    return formatCliHandoff(route, prompt)
  }

  const validation = validateWebhookUrl(route.target)
  if (!validation.ok) {
    return {
      ok: false,
      kind: 'webhook',
      routeId: route.id,
      error: validation.reason ?? 'Invalid webhook URL'
    }
  }
  if (!options.fetchImpl) {
    return {
      ok: false,
      kind: 'webhook',
      routeId: route.id,
      error: 'Webhook transport is unavailable'
    }
  }

  const nowMs = (options.now ?? Date.now)()
  const timestampSec = Math.floor(nowMs / 1000)
  const body = JSON.stringify({
    event: 'voice.command',
    routeId: route.id,
    triggerPhrase: route.triggerPhrase,
    prompt,
    utterance: match.rawUtterance,
    timestamp: new Date(nowMs).toISOString()
  })

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream, application/json',
    'X-Metis-Event': 'voice.command',
    'X-Metis-Timestamp': String(timestampSec)
  }
  if (options.secret) {
    headers['X-Metis-Signature'] = signWebhookPayload(options.secret, timestampSec, body)
  }

  try {
    const signal = options.timeoutMs ? AbortSignal.timeout(options.timeoutMs) : undefined
    const res = await options.fetchImpl(route.target, {
      method: 'POST',
      headers,
      body,
      ...(signal ? { signal } : {})
    })
    if (!res.ok) {
      return {
        ok: false,
        kind: 'webhook',
        routeId: route.id,
        httpStatus: res.status,
        error: `HTTP ${res.status}`
      }
    }

    const contentType = (res.headers.get('content-type') ?? '').toLowerCase()
    if (contentType.includes('text/event-stream')) {
      const chunks = await readSseStream(res, options.onChunk)
      return {
        ok: true,
        kind: 'webhook',
        routeId: route.id,
        httpStatus: res.status,
        responseText: chunks.join(''),
        chunks
      }
    }

    const raw = await res.text()
    const responseText = contentType.includes('application/json') ? extractJsonText(raw) : raw
    if (responseText) options.onChunk?.(responseText)
    return {
      ok: true,
      kind: 'webhook',
      routeId: route.id,
      httpStatus: res.status,
      responseText,
      chunks: responseText ? [responseText] : []
    }
  } catch (err) {
    return {
      ok: false,
      kind: 'webhook',
      routeId: route.id,
      error: err instanceof Error ? err.message.slice(0, 200) : 'Network error'
    }
  }
}

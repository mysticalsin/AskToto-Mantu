/**
 * Lean-spawn pieces for the CLI providers (used by cli.ts, split out so that file does not grow).
 *
 * The CLIs start slowly when they load everything the owner configured for interactive use: hooks, plugins,
 * MCP servers, project instructions. An ask needs none of it, so the spawn skips it all.
 */

import type { StreamCacheUsage } from '@shared/operator'
import { CODEX_BASE_MODEL } from '@shared/providers'

/** claude-cli: no MCP servers beyond an explicit config (none), no settings files, nothing written to disk.
 *  Authentication is untouched: the login lives in the CLI's credential store, not in a settings source. */
export const LEAN_CLAUDE_ARGS = ['--strict-mcp-config', '--setting-sources', '', '--no-session-persistence']

/** codex-cli model, effort and MCP flags. A normal (fast model) ask reasons lightly; anything else gets medium.
 *  The effort value carries no quotes: the CLI reads an unparseable value as a plain string, and a quote in
 *  an arg is refused on the Windows .cmd shim path (see cmdShimSpawn). `omitModel` is the retry path. */
export function codexModelArgs(model: string, omitModel?: boolean): string[] {
  return [
    '-c',
    `model_reasoning_effort=${model === CODEX_BASE_MODEL ? 'low' : 'medium'}`,
    '-c',
    'mcp_servers={}',
    ...(model && !omitModel ? ['-m', model] : [])
  ]
}

/** Idle budget for a CLI ask. */
export function cliAskIdleMs(a: { mode: string; model: string; idleMs: number | undefined }): number | undefined {
  return a.idleMs
}

/** True when `line` is a structured event from the CLI's own JSON protocol, as opposed to free-text
 *  chatter (claude-cli's global hooks log to stdout too). Only protocol lines count as proof that the
 *  child is alive; see the watchdog ping site in runCliStream. */
export function isProtocolLine(line: string): boolean {
  try {
    const obj: unknown = JSON.parse(line)
    return typeof obj === 'object' && obj !== null
  } catch {
    return false
  }
}

/** True when a CLI error message says the requested model is not available to this account. */
export function isModelNotSupported(message: string): boolean {
  return /\bmodel\b[^\n]*\bnot supported\b/i.test(message)
}

/** codex-cli's own failure text: a turn.failed, or an error event that reports an unsupported model. Other
 *  error events are progress noise (reconnect notices) and must not end the run. */
export function codexErrorLine(line: string): string | null {
  try {
    const obj = JSON.parse(line)
    const text = (v: unknown): string => (typeof v === 'string' ? v.trim().slice(0, 500) : '')
    if (obj.type === 'turn.failed') return text(obj.error?.message) || 'the CLI reported a failed run'
    if (obj.type === 'error' && isModelNotSupported(text(obj.message))) return text(obj.message)
    return null
  } catch {
    return null
  }
}

interface FallbackOpts {
  providerId: string
  model: string
  omitModel?: boolean
  handlers: {
    onDelta: (text: string) => void
    onDone: (u: StreamCacheUsage) => void
    onError: (message: string) => void
  }
}

/**
 * Run a codex ask; when it fails before any answer text because the pinned model is not supported, run it
 * once more with the same prompt and no `-m` (the effort and MCP overrides stay). Everything else, and a
 * second failure, goes to the caller's own onError unchanged.
 */
export function withCodexModelFallback<T extends FallbackOpts>(
  opts: T,
  run: (o: T) => { abort: () => void }
): { abort: () => void } {
  if (opts.providerId !== 'codex-cli' || !opts.model || opts.omitModel) return run(opts)
  let aborted = false
  let streamed = false
  let retried = false
  let current: { abort: () => void }
  current = run({
    ...opts,
    handlers: {
      ...opts.handlers,
      onDelta: (text) => {
        streamed = true
        opts.handlers.onDelta(text)
      },
      onError: (message) => {
        if (retried || streamed || aborted || !isModelNotSupported(message)) return opts.handlers.onError(message)
        retried = true
        current = run({ ...opts, omitModel: true })
      }
    }
  })
  return {
    abort: () => {
      aborted = true
      current.abort()
    }
  }
}

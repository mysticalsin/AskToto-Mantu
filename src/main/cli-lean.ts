/**
 * Lean-spawn pieces for the CLI providers (used by cli.ts, split out so that file does not grow).
 *
 * The CLIs start slowly when they load everything the owner configured for interactive use: hooks, plugins,
 * MCP servers, project instructions. An ask needs none of it, so the spawn skips it all.
 */

import type { StreamCacheUsage } from '@shared/operator'
import { PROVIDERS, CODEX_BASE_MODEL, CODEX_THINK_MODEL } from '@shared/providers'
import { MODEL_LADDER, namingModel, rememberModel, workingModel } from '@shared/model-ladder'

/** Set by cli-warm-wiring so cli.ts's boot warm-up can start the warm session without importing it (a cycle). */
export const cliWarmHooks: { onPrewarm?: () => void } = {}

/** claude-cli: no MCP servers beyond an explicit config (none), no settings files, nothing written to disk.
 *  Authentication is untouched: the login lives in the CLI's credential store, not in a settings source. */
export const LEAN_CLAUDE_ARGS = [
  '--strict-mcp-config',
  '--setting-sources',
  '',
  '--no-session-persistence',
  // An answer needs no tools, and loading the tool set costs startup time. Never `--bare`: it skips the
  // subscription login this provider relies on.
  '--tools',
  ''
]

/** codex-cli lean flags, model, effort and MCP flags (verified on codex-cli 0.167.0). The owner's own config (hooks, skills, plugins, MCP
 *  OAuth workers) keeps `codex exec` running long after its answer, so it is ignored, as are rules and the
 *  session files; auth still comes from CODEX_HOME. A normal (cheap model) ask reasons lightly; anything else
 *  gets medium. A step-up run on the cheap model is named `model#medium` (see codexStepModel). The values carry
 *  no quotes: the CLI reads an unparseable value as a plain string, and a quote in an arg is refused on the
 *  Windows .cmd shim path (see cmdShimSpawn). */
export function codexModelArgs(model: string): string[] {
  const [id = '', effort] = model.split('#')
  return [
    '--ignore-user-config',
    '--ephemeral',
    '--ignore-rules',
    '-c',
    'features.hooks=false',
    '-c',
    `model_reasoning_effort=${effort ?? MODEL_LADDER['codex-cli']![isCodexBaseModel(id) ? 'base' : 'think'].effort}`,
    '-c',
    'mcp_servers={}',
    ...(id ? ['-m', id] : [])
  ]
}

const isCodexBaseModel = (id: string): boolean => !!MODEL_LADDER['codex-cli']?.base.ids.includes(id)

/** The step-up model needs codex-cli 0.159.0; an older or unreadable version thinks harder on the cheap model. */
export function codexStepModel(model: string, version: string | undefined): string {
  if (model !== CODEX_THINK_MODEL) return model
  const [, major = 0, minor = 0] = (/(\d+)\.(\d+)\.\d+/.exec(version ?? '') ?? []).map(Number)
  return major > 0 || minor >= 159 ? model : `${CODEX_BASE_MODEL}#medium`
}

/** The one retry after a refusal. A normal question stays on a cheap model; a step-up goes to the cheap model with
 *  more effort. None for a model outside the ladder. */
export function codexSiblingModel(model: string): string {
  const [id = '', effort] = model.split('#')
  const [cheap, spare = ''] = MODEL_LADDER['codex-cli']!.base.ids
  if (id === CODEX_THINK_MODEL) return `${cheap}#medium`
  if (id === cheap) return effort ? `${spare}#${effort}` : spare
  return ''
}

/** A normal question to a CLI provider (its fast model) that has printed nothing for this long fails over. */
const BASE_CLI_IDLE_MS = 25_000

/** Idle budget for a CLI ask: the caller's, capped at 25 s for a normal question answered by the fast model.
 *  Think/deep models, recaps, summaries and vision keep the caller's budget. */
export function cliAskIdleMs(a: { mode: string; model: string; idleMs: number | undefined }): number | undefined {
  const base = a.mode === 'answer' && (isCodexBaseModel(a.model) || a.model === PROVIDERS['claude-cli'].fastModel)
  return base ? Math.min(a.idleMs ?? BASE_CLI_IDLE_MS, BASE_CLI_IDLE_MS) : a.idleMs
}

/** codex-cli's end-of-run marker. It prints it right after the answer, but the process can linger after it. */
export function codexResultLine(line: string): boolean {
  try {
    return JSON.parse(line).type === 'turn.completed'
  } catch {
    return false
  }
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

/** True for a codex event that starts more work: a new item other than the message itself, or a reasoning line.
 *  A turn can hold several `agent_message` items, so an early one is not the answer when this follows it. */
export function codexStartsNewWork(line: string): boolean {
  try {
    const obj = JSON.parse(line)
    const type: unknown = obj.item?.type
    const startedOther = obj.type === 'item.started' && type !== 'agent_message'
    return startedOther || (obj.type === 'item.completed' && type === 'reasoning')
  } catch {
    return false
  }
}

/** codex-cli's stream ends: `turn.completed` finishes the ask at once (the process can linger after it),
 *  a failed turn reports its error, and a stall after a delta still completes the ask unless new work started
 *  after that delta (see codexStartsNewWork): then it fails over as a timeout. */
export const CODEX_STREAM = {
  isResultLine: codexResultLine,
  errorResultLine: codexErrorLine,
  startsNewWork: codexStartsNewWork
}

interface FallbackOpts {
  providerId: string
  model: string
  handlers: {
    onDelta: (text: string) => void
    onDone: (u: StreamCacheUsage, completion?: { status: 'complete'; model?: string }) => void
    onError: (message: string) => void
  }
}

/**
 * Run a codex ask; when it fails before any answer text because the pinned model is not supported, run it
 * once more with the same prompt and the sibling approved model (remembered for the session once it answers) (an empty model id still omits `-m`). Everything
 * else, a model with no sibling and a second failure go to the caller's own onError unchanged.
 */
export function withCodexModelFallback<T extends FallbackOpts>(
  opts: T,
  run: (o: T) => { abort: () => void }
): { abort: () => void } {
  if (opts.providerId !== 'codex-cli' || !opts.model) return run(opts)
  const model = workingModel(opts.providerId, opts.model)
  const sibling = codexSiblingModel(model)
  let aborted = false
  let streamed = false
  let retried = false
  let current: { abort: () => void }
  const attempt: T = {
    ...opts,
    model,
    handlers: {
      ...namingModel(opts.handlers, opts.model, model),
      onDelta: (text) => {
        if (retried && !streamed) rememberModel(opts.providerId, opts.model, sibling)
        streamed = true
        opts.handlers.onDelta(text)
      },
      onError: (message) => {
        if (retried || streamed || aborted || !sibling || !isModelNotSupported(message)) {
          return opts.handlers.onError(message)
        }
        retried = true
        const { onDone } = namingModel(opts.handlers, opts.model, sibling)
        current = run({ ...attempt, model: sibling, handlers: { ...attempt.handlers, onDone } })
      }
    }
  }
  current = run(attempt)
  return {
    abort: () => {
      aborted = true
      current.abort()
    }
  }
}

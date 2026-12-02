import { runCliStream } from '../cli'
import { warmCli } from '../cli-warm-wiring'
import { cliAskIdleMs } from '../cli-lean'
import { type StreamOptions, type StreamHandle, userText } from './shared'

/** CLI providers (claude-cli, codex-cli) — spawn the local binary, no API key required. */
export function streamCli(opts: StreamOptions): StreamHandle {
  // Flatten conversation history + current turn into a single prompt string.
  const prompt = [
    ...opts.req.history.map((t) => `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.content}`),
    userText(opts.req)
  ].join('\n\n')
  const ask = {
    providerId: opts.providerId,
    model: opts.model,
    system: opts.system,
    prompt,
    // per-tier budget: live suggest must fail over fast, not block 120s; a silent base-tier ask fails over at 25s
    idleMs: cliAskIdleMs({ mode: opts.req.mode, model: opts.model, idleMs: opts.idleMs }),
    handlers: opts.handlers
  }
  // tryAsk starts one warm child when this ask needs one and the gate allows it, then uses it
  // only if that child is already ready. A demand here would cancel that launch and start another.
  return warmCli.tryAsk(ask) ?? runCliStream(ask)
}

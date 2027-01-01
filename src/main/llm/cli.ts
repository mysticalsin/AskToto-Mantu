import { runCliStream, detectCli, type RunCliStreamOpts } from '../cli'
import { warmCli } from '../cli-warm-wiring'
import { cliAskIdleMs, codexStepModel } from '../cli-lean'
import { namingModel } from '@shared/model-ladder'
import { CODEX_THINK_MODEL } from '@shared/providers'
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
    background:
      (opts.req.outputIntent ?? 'direct') !== 'direct' || opts.req.mode === 'recap' || opts.req.mode === 'summary',
    handlers: opts.handlers
  }
  if (opts.providerId === 'codex-cli' && opts.model === CODEX_THINK_MODEL) return runCodexStepUp(ask)
  return spawnCli(ask)
}

/**
 * tryAsk starts one warm child when this ask needs one and the gate allows it, then uses it only if that child is
 * already ready (a demand here would cancel that launch and start another). On a weak PC it also holds the cap.
 */
function spawnCli(ask: RunCliStreamOpts): StreamHandle {
  return warmCli.tryAsk(ask) ?? runCliStream(ask)
}

/** One `codex --version` per app run: an upgrade takes effect at the next start, which costs no ask anything. */
let codexVersion: Promise<string | undefined> | undefined

/** A version check that has not answered by now counts as an old CLI. */
const CODEX_VERSION_MS = 3000

/** The step-up model needs a recent codex-cli, so the version is read before the spawn. */
function runCodexStepUp(ask: RunCliStreamOpts): StreamHandle {
  let aborted = false
  let handle: StreamHandle | undefined
  codexVersion ??= detectCli('codex-cli').then(
    (r) => r.version,
    () => undefined
  )
  const noAnswer = new Promise<undefined>((done) => setTimeout(done, CODEX_VERSION_MS, undefined))
  void Promise.race([codexVersion, noAnswer]).then((version) => {
    if (aborted) return
    const model = codexStepModel(ask.model, version)
    handle = spawnCli({ ...ask, model, handlers: namingModel(ask.handlers, ask.model, model) })
  })
  return {
    abort: () => {
      aborted = true
      handle?.abort()
    }
  }
}

/**
 * Benchmark driver for the CLI answer path (benchmark only, never imported by production code).
 * Runs the real `runCliStream` against the installed claude CLI with a tiny prompt and prints one JSON line
 * per run: ms from submit to the first handler event and to the terminal event.
 *
 *   node cli-latency-driver.mjs <label> <runs> <gapMs> [preWaitMs] [warm]
 *
 * `gapMs` is the pause between runs (0 = back to back); `preWaitMs` is idle time before the first run (lets a
 * warm session finish starting, as it would between app start and the first question).
 */
import { runCliStream, type RunCliStreamOpts } from '../../src/main/cli'
import { WarmCli } from '../../src/main/cli-warm'

const [label = 'run', runsArg = '5', gapArg = '0', preArg = '0', modeArg = ''] = process.argv.slice(2)
const warm =
  modeArg === 'warm'
    ? new WarmCli({ gate: { eligible: () => true, generation: () => 'bench' }, stopOnLimit: false })
    : null
const runs = Number(runsArg)
const gapMs = Number(gapArg)
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function once(i: number): Promise<void> {
  return new Promise((resolve) => {
    const t0 = performance.now()
    let first = -1
    let text = ''
    let path = ''
    const stamp = (): void => {
      if (first < 0) first = performance.now() - t0
    }
    const finish = (outcome: string, extra: string): void => {
      const total = performance.now() - t0
      console.log(
        JSON.stringify({ label, run: i + 1, path, firstMs: Math.round(first), totalMs: Math.round(total), outcome, extra })
      )
      resolve()
    }
    const ask: RunCliStreamOpts = {
      providerId: 'claude-cli',
      model: 'haiku',
      system: '',
      prompt: 'Reply with exactly: ok',
      idleMs: 60_000,
      handlers: {
        onDelta: (t) => {
          stamp()
          text += t
        },
        onDone: () => finish('done', text.slice(0, 40)),
        onError: (m) => {
          stamp()
          finish('error', m.slice(0, 80))
        }
      }
    }
    // The app's own routing (llm/cli.ts): the warm child when one is ready, else the one-shot spawn.
    const viaWarm = warm?.tryAsk(ask) ?? null
    if (!viaWarm) runCliStream(ask)
    path = viaWarm ? 'warm' : 'one-shot'
  })
}

async function main(): Promise<void> {
  if (warm) warm.prewarm('haiku')
  await sleep(Number(preArg))
  for (let i = 0; i < runs; i++) {
    if (i > 0 && gapMs > 0) await sleep(gapMs)
    await once(i)
  }
  process.exit(0)
}
void main()

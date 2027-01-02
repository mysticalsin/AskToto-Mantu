/** How a build of the notes graph ended, in words for the person. Kept out of graphify.ts. */
import { mainLog } from './logger'

/**
 * The runner's result line. A run that fails says why on that line and then exits with 1, which makes execFile reject
 * with the whole command, its folders and the tool's own output as the message.
 */
export async function runnerLine(run: Promise<{ stdout: string }>): Promise<string> {
  const { stdout } = await run.catch((failed: { stdout?: string; killed?: boolean }) => {
    if (failed.killed || !failed.stdout?.trim()) throw failed
    return { stdout: failed.stdout }
  })
  return stdout.trim().split('\n').filter(Boolean).pop() || '{}'
}

const NO_NOTES = 'There are no notes to build a graph from yet.'
/** How the errors of resources/graphify_runner.py begin. The rest of them can hold folders and the names of notes. */
const KNOWN: ReadonlyArray<readonly [begins: string, sentence: string]> = [
  ['No notes found', NO_NOTES],
  ['notes folder not found', NO_NOTES],
  [
    'graphify import failed',
    'The knowledge-graph tool is installed but did not start. Install graphifyy again, then reopen Settings.'
  ],
  [
    'extraction',
    'The AI returned nothing the graph could be built from. Check its connection in Settings, AI tab, then select Rebuild now.'
  ]
]

/** A sentence for the card. The log gets the kind of failure, never the tool's words. */
export function graphFailure(error: unknown): string {
  const known = KNOWN.find(([begins]) => typeof error === 'string' && error.startsWith(begins))
  const { code, signal, killed } = (error instanceof Error ? error : {}) as NodeJS.ErrnoException & {
    signal?: string
    killed?: boolean
  }
  mainLog.warn('[graphify] build failed:', known ? known[0] : { code, signal, killed })
  if (known) return known[1]
  return killed
    ? 'Building the graph took too long and was stopped. Select Rebuild now to try again.'
    : 'The graph could not be built. Select Rebuild now to try again.'
}

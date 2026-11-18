/**
 * The transcript polish pass over a finished import's lines.
 * Stub: nothing calls it yet, so today's behaviour is unchanged.
 */
import type { Settings, TranscriptLine } from '@shared/ipc'
import type { createStream } from './llm'
import type { BackgroundRouteDeps } from './llm/background-route'

export interface ImportPolishDeps extends BackgroundRouteDeps {
  getSettings: () => Settings
  createStream: typeof createStream
  entityNames: () => string[]
  logWarn: (message: string) => void
  onPolished: (lineCount: number) => void
}

export async function runImportPolish(lines: TranscriptLine[], _deps: ImportPolishDeps): Promise<TranscriptLine[]> {
  return lines
}

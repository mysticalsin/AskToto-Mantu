/**
 * MQA-235: the transcript polish pass over a finished import's lines: stutter/punctuation cleanup,
 * never a paraphrase, per-line, order-preserving (polish.ts owns the prompt + strict parsing).
 *
 * Redaction rule, decided not defaulted: with `redactSensitive` ON, a polish would ship the raw
 * transcript off-device, and redacting first would write REDACTED text into the saved transcript (the
 * polish output replaces the lines, unlike the recap, which only derives from them). So under
 * redaction the pass does not run at all. Fail-open everywhere: any fault keeps the raw lines.
 *
 * Providers come from the company route (connected CLIs, then the Operator), never a personal key.
 */
import type { Settings, TranscriptLine } from '@shared/ipc'
import type { createStream } from './llm'
import { backgroundStreamFields, pickBackgroundCandidates, type BackgroundRouteDeps } from './llm/background-route'
import { buildPolishPrompt, parsePolishResponse, polishBatches, type PolishLine } from './polish'

export interface ImportPolishDeps extends BackgroundRouteDeps {
  getSettings: () => Settings
  createStream: typeof createStream
  /** The org's known people/account names, so the polish can correct near-miss transcriptions. */
  entityNames: () => string[]
  logWarn: (message: string) => void
  onPolished: (lineCount: number) => void
}

export async function runImportPolish(lines: TranscriptLine[], deps: ImportPolishDeps): Promise<TranscriptLine[]> {
  const settings = deps.getSettings()
  const candidates = settings.redactSensitive
    ? []
    : pickBackgroundCandidates(settings, { capability: 'recap', tier: 'base' }, deps)
  if (!candidates.length) return lines

  const out = [...lines]
  const asPolish = (l: TranscriptLine): PolishLine => ({
    speaker: l.name || l.speaker,
    t: new Date(l.t).toISOString().slice(11, 19),
    text: l.text
  })
  // polishBatches slices are contiguous and ordered: track the running offset directly.
  let offset = 0
  // MQA-239: capped small on purpose: a kitchen-sink list dilutes the rule. The decode-time alternative was
  // spiked and rejected (it splices names into unrelated speech; see polish.ts).
  const entityNames = deps.entityNames()
  // Batches of 8, not the module default 24: live runs showed a 24-line French batch's JSON answer
  // (3000+ chars) frequently arrives truncated/malformed, and strict parsing rightly rejects it.
  // Short outputs parse; a batch that still fails is split in half and each half retried once, and
  // ONLY the finally-unparseable slice keeps its raw lines: one bad batch no longer costs the meeting.
  const polishOne = async (batch: PolishLine[]): Promise<string[] | null> => {
    const prompt = buildPolishPrompt(batch, entityNames)
    for (const candidate of candidates) {
      try {
        const raw = await new Promise<string>((resolvePolish, rejectPolish) => {
          let text = ''
          deps.createStream({
            ...backgroundStreamFields(candidate),
            temperature: 0,
            idleMs: 120_000,
            freshConversation: true,
            system:
              'You clean up raw speech-to-text transcript lines. Follow the instructions in the user message exactly and output only the JSON array.',
            // mode 'answer', deliberately: 'summary' makes userText() build a summarize-the-transcript
            // scaffold and DISCARD the prompt, so the model answered an empty summary request.
            // 'answer' passes the prompt through verbatim, which is the whole job here.
            req: { id: `import-polish-${Date.now()}`, mode: 'answer', prompt, history: [] },
            handlers: {
              onDelta: (delta) => {
                text += delta
              },
              onDone: () => resolvePolish(text),
              onError: (error) => rejectPolish(new Error(String(error)))
            }
          })
        })
        const cleaned = parsePolishResponse(raw, batch.length)
        if (cleaned) return cleaned
        deps.logWarn(
          `[polish] ${candidate.provider} answered but the response did not parse (len ${raw.length}): ${raw.slice(0, 160)}`
        )
      } catch (e) {
        deps.logWarn(`[polish] ${candidate.provider} failed: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
    return null
  }
  const applyCleaned = (cleaned: string[], at: number, count: number): void => {
    for (let i = 0; i < count; i++) {
      const next = cleaned[i]?.trim()
      if (next) out[at + i] = { ...out[at + i], text: next }
    }
  }
  for (const batch of polishBatches(lines.map(asPolish), 8)) {
    const cleaned = await polishOne(batch)
    if (cleaned) {
      applyCleaned(cleaned, offset, batch.length)
    } else if (batch.length > 1) {
      const mid = Math.ceil(batch.length / 2)
      const first = await polishOne(batch.slice(0, mid))
      if (first) applyCleaned(first, offset, mid)
      const second = await polishOne(batch.slice(mid))
      if (second) applyCleaned(second, offset + mid, batch.length - mid)
      if (!first || !second) deps.logWarn('[polish] a split batch still failed: its lines stay raw')
    } else {
      deps.logWarn('[polish] single-line batch unparseable: line stays raw')
    }
    offset += batch.length
  }
  deps.onPolished(out.length)
  return out
}

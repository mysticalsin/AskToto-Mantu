/**
 * summarise.ts: the one model call behind the brief. It rides the coach's own route: base (Haiku-class) tier, a short
 * deadline, a connected command line tool first, never a local-only organisation's cloud, and never Opus. What it is
 * sent is public source text only (title, snippet, date, link); no transcript, title or address is ever part of it.
 */
import { policyCapabilityFor } from '@shared/capability-router'
import { coachRoute, type CoachCallDeps } from '../live-coach'
import { runTranscriptCompletion } from '../../import-recap'
import { INTEL_SYSTEM_PROMPT, intelUserPrompt, type SummariseItem } from './compose'

const DEADLINE_MS = 8_000

export function createIntelSummarise(deps: CoachCallDeps): (items: SummariseItem[]) => Promise<string> {
  return async (items) => {
    const { candidates } = coachRoute(deps)
    if (candidates.length === 0) throw new Error('no provider')
    return runTranscriptCompletion(
      {
        reqId: `intel-${Date.now()}`,
        system: INTEL_SYSTEM_PROMPT,
        transcript: intelUserPrompt(items),
        idleMs: DEADLINE_MS,
        disableThinking: true,
        maxOutputTokens: 700,
        policyCapability: policyCapabilityFor('suggest') ?? 'askChat',
        candidates,
        label: 'Company intel',
        noneMessage: 'No AI provider is ready for company intel. Headlines are shown as they are.',
        signal: AbortSignal.timeout(DEADLINE_MS + 2_000)
      },
      deps
    )
  }
}

import { INTEL_CUE_GAP_MS, extractCompanyMentions, intelCue, type IntelBrief } from '@shared/live-coach/company-intel'
import type { CoachCue } from '@shared/live-coach/types'
import type { TranscriptLine } from '@shared/transcript-line'

/** How often the page asks main what it holds. Main answers from its cache, so this is cheap. */
export const INTEL_POLL_MS = 20_000
/** A cue the arbiter has not shown within this is stale, and let go. */
const CUE_HOLD_MS = 60_000
/** While the model is on, one context line after this much silence, then no more timed dumps. */
const WARM_SILENCE_MS = 90_000
const LINES_READ = 40

export interface IntelFeedApi {
  intelCues?(request: { meetingStartedAt: number; mentions: string[] }): Promise<IntelBrief | null>
}

export interface IntelFeedTick {
  meetingStartedAt: number
  lines: readonly TranscriptLine[]
  now: number
}

/**
 * Company-intel cues for the coach. It asks main what is already known about the company on the other side (company
 * names heard in the call go out as names only, never a line), keeps the cited bullets, and offers at most one as a
 * context cue at a time, and no more than one in two minutes. The arbiter's own rules (one at a time, Used it, Skip,
 * quiet) apply on top. A bullet is offered once.
 */
export function createCompanyIntelFeed(api: IntelFeedApi) {
  let epoch = 0
  let lastPollAt = Number.NEGATIVE_INFINITY
  let polling = false
  let lastMadeAt = Number.NEGATIVE_INFINITY
  let held: CoachCue | null = null
  let bullets: IntelBrief['bullets'] = []
  let warmUsed = false
  const offered = new Set<string>()

  return {
    tick(input: IntelFeedTick): void {
      if (!api.intelCues || polling || input.now - lastPollAt < INTEL_POLL_MS) return
      lastPollAt = input.now
      polling = true
      const mine = epoch
      const mentions = extractCompanyMentions(input.lines.slice(-LINES_READ), 3)
      void api.intelCues({ meetingStartedAt: input.meetingStartedAt, mentions }).then(
        (brief) => {
          if (mine !== epoch) return
          polling = false
          bullets = brief?.bullets ?? []
        },
        () => {
          if (mine === epoch) polling = false
        }
      )
    },
    /**
     * At most one cue. With the model on, skip the two-minute dump: at most one warm line after a long silence.
     * With the model off, keep the cited fallback, one bullet each two minutes.
     */
    cues(now: number, gate?: { modelAvailable?: boolean; silentForMs?: number }): CoachCue[] {
      if (held && now - held.createdAtMs > CUE_HOLD_MS) held = null
      if (held) return [held]
      const modelOn = gate?.modelAvailable === true
      if (modelOn) {
        if (warmUsed || (gate?.silentForMs ?? 0) < WARM_SILENCE_MS) return []
      } else if (now - lastMadeAt < INTEL_CUE_GAP_MS) {
        return []
      }
      for (const b of bullets) {
        const cue = intelCue(b, now)
        if (offered.has(cue.key)) continue
        offered.add(cue.key)
        lastMadeAt = now
        held = cue
        if (modelOn) warmUsed = true
        return [cue]
      }
      return []
    },
    /** A new meeting, or the coach stopping: forget everything and drop any answer still on its way. */
    reset(): void {
      epoch += 1
      lastPollAt = Number.NEGATIVE_INFINITY
      polling = false
      lastMadeAt = Number.NEGATIVE_INFINITY
      held = null
      bullets = []
      warmUsed = false
      offered.clear()
    }
  }
}

export type CompanyIntelFeed = ReturnType<typeof createCompanyIntelFeed>

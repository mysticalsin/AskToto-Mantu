import {
  actionCueFor,
  coachSourceTerms,
  sourceTipCue,
  type CoachSourceStatus,
  type CoachSourceTip
} from '@shared/live-coach/sources'
import type { CaptureItem, CoachCue } from '@shared/live-coach/types'

/** The least time between two questions to the connections: the coach is real time, and main caches per meeting too. */
export const SOURCE_QUERY_GAP_MS = 15_000
const LIST_EVERY_MS = 30_000
/** A cue the arbiter has not shown within this is stale, and let go. */
const CUE_HOLD_MS = 60_000

export interface SourceFeedApi {
  sourcesList?(): Promise<CoachSourceStatus[]>
  sourcesQuery?(request: {
    meetingStartedAt: number
    company: string | null
    topics: string[]
  }): Promise<CoachSourceTip[]>
}

export interface SourceFeedTick {
  meetingStartedAt: number
  company: string | null
  captures: readonly CaptureItem[]
  now: number
}

/** `source:<id>:...` for a tip, `source:action:<id>:...` for an action: the connection a cue came from. */
const cueSource = (cue: CoachCue): string => {
  const parts = cue.key.split(':')
  return parts[1] === 'action' ? parts[2] : parts[1]
}

/**
 * Holds the cues that come from the connections the person allowed: a reference or context line read through main (one
 * question at most every 15 s, only when a readable connection is connected and switched on), and a suggested action
 * for each promise you made. It holds no way to write: an action cue is a proposal, sent only by `confirmCueAction`.
 * Cues are made once and kept stable, so the arbiter's own rules (freshness, one at a time, Skip) apply to them.
 */
export function createCoachSourceFeed(api: SourceFeedApi) {
  let epoch = 0
  let list: CoachSourceStatus[] = []
  let listed = false
  let listAt = Number.NEGATIVE_INFINITY
  let listing = false
  let lastQuery = ''
  let lastQueryAt = Number.NEGATIVE_INFINITY
  let asking = false
  /** The clock of the last tick, so a cue made when an answer lands is dated by the same clock the ticks use. */
  let clock = 0
  const held = new Map<string, CoachCue>()
  const actionSeen = new Set<number>()

  const live = (id: string): boolean => list.some((s) => s.id === id && s.connected && s.allowed)

  function refreshList(): void {
    if (listing || !api.sourcesList) return
    listing = true
    const mine = epoch
    void api.sourcesList().then(
      (rows) => {
        if (mine !== epoch) return
        listing = false
        list = rows
        listed = true
        for (const [key, cue] of held) if (!live(cueSource(cue))) held.delete(key)
      },
      () => {
        if (mine === epoch) listing = false
      }
    )
  }

  return {
    tick(input: SourceFeedTick): void {
      clock = input.now
      if (input.now - listAt >= LIST_EVERY_MS) {
        listAt = input.now
        refreshList()
      }
      if (!listed) return
      for (const capture of input.captures) {
        if (actionSeen.has(capture.t)) continue
        const cue = actionCueFor(capture, list, input.now)
        if (!cue) continue
        actionSeen.add(capture.t)
        held.set(cue.key, cue)
      }
      if (asking || !api.sourcesQuery || !list.some((s) => s.role === 'read' && s.connected && s.allowed)) return
      const terms = coachSourceTerms({ company: input.company, captures: input.captures })
      if (!terms) return
      const key = JSON.stringify(terms)
      if (key === lastQuery || input.now - lastQueryAt < SOURCE_QUERY_GAP_MS) return
      lastQuery = key
      lastQueryAt = input.now
      asking = true
      const mine = epoch
      const done = (tips: CoachSourceTip[]): void => {
        if (mine !== epoch) return
        asking = false
        const at = clock
        for (const tip of tips) {
          if (!live(tip.sourceId)) continue
          const label = list.find((s) => s.id === tip.sourceId)?.label
          const cue = sourceTipCue(tip, at, label)
          if (!held.has(cue.key)) held.set(cue.key, cue)
        }
      }
      void api
        .sourcesQuery({ meetingStartedAt: input.meetingStartedAt, company: terms.company, topics: terms.topics })
        .then(done, () => done([]))
    },
    /** The held cues, the stale ones let go. */
    cues(now: number): CoachCue[] {
      for (const [key, cue] of held) if (now - cue.createdAtMs > CUE_HOLD_MS) held.delete(key)
      return [...held.values()]
    },
    /** A new meeting (or the coach stopping): forget everything, and drop any answer still on its way. */
    reset(): void {
      epoch += 1
      list = []
      listed = false
      listAt = Number.NEGATIVE_INFINITY
      listing = false
      lastQuery = ''
      lastQueryAt = Number.NEGATIVE_INFINITY
      asking = false
      held.clear()
      actionSeen.clear()
    }
  }
}

export type CoachSourceFeed = ReturnType<typeof createCoachSourceFeed>

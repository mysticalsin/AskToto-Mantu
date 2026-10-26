import type { Participant, TranscriptChunk } from '../core/types'

export interface KeyPoint {
  topic: string
  /** Roster name, or null when the summariser named nobody on the roster. */
  speaker: string | null
  text: string
}
export interface ActionItem {
  text: string
  /** Roster name, or null (rendered "Unassigned") when no roster name matches. */
  owner: string | null
}
export interface MeetingNotes {
  overview: string
  keyPoints: KeyPoint[]
  actionItems: ActionItem[]
}

export interface SummarizerInput {
  segments: TranscriptChunk[]
  rosterNames: string[]
}
/** The recap path Métis already uses, behind a port. Tests inject a deterministic fake; no model calls here. */
export interface Summarizer {
  summarize(input: SummarizerInput): Promise<{
    overview: string
    keyPoints: { topic: string; speaker?: string | null; text: string }[]
    actionItems: { text: string; owner?: string | null }[]
  }>
}

function matchRoster(name: string | null | undefined, rosterNames: string[]): string | null {
  if (!name) return null
  const want = name.trim().toLowerCase()
  if (!want) return null
  const exact = rosterNames.find((r) => r.toLowerCase() === want)
  if (exact) return exact
  // "Ada" -> "Ada Example", only when it is unambiguous.
  const partial = rosterNames.filter((r) => r.toLowerCase().split(/\s+/).includes(want))
  return partial.length === 1 ? partial[0] : null
}

export async function buildNotes(
  summarizer: Summarizer,
  segments: TranscriptChunk[],
  roster: Participant[]
): Promise<MeetingNotes> {
  const rosterNames = roster.filter((p) => !p.isBot).map((p) => p.name)
  const ordered = [...segments].sort((a, b) => a.startMs - b.startMs || a.seq - b.seq)
  const raw = await summarizer.summarize({ segments: ordered, rosterNames })
  return {
    overview: raw.overview.trim(),
    keyPoints: raw.keyPoints.map((k) => ({
      topic: k.topic.trim(),
      speaker: matchRoster(k.speaker, rosterNames),
      text: k.text.trim()
    })),
    actionItems: raw.actionItems.map((a) => ({
      text: a.text.trim(),
      owner: matchRoster(a.owner, rosterNames)
    }))
  }
}

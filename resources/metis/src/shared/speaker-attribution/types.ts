/** Normalized meeting-window facts. Platform collectors fill this; the parser never sees pixels. */

export type MeetingApp = 'teams' | 'zoom' | 'meet' | 'unknown'

export type MeetingPlatform = 'darwin' | 'win32' | 'other'

export interface MeetingUiNode {
  role?: string
  name?: string
  description?: string
  value?: string
  /** Set when the collector already saw a speaking description on this node. */
  speaking?: boolean
  children?: MeetingUiNode[]
}

export interface MeetingUiSnapshot {
  atMs: number
  platform?: MeetingPlatform
  appHint?: MeetingApp
  title?: string
  nodes?: MeetingUiNode[]
}

export type SpeakerObservationKind = 'caption' | 'tile'

/** One name-bearing sample. Roster names are stored separately and never mean "talking now". */
export interface SpeakerObservation {
  atMs: number
  kind: SpeakerObservationKind
  name: string
  /** Caption words. Absent for an active-speaker tile. */
  text?: string
}

export interface ParsedMeetingUi {
  app: MeetingApp
  roster: string[]
  observations: SpeakerObservation[]
}

export interface AttributionTurn {
  speaker: 'you' | 'them' | 'unknown'
  cluster: string
  startMs: number
  endMs: number
  text: string
}

export interface ClusterBinding {
  name: string
  votes: number
}

export interface AttributionState {
  observations: readonly SpeakerObservation[]
  roster: readonly string[]
  bindings: Map<string, ClusterBinding>
}

export interface AttributionHit {
  name: string | null
  source: 'caption' | 'tile' | 'binding' | null
}

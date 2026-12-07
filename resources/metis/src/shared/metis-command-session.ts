/**
 * Métis command session state machine (pure).
 * Trusted command capture can create one typed proposal; it cannot execute it.
 */
import { commandChannelRecord, mayProposeActions } from './context-authority'
import { commandContextHash, createCommandProposal, type CommandProposal } from './metis-command-proposal'
import { parseMetisCommandTranscript, type ParseSnapshot } from './metis-command-parse'

export type MetisCommandPhase = 'idle' | 'waking' | 'listening' | 'executing' | 'deactivating'
export const METIS_PILL_HI = 'Hi Métis'
export const METIS_PILL_LISTENING = "Hi Métis, I'm listening..."

function foldCharacter(character: string): string {
  return character
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\u2018\u2019\u201A\u2032]/g, "'")
    .toLowerCase()
    .replace(/[^a-z0-9\s']/g, ' ')
}

function foldSpeech(text: string): string {
  let folded = ''
  for (const character of text) folded += foldCharacter(character)
  return folded.replace(/\s+/g, ' ').trim()
}

const END_RE = /\b(thank you|thanks metis|thanks|that'll be all|that will be all|stop listening)\b/

function transcriptContainsEndPhrase(text: string): boolean {
  return END_RE.test(foldSpeech(text))
}

export type MetisChimeKind = 'none' | 'single' | 'double'
export type MetisCommandUiCopy = typeof METIS_PILL_HI | typeof METIS_PILL_LISTENING | string
export type MetisProposalPhase = MetisCommandPhase | 'awaiting-confirmation'

export interface MetisCommandSessionState {
  phase: MetisProposalPhase
  active: boolean
  pillVisible: boolean
  pillCopy: MetisCommandUiCopy
  liveTranscript: string
  proposal?: CommandProposal
  chime: MetisChimeKind
  lastParse: ParseSnapshot | null
  reason?: string
}

export function idleMetisCommandSession(): MetisCommandSessionState {
  return {
    phase: 'idle',
    active: false,
    pillVisible: false,
    pillCopy: METIS_PILL_HI,
    liveTranscript: '',
    chime: 'none',
    lastParse: null
  }
}

export type MetisCommandEvent =
  | {
      type: 'transcript'
      text: string
      /** Only the main-owned command capture may provide this literal source. */
      channel: 'meeting' | 'command'
      sessionId?: string
      utteranceRevision?: number
      contextHash?: string
      now?: number
    }
  | { type: 'stop' }
  | { type: 'cancel' }
  | { type: 'proposal_expired'; proposalId: string; now?: number }
  | { type: 'tick_listening_copy' }

function proposalFor(event: Extract<MetisCommandEvent, { type: 'transcript' }>, snapshot: ParseSnapshot) {
  const candidate = snapshot.candidates[0]
  if (!candidate || snapshot.negation) return undefined
  return createCommandProposal({
    sessionId: event.sessionId ?? 'trusted-command',
    utteranceRevision: event.utteranceRevision ?? 0,
    contextHash: event.contextHash ?? commandContextHash(event.text),
    request: candidate.request,
    now: event.now
  })
}

function listeningState(
  prev: MetisCommandSessionState,
  event: Extract<MetisCommandEvent, { type: 'transcript' }>,
  snapshot: ParseSnapshot,
  reason?: string
): MetisCommandSessionState {
  const proposal = proposalFor(event, snapshot)
  return {
    ...prev,
    phase: proposal ? 'awaiting-confirmation' : 'listening',
    active: true,
    pillVisible: true,
    pillCopy: prev.pillCopy === METIS_PILL_HI ? METIS_PILL_HI : METIS_PILL_LISTENING,
    liveTranscript: event.text,
    proposal,
    chime: 'none',
    lastParse: snapshot,
    reason
  }
}

/** Advance session. Meeting transcripts never activate or create proposals. */
export function reduceMetisCommandSession(
  prev: MetisCommandSessionState,
  event: MetisCommandEvent
): MetisCommandSessionState {
  if (event.type === 'stop' || event.type === 'cancel') {
    // Nothing to stop: idle, or already deactivating (the chime already played).
    if (!prev.active) return { ...prev, chime: 'none' }
    return {
      ...idleMetisCommandSession(),
      phase: 'deactivating',
      chime: 'double',
      reason: event.type === 'stop' ? 'local_stop' : 'cancelled'
    }
  }

  if (event.type === 'proposal_expired') {
    if (!prev.proposal || prev.proposal.id !== event.proposalId) return prev
    return { ...prev, phase: 'listening', proposal: undefined, reason: 'proposal_expired', chime: 'none' }
  }

  if (event.type === 'tick_listening_copy') {
    if (!prev.active) return prev
    return { ...prev, pillCopy: METIS_PILL_LISTENING, chime: 'none' }
  }

  // Meeting audio is content (another speaker's words): it carries no authority, so it never proposes or
  // activates anything (R124). Only the main-owned command capture is the owner speaking.
  if (!mayProposeActions(commandChannelRecord(event.channel, event.text))) return prev

  if (transcriptContainsEndPhrase(event.text)) {
    // "Thanks" with no session open ends nothing: no phase change, no chime.
    if (!prev.active) return { ...prev, chime: 'none' }
    return {
      ...idleMetisCommandSession(),
      phase: 'deactivating',
      chime: 'double',
      liveTranscript: event.text,
      reason: 'thank_you'
    }
  }

  const snapshot = parseMetisCommandTranscript(event.text)
  if (!prev.active) {
    // A name by itself does not open a session. An explicit command on the main-owned capture does.
    if (!snapshot.candidates.length && !snapshot.provisional.length) {
      return { ...prev, chime: 'none' }
    }
    const proposal = proposalFor(event, snapshot)
    return {
      phase: proposal ? 'awaiting-confirmation' : 'waking',
      active: true,
      pillVisible: true,
      pillCopy: METIS_PILL_HI,
      liveTranscript: event.text,
      proposal,
      chime: 'single',
      lastParse: snapshot,
      reason: 'command'
    }
  }

  // Every trusted partial supersedes the prior proposal. Parsing supplies candidates, never authority.
  return listeningState(prev, event, snapshot, snapshot.negation ? 'cancelled' : undefined)
}

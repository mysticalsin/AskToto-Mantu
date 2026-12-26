import type { RecapStatus } from '@shared/recap-status'
import type { AnswerState } from '../state'
import { recapFileIdentity } from './recap-write-coordinator'

export interface ReviewRecapInput {
  /** The past meeting open in Review, or null for a just-ended live session. */
  pastMeeting: { file: string; recap?: string; recapStatus?: RecapStatus } | null
  /** The just-ended meeting's own file, once it has one. */
  savedPath?: string | null
  /** The saved-meeting file an in-flight recapGen run will persist its result to. */
  recapGenTargetFile: string | null | undefined
  /** recapGen's current answer. */
  recapGenAnswer: AnswerState | null
  /** The generation token set synchronously when the current recapGen run started. */
  recapGenRunId: string
  /** recapGen's text at the moment the current run started. */
  recapGenPrevText: string
  /** The summary slot. It may still hold an earlier meeting's recap. */
  liveAnswer: AnswerState | null
  /** Answer id recorded when this meeting's recap run started. Empty when it did not start one. */
  liveRecapRunId: string
  /** True when the live transcript has no speech. The caller trims, matching maybeFireRecap. */
  transcriptEmpty: boolean
}

export interface ReviewRecap {
  generatingThisPm: boolean
  recapGenDisplay: AnswerState | null
  displayedRecapStatus: RecapStatus | undefined
  /** This meeting's recap, or null when the slot is not that recap or the transcript is empty. */
  liveRecap: AnswerState | null
  /** The past meeting on screen is the one just ended and its summary is not in its file yet: `liveRecap` is it. */
  ownRecap: boolean
}

/** This meeting's summary run, and only when there is speech to summarize. */
function liveMeetingRun(input: ReviewRecapInput): AnswerState | null {
  const answer = input.liveAnswer
  if (input.transcriptEmpty || !answer || !input.liveRecapRunId || answer.id !== input.liveRecapRunId) {
    return null
  }
  // run() keeps the previous answer's text until the first token, and only while that run is streaming.
  // A settled run has already dropped that text, so its error or incomplete status still shows.
  return answer.streaming && answer.awaitingFirst ? { ...answer, text: '' } : answer
}

/**
 * What Review shows for the recap of a past meeting mid-generation, plus the recap status it displays.
 * Pure derivation of the inputs: a stale or foreign recapGen answer is replaced by a neutral pending
 * placeholder, and a hollow completion is turned into a readable error with the usual Retry.
 * The live summary is separate, so a previous ask cannot become this meeting's summary.
 */
export function resolveReviewRecap(input: ReviewRecapInput): ReviewRecap {
  const { pastMeeting: pm, recapGenAnswer, recapGenRunId, recapGenPrevText } = input
  const run = liveMeetingRun(input)
  // While it is written nothing on the page may be edited or generated again: the file gets this text at the end.
  const ownRecap =
    !!pm &&
    !!run &&
    (run.streaming || !pm.recap) &&
    !!input.savedPath &&
    recapFileIdentity(pm.file) === recapFileIdentity(input.savedPath)
  const liveRecap = !ownRecap && run?.streaming && run.awaitingFirst ? null : run
  // A past meeting mid-generation (button click or an import that just landed) shows recapGen's
  // streaming answer in place instead of the still-empty static recap — once it settles and persists,
  // recapGenTarget clears and this falls back to the now-populated pastMeeting.recap on the next render.
  const generatingThisPm = !!pm && input.recapGenTargetFile === pm.file
  // Trust recapGen.answer only once it demonstrably belongs to the CURRENT generation — both its id
  // AND its text (run() keeps the PREVIOUS answer's text on screen until its own first real chunk lands,
  // which for a cross-meeting generation is a DIFFERENT meeting's recap). Until then, render a neutral
  // pending placeholder instead of flashing stale, wrongly-attributed text.
  const recapGenIsCurrent = recapGenAnswer?.id === recapGenRunId
  const recapGenAwaitingFirstToken =
    recapGenIsCurrent && !!recapGenAnswer?.streaming && recapGenAnswer?.text === recapGenPrevText
  const recapGenPending: AnswerState = {
    id: recapGenRunId,
    text: '',
    streaming: true,
    error: null,
    prompt: ''
  }
  const recapGenLive = recapGenIsCurrent && !recapGenAwaitingFirstToken ? recapGenAnswer : recapGenPending
  // A settle with no error and no text (a hollow completion) is functionally a failure — give it the
  // same readable-message + Retry treatment as a real error instead of leaving a dead spinner up.
  const recapGenDisplay: AnswerState | null =
    recapGenLive && !recapGenLive.streaming && !recapGenLive.error && !recapGenLive.text
      ? { ...recapGenLive, error: 'Recap came back empty. Try again.' }
      : recapGenLive
  const displayedRecapStatus: RecapStatus | undefined = generatingThisPm
    ? recapGenDisplay?.completion === 'incomplete'
      ? 'incomplete'
      : undefined
    : pm && !ownRecap
      ? pm.recapStatus
      : liveRecap?.completion === 'incomplete'
        ? 'incomplete'
        : undefined
  return { generatingThisPm, recapGenDisplay, displayedRecapStatus, liveRecap, ownRecap }
}

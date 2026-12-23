import { useMemo, type Dispatch, type SetStateAction } from 'react'
import type { ConversationMode, PublicSettings } from '@shared/ipc'
import { transcriptStateKey } from '@shared/hash'
import { micSpeakerLabel } from '@shared/speaker-names'
import { DEMO, DEMO_ANSWER, DEMO_LINES, DEMO_SUG } from '../../lib/app-demo'
import { answerEnding } from '../../lib/ask-types'
import { Answer, Copilot, RecallView } from '../../lib/lazy-views'
import type { OpenTab } from '../../lib/app-launch'

type ListenHandle = ReturnType<typeof import('../../lib/listen').useListen>
type AskHandle = ReturnType<typeof import('../../state').useAsk>

export function deriveIslandAnswer(input: {
  demo: string | null
  view: string
  suggestAnswer: { text: string; streaming: boolean; error: string | null } | null
  capturing: boolean
  askAnswer: { text: string; streaming: boolean; error: string | null } | null
  captureError: string | null
}): { text: string; streaming: boolean; error: string | null } | null {
  const { demo, view, suggestAnswer, capturing, askAnswer, captureError } = input
  return demo === 'answer'
    ? { text: DEMO_ANSWER, streaming: false, error: null }
    : demo === 'copilot'
      ? { text: DEMO_SUG, streaming: false, error: null }
      : view === 'copilot'
        ? suggestAnswer
        : capturing
          ? { text: '', streaming: true, error: null }
          : askAnswer
            ? { text: askAnswer.text, streaming: askAnswer.streaming, error: askAnswer.error ?? captureError }
            : captureError
              ? { text: '', streaming: false, error: captureError }
              : null
}

export interface AnswerContainerProps {
  listen: ListenHandle
  suggest: AskHandle
  speculative: AskHandle
  ask: AskHandle
  showSpec: boolean
  specWatermarkRef: { readonly current: { meetingStart: number; runId: string; key: number } }
  meetingStartRef: { readonly current: number }
  mode: ConversationMode
  liveError: string | null
  captureError: string | null
  setCaptureError: Dispatch<SetStateAction<string | null>>
  autosaveWarn: boolean
  transcriptShown: boolean
  settings: PublicSettings | null
  endReview: () => void
  capturing: boolean
  retryAnswer: () => void
  goDeeper: () => void
  captureAccel: string
  rightEdgePresentation: boolean
  openSettings: (tab?: OpenTab, notice?: string) => void
  /** Run id of the active live post-meeting recap so it stays in Review instead of leaking into Ask/Answer. */
  liveRecapRunId?: string | null
}

export function useAnswerContainer(deps: AnswerContainerProps) {
  const {
    listen,
    suggest,
    speculative,
    ask,
    showSpec,
    specWatermarkRef,
    meetingStartRef,
    mode,
    liveError,
    captureError,
    setCaptureError,
    autosaveWarn,
    transcriptShown,
    settings,
    endReview,
    capturing,
    retryAnswer,
    goDeeper,
    captureAccel,
    rightEdgePresentation,
    openSettings,
    liveRecapRunId
  } = deps

  const copilotBody = useMemo(
    () => (
      <Copilot
        onSystemAudioReady={listen.recoverSystem}
        lines={listen.lines}
        suggestion={
          showSpec &&
          speculative.answer &&
          !speculative.answer.streaming &&
          !speculative.answer.error &&
          specWatermarkRef.current.meetingStart === meetingStartRef.current &&
          specWatermarkRef.current.runId === speculative.answer.id &&
          transcriptStateKey(listen.text()) === specWatermarkRef.current.key
            ? speculative.answer
            : suggest.answer
        }
        mode={mode}
        listening={listen.listening}
        loading={listen.loading}
        loadingPct={listen.loadingPct}
        error={liveError}
        captureNotice={captureError}
        autosaveWarning={autosaveWarn}
        showTranscript={transcriptShown}
        youLabel={micSpeakerLabel(settings?.profile)}
        onEnd={endReview}
      />
    ),
    // autosaveWarn was MISSING from the old shared dep array — a latent stale-warning bug the split fixes.
    [
      listen.lines,
      listen.text,
      suggest.answer,
      showSpec,
      speculative.answer,
      mode,
      listen.listening,
      listen.loading,
      listen.loadingPct,
      liveError,
      captureError,
      autosaveWarn,
      settings?.showLiveTranscript,
      settings?.profile,
      endReview,
      transcriptShown
    ]
  )
  const visibleAskAnswer = ask.answer && liveRecapRunId && ask.answer.id === liveRecapRunId ? null : ask.answer
  const answerBody = useMemo(() => {
    if (!(capturing || captureError || visibleAskAnswer)) return null
    // While a new screen capture is in flight (capturing), force the streaming/empty display even when
    // ask.answer still holds the PREVIOUS turn's finished answer — otherwise a repeat screen-ask (blank
    // Enter, or any screen-ask after the first) silently paints that stale answer as static text with no
    // busy signal for the whole capture window (footer/Retry/Go-deeper are already gated on !streaming,
    // so forcing streaming=true here correctly hides them too).
    return (
      <Answer
        // Key on the answer id so a NEW turn remounts <Answer> — otherwise React reuses the instance and
        // the prior turn's thumbs-up/down (`rated`) + copy/save flash state bleed onto the new answer,
        // corrupting feedback telemetry. (capturing has no id yet → stable 'pending' until the run lands.)
        key={visibleAskAnswer?.id ?? 'pending'}
        text={capturing ? '' : (visibleAskAnswer?.text ?? '')}
        streaming={capturing || (visibleAskAnswer?.streaming ?? false)}
        error={visibleAskAnswer?.error ?? null}
        captureNotice={captureError}
        onDismissNotice={() => setCaptureError(null)}
        prompt={visibleAskAnswer?.prompt ?? ''}
        label={visibleAskAnswer?.label}
        kind={visibleAskAnswer?.kind}
        usedScreen={visibleAskAnswer?.usedScreen}
        modeId={visibleAskAnswer?.modeId}
        provider={visibleAskAnswer?.provider}
        instant={visibleAskAnswer?.instant}
        cached={visibleAskAnswer?.cached}
        cachedAt={visibleAskAnswer?.cachedAt}
        brainSkipped={visibleAskAnswer?.brainSkipped}
        awaitingFirst={visibleAskAnswer?.awaitingFirst}
        deeper={visibleAskAnswer?.deeper}
        completion={capturing ? undefined : answerEnding(visibleAskAnswer)}
        // ask.fail() (the quick-action "unavailable" paths) always sets prompt:''.
        // There is nothing for retryAnswer to replay, so the button must not render at all
        // instead of looking clickable and silently doing nothing.
        onRetry={capturing || !visibleAskAnswer?.prompt ? undefined : retryAnswer}
        onOpenSettings={() => openSettings('ai')}
        onGoDeeper={capturing ? undefined : goDeeper}
        captureAccel={captureAccel}
        askId={capturing ? undefined : visibleAskAnswer?.id}
        variant={rightEdgePresentation ? 'sidecar' : 'default'}
      />
    )
  }, [capturing, captureError, visibleAskAnswer, retryAnswer, goDeeper, captureAccel, rightEdgePresentation])
  // Demo overrides (DEMO is a build/query-time constant, so these memos are inert in real sessions).
  const demoBody = useMemo(() => {
    if (DEMO === 'answer')
      return (
        <Answer
          text={DEMO_ANSWER}
          streaming={false}
          error={null}
          variant={rightEdgePresentation ? 'sidecar' : 'default'}
        />
      )
    if (DEMO === 'copilot')
      return (
        <Copilot
          lines={DEMO_LINES}
          suggestion={{ id: 'd', text: DEMO_SUG, streaming: false, error: null, prompt: '' }}
          mode="interview"
          listening
          loading={false}
          loadingPct={null}
          error={null}
          showTranscript={false}
          onEnd={() => {}}
        />
      )
    if (DEMO === 'history') return <RecallView onOpenFolder={() => {}} />
    return null
  }, [rightEdgePresentation])

  return { copilotBody, answerBody, demoBody }
}

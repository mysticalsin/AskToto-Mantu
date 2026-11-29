import { useCallback } from 'react'
import type { PublicSettings } from '@shared/ipc'
import type { RendererView } from '@shared/renderer-view'
import { isDustReady } from '@shared/providers'
import {
  FACT_CHECK_SCREEN_PROMPT,
  LOCAL_SCREEN_SUMMARY_PROMPT,
  buildSpotlightRefPrompt,
  buildWhatNextPrompt,
  chooseQuickActionRoute,
  quickActionUnavailableMessage,
  spotlightRefUnavailableMessage
} from '@shared/quick-actions'
import { SCREEN_READER_ABSENT } from '@shared/ocr-availability'
import type { QuickKind } from '../../components/QuickActions'
import { buildFactCheckRequest } from '../../lib/fact-check-request'
import {
  GUARD_LINE,
  TRANSCRIPT_SLOT,
  explainAsk,
  fieldContext,
  fixedAction,
  promptContext,
  withContext
} from '../../lib/ask-context'

import type { useAskController } from './useAskController'

type AskHandle = ReturnType<typeof import('../../state').useAsk>
type AskController = ReturnType<typeof useAskController>

/** A screen route needs the on-device reader. Unknown stays allowed; off does not. */
function screenRouteAllowed(
  settings: { screenAsk?: boolean; ocrAvailable?: boolean | null } | null | undefined,
  visionReady: boolean
): boolean {
  return Boolean((settings?.screenAsk ?? true) && visionReady && settings?.ocrAvailable !== false)
}

function blockedQuickAction(kind: QuickKind, readerOff: boolean): string {
  return readerOff ? SCREEN_READER_ABSENT : quickActionUnavailableMessage(kind)
}

export interface QuickActionDeps {
  ask: AskHandle
  suggest: AskHandle
  listen: { lines: readonly { speaker: string; text?: string }[]; text: () => string; listening: boolean }
  settings: PublicSettings | null
  input: string
  setInput: (value: string) => void
  setView: (view: RendererView) => void
  setCollapsed: (collapsed: boolean) => void
  setCaptureError: (notice: string | null) => void
  requireProvider: AskController['requireProvider']
  askScreen: AskController['askScreen']
  tryAdoptSpeculative: AskController['tryAdoptSpeculative']
  historyRef: AskController['historyRef']
  copilotHistoryRef: AskController['copilotHistoryRef']
  pendingUserRef: AskController['pendingUserRef']
}

export function useQuickActions(deps: QuickActionDeps) {
  const {
    ask, suggest, listen, settings, input, setInput, setView, setCollapsed, setCaptureError,
    requireProvider, askScreen, tryAdoptSpeculative, historyRef, copilotHistoryRef, pendingUserRef
  } = deps
  const factCheck = useCallback(() => {
    const claim = input.trim()
    const transcript = listen.text()
    if (settings?.ocrAvailable === false && !claim && !transcript.trim()) {
      setView('answer')
      setCollapsed(false)
      ask.fail(SCREEN_READER_ABSENT, 'Fact-check')
      return
    }
    if (!requireProvider()) return
    const canUseScreen = screenRouteAllowed(settings, !!settings?.visionAvailable)
    const route = chooseQuickActionRoute({ kind: 'factcheck', input: claim, transcript, canUseScreen })
    setCaptureError(null)
    setView('answer')
    setCollapsed(false)
    if (route.transport === 'local-error') {
      ask.fail(blockedQuickAction('factcheck', settings?.ocrAvailable === false), 'Fact-check')
      return
    }
    if (route.transport === 'screen') {
      void askScreen(FACT_CHECK_SCREEN_PROMPT, {
        kind: 'factcheck',
        label: 'Claims on your screen',
        history: historyRef.current,
        record: 'Claims on your screen'
      })
      return
    }
    // The engineered verdict prompt is the `prompt` (sent to the model, never shown); `label` is the
    // clean claim the UI displays; `kind:'factcheck'` renders the color-coded verdict card.
    // route.transport is already 'text' here (local-error/screen handled above), which chooseQuickActionRoute
    // decides from hasInput || hasTranscript — so a leftover transcript from a just-ended meeting (claim
    // empty, listen.listening already false) must still fire from it instead of falling through both
    // branches below into a silent no-op.
    // One pure builder owns every text fact-check ask (D5-2): a typed claim goes through untouched; with no
    // claim the prompt is the last THEM line or the bounded transcript tail, flagged so main redacts it,
    // with a short label and nothing transcript-derived recorded in follow-up memory. This replaces an
    // earlier branch that shadowed the bounded one and sent the whole meeting unredacted.
    const lastThem = [...listen.lines].reverse().find((l) => l.speaker === 'them')?.text
    const fc = buildFactCheckRequest({ claim, lastThem, transcript, listening: listen.listening })
    if (!fc) return
    const { useHistory, historyTurn, ...fcReq } = fc
    const id = ask.run({ ...fcReq, ...(useHistory ? { history: historyRef.current } : {}) })
    // record into memory so a follow-up keeps continuity
    if (historyTurn) pendingUserRef.current = { id, q: historyTurn }
    setInput('')
  }, [
    input,
    listen.text,
    listen.listening,
    listen.lines,
    ask.fail,
    ask.run,
    askScreen,
    settings?.screenAsk,
    settings?.visionAvailable,
    settings?.ocrAvailable,
    requireProvider
  ])
  const answerNow = useCallback(() => {
    if (!requireProvider('suggest')) return
    setView('copilot')
    setCollapsed(false)
    if (tryAdoptSpeculative()) return // pre-generated answer already ready — paint it with no round trip
    suggest.run({ mode: 'suggest', context: fieldContext('conversation') })
  }, [suggest.run, listen.text, requireProvider, tryAdoptSpeculative])
  const whatNext = useCallback(() => {
    // Gate on the suggest task: the dominant live-meeting route fires mode 'suggest', which Métis Local
    // serves. The rarer no-transcript text route fires mode 'answer' (cloud-only) and re-gates bare below.
    const typed = input.trim()
    const transcript = listen.text()
    if (settings?.ocrAvailable === false && !typed && !transcript.trim()) {
      setView('answer')
      setCollapsed(false)
      ask.fail(SCREEN_READER_ABSENT, 'What to say next')
      return
    }
    if (!requireProvider('suggest')) return
    const canUseScreen = screenRouteAllowed(settings, !!settings?.visionAvailable)
    const route = chooseQuickActionRoute({ kind: 'whatnext', input: typed, transcript, canUseScreen })
    setView(route.target)
    setCollapsed(false)
    setCaptureError(null)
    if (route.transport === 'local-error') {
      ask.fail(blockedQuickAction('whatnext', settings?.ocrAvailable === false), 'What to say next')
      return
    }
    if (route.transport === 'screen') {
      void askScreen(
        buildWhatNextPrompt('', 'screen'),
        fixedAction({
          label: 'What to say next',
          history: historyRef.current,
          record: typed || 'What should I say next?'
        })
      )
      return
    }
    // Text route fires mode 'answer' — Métis Local never serves it, so this branch needs a cloud
    // provider even when the suggest gate above passed on localSuggestReady alone.
    if (route.transport === 'text' && !requireProvider()) return
    if (route.transport === 'suggest') {
      // Instant path: a fresh speculative suggestion generated from the SAME conversation state paints
      // IMMEDIATELY — no round trip. A stale/absent one falls through to the normal live run. Shared
      // adopt rule (content-hash match) with answerNow via tryAdoptSpeculative.
      if (tryAdoptSpeculative()) return
      suggest.run({ mode: 'suggest', context: fieldContext('manual'), history: copilotHistoryRef.current })
      return
    }
    const prompt = typed
      ? `Given this context, give me the exact next words to say:\n"""\n${typed}\n"""`
      : buildWhatNextPrompt(TRANSCRIPT_SLOT, 'transcript')
    // Typed text is never redacted; the no-input prompt embeds the transcript tail, which main fills in and redacts.
    const id = ask.run({
      mode: 'answer',
      prompt: prompt + GUARD_LINE,
      routeOn: '',
      redactPrompt: !typed,
      context: typed ? undefined : promptContext('manual', 3000),
      history: historyRef.current
    })
    // A short label, never the transcript-derived prompt, so history replays carry no unredacted speech.
    // record into memory so a follow-up keeps continuity
    pendingUserRef.current = { id, q: typed || 'What should I say next?' }
    setInput('')
  }, [
    input,
    ask.fail,
    ask.run,
    suggest.run,
    listen.text,
    askScreen,
    settings?.screenAsk,
    settings?.visionAvailable,
    settings?.ocrAvailable,
    requireProvider,
    tryAdoptSpeculative
  ])
  // Spotlight Ref only ever uses the locked Dust agent — never the globally active provider — so its
  // readiness gate is Dust's own credentials (isDustReady), not requireProvider()/settings.providerReady,
  // which would incorrectly block this even when Dust is fully configured but some OTHER provider (the
  // active one for everyday chat) happens to be unconfigured.
  const spotlightRef = useCallback(() => {
    const hasKeys = settings?.hasKeys ?? {}
    const workspaceId = settings?.dustWorkspaceId ?? ''
    const spotlightModels = settings?.providerModelsSpotlightRef ?? {}
    const refAgent = spotlightModels['dust'] ?? ''
    setView('answer')
    setCollapsed(false)
    setCaptureError(null)
    // Credentials + locked sId first. Then confirm the agent is in the merged Dust list
    // (all / workspace / published / list). view:list alone can omit a managed agent and must
    // not dead-end a connected workspace. A failed/empty list is inconclusive — run the pin.
    void (async () => {
      if (!isDustReady(hasKeys, workspaceId, spotlightModels) || !refAgent) {
        ask.fail(spotlightRefUnavailableMessage(), 'Find similar past deals')
        return
      }
      // Do not gate on the REST agent picker / view:list — a managed agent omitted from
      // that list is not a workspace-mismatch dead-end. Main spawns the managed Dust CLI;
      // missing CLI installs, missing agent says the agent is not in this workspace.
      const typed = input.trim()
      const fromTranscript = !typed && !!listen.text().trim() // main fills the slot from its ledger, redacted
      const prompt = buildSpotlightRefPrompt(fromTranscript ? TRANSCRIPT_SLOT : '', typed)
      ask.run({
        mode: 'answer',
        prompt: prompt + GUARD_LINE,
        agentOverride: refAgent,
        providerOverride: 'dust',
        history: historyRef.current,
        context: fromTranscript ? promptContext('manual', 3000) : undefined
      })
      setInput('')
    })()
  }, [
    input,
    ask.fail,
    ask.run,
    listen.text,
    settings?.hasKeys,
    settings?.dustWorkspaceId,
    settings?.providerModelsSpotlightRef
  ])
  // Every hook must run before the early returns below (sign-in wall / onboarding gates). This
  // useCallback used to sit at the bottom of the component, so once a gate fired the hook count
  // dropped between renders and the renderer crashed with React #300 ("rendered fewer hooks than
  // expected") on first run / when signed out. Keep it here, above all conditional returns.
  const onQuickAction = useCallback(
    (kind: QuickKind) => {
      if (kind === 'factcheck') factCheck()
      else if (kind === 'whatnext') whatNext()
      else if (kind === 'explain') {
        const typed = input.trim()
        const transcript = listen.text()
        if (settings?.ocrAvailable === false && !typed && !transcript.trim()) {
          setView('answer')
          setCollapsed(false)
          ask.fail(SCREEN_READER_ABSENT, 'Explain')
          return
        }
        if (!requireProvider()) return
        const canUseScreen = screenRouteAllowed(settings, !!settings?.visionAvailable)
        const route = chooseQuickActionRoute({ kind, input: typed, transcript, canUseScreen })
        setCaptureError(null)
        if (route.transport === 'screen') {
          setView('answer')
          setCollapsed(false)
          // Fold the live transcript into the vision prompt when one exists, so the answer knows the conversation.
          const screenPrompt = transcript.trim()
            ? withContext('Explain what is on my screen in simple terms.')
            : 'Explain what is on my screen in simple terms.'
          void askScreen(
            screenPrompt,
            fixedAction({
              redactPrompt: true,
              label: 'Explaining your screen',
              history: historyRef.current,
              record: typed || 'Explain what is on my screen in simple terms.'
            })
          )
          return
        }
        const explain = explainAsk(typed, !!transcript.trim()) // the transcript-sourced prompt is redacted in main
        if (route.target === 'copilot') {
          setView('copilot')
          setCollapsed(false)
          suggest.run({ mode: 'answer', ...explain, history: copilotHistoryRef.current })
        } else {
          setView('answer')
          setCollapsed(false)
          const id = ask.run({ mode: 'answer', ...explain, history: historyRef.current })
          // A short label, never the transcript-derived prompt, so history replays carry no unredacted speech.
          // record so a follow-up keeps continuity
          pendingUserRef.current = { id, q: typed || 'Explain the key point of this conversation.' }
        }
        if (typed) setInput('')
      } else if (kind === 'summarize') {
        // Fired mode is always 'summary' here: 'local-error' bails with no run, 'screen' routes through
        // askScreen (its own 'vision' gate), and the remaining branch below always calls
        // ask.run({ mode: 'summary' }) — so a local-summary-only setup must pass this gate too.
        const transcript = listen.text()
        if (settings?.ocrAvailable === false && !transcript.trim()) {
          setView('answer')
          setCollapsed(false)
          ask.fail(SCREEN_READER_ABSENT, 'Summarize')
          return
        }
        if (!requireProvider('summary')) return
        // Mirror askScreen's OWN requireProvider('vision') gate (providerReady || localVisionReady) —
        // not the broader settings.visionAvailable (any provider with a stored key, active or not).
        // Using the broader flag here could route to 'screen' and then dead-end into Settings via
        // askScreen's narrower gate, even though the local-summary check one line above already approved
        // this request.
        // Mirror requireProvider('vision')'s readiness exactly: localVisionReady OR the default-on local
        // safety net (localFallbackReady). Without the latter, a zero-cloud user on Local AI fallback is
        // wrongly told it can't read the screen even though the on-device model can.
        const canUseScreen = screenRouteAllowed(
          settings,
          !!(settings?.providerReady || settings?.localVisionReady || settings?.localFallbackReady)
        )
        // route.transport is the single source of truth for vision-vs-text — it already prioritizes the
        // screen over a merely-present transcript (see chooseQuickActionRoute); don't re-decide below.
        const route = chooseQuickActionRoute({ kind, input: input.trim(), transcript, canUseScreen })
        setCaptureError(null)
        setView('answer')
        setCollapsed(false)
        if (route.transport === 'local-error') {
          ask.fail(blockedQuickAction('summarize', settings?.ocrAvailable === false), 'Summarize')
          return
        }
        if (route.transport === 'screen') {
          // The bundled local model handles this image directly: keep its prompt on the base tier with no
          // transcript text that could escalate it to a cloud-only tier. Cloud providers keep the transcript.
          const screenPrompt = settings?.localVisionReady
            ? LOCAL_SCREEN_SUMMARY_PROMPT
            : transcript.trim()
              ? withContext('Summarize what is on my screen.')
              : 'Summarize what is on my screen.'
          void askScreen(
            screenPrompt,
            fixedAction({ redactPrompt: true, label: 'Viewed screen', history: historyRef.current })
          )
          return
        }
        // Cascade into Dust whenever it's configured, regardless of the active provider — same reasoning
        // as the meeting recap (endReview) above — UNLESS the user's own local-summary setup is ready:
        // Métis Local already wins this request at the routing layer (localPrimary outranks cliPrimary),
        // so forcing providerOverride:'dust' here would silently override that choice with a cloud round
        // trip the user didn't ask for.
        const dustReady = isDustReady(
          settings?.hasKeys ?? {},
          settings?.dustWorkspaceId ?? '',
          settings?.providerModels ?? {}
        )
        const id = ask.run({
          mode: 'summary',
          transcript,
          history: historyRef.current,
          // `prompt` is inert server-side for mode:'summary' (the transcript alone builds the request), but
          // goDeeper()/retryAnswer() gate their replay on ask.answer?.prompt being truthy — without it "Go
          // deeper"/"Retry" are dead buttons on every Summarize answer. Also doubles as the clean label
          // Answer.tsx falls back to when no explicit `label` is set.
          prompt: 'Summarize the conversation so far.',
          ...(dustReady && !settings?.localSummaryReady ? { providerOverride: 'dust' as const } : {})
        })
        pendingUserRef.current = { id, q: 'Summarize the conversation so far.' } // record for follow-up continuity
      }
    },
    [
      factCheck,
      whatNext,
      input,
      listen.text,
      settings?.screenAsk,
      settings?.visionAvailable,
      settings?.ocrAvailable,
      settings?.providerReady,
      settings?.localVisionReady,
      settings?.localFallbackReady,
      settings?.hasKeys,
      settings?.dustWorkspaceId,
      settings?.providerModels,
      settings?.localSummaryReady,
      suggest.run,
      ask.run,
      ask.fail,
      askScreen,
      requireProvider
    ]
  )

  return { factCheck, answerNow, whatNext, spotlightRef, onQuickAction }
}

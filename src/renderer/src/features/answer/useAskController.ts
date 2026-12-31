import { useCallback, useEffect, useRef, useState, startTransition, type Dispatch, type SetStateAction } from 'react'
import { typedScreenUse } from '@shared/general-answer-cache'
import { type AuthStatus, type ChatTurn, type ConversationMode, type PublicSettings } from '@shared/ipc'
import type { InterventionSnapshot } from '@shared/intervention-contract'
import type { RendererView } from '@shared/renderer-view'
import type { OpenTab } from '../../lib/app-launch'
import { applyCaveman, DEFAULT_ASK_CAVEMAN } from '@shared/caveman-ask'
import { PROVIDERS, providerBaseUrl, requiresUserBaseUrl } from '@shared/providers'
import { LAST_THEM_SLOT } from '@shared/session-context-request'
import { CONNECT_AI_NOTICE, orgBlockedNotice } from '@shared/ask-routing'
import { isScreenCapturePermissionError, withCaptureTimeout } from '@shared/screen-capture'
import { detectNoDecisionEnding } from '@shared/wrapup'
import { transcriptStateKey } from '@shared/hash'
import { useConversationBridge, useVoiceAsk } from '../../lib/use-conversation-bridge'
import { voiceAskBlocked } from '../../lib/voice-ask-intake'
import { useConversationMemory } from '../../lib/conversation-memory'
import { useQuestionIntervention, useShadowPregeneration } from '../../lib/use-intervention-wiring'
import { setPinned } from '../../lib/overlay-pin'
import type { InterventionGate } from '../../lib/intervention-gate'
import { captureGate, noticeIfBlocked } from '../../lib/action-outcome'
import {
  CAPTURE_DISPLAY_MISMATCH_NOTICE,
  SCREEN_CONTEXT_LOST_NOTICE,
  screenMissedNotice,
  assistAsk,
  fieldContext,
  hasDisplayMismatch,
  noDecisionAsk,
  promptContext,
  screenRunContext,
  typedCallAsk
} from '../../lib/ask-context'
import { isScreenOffNotice, screenOffNotice } from '@shared/screen-observation'

const IPC_INVOKE_WRAPPER = /^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/

type AskHandle = ReturnType<typeof import('../../state').useAsk>
type ListenHandle = ReturnType<typeof import('../../lib/listen').useListen>
type OnQuestion = NonNullable<Parameters<typeof import('../../lib/listen').useListen>[0]>

export interface AskControllerDeps {
  ask: AskHandle
  /** The summary of the meeting that just ended. */
  recap: Pick<AskHandle, 'answer' | 'cancel'>
  suggest: AskHandle
  speculative: AskHandle
  listen: ListenHandle
  settings: PublicSettings | null
  patch: (next: Partial<PublicSettings>) => void
  auth: { status: AuthStatus | null }
  input: string
  setInput: Dispatch<SetStateAction<string>>
  view: RendererView
  setView: Dispatch<SetStateAction<RendererView>>
  setCollapsed: Dispatch<SetStateAction<boolean>>
  minimized: boolean
  unminimize: () => void
  /** Opens a parked Hide/Island or Settings sheet when a spoken question arrives. */
  revealForVoiceAsk?: () => void
  mode: ConversationMode
  interventionGate: InterventionGate
  onQuestionRef: { current: OnQuestion }
  meetingStartRef: { readonly current: number }
  meetingSessionRef: { readonly current: { readonly epoch: number } }
  coach: { readonly state: { readonly status: string } }
  setCaptureError: Dispatch<SetStateAction<string | null>>
  setCapturing: Dispatch<SetStateAction<boolean>>
  capturingRef: { current: boolean }
  setScreenCapturedAt: Dispatch<SetStateAction<number | null>>
  setFocusSignal: Dispatch<SetStateAction<number>>
  openSettings: (tab?: OpenTab, notice?: string) => void
  setOperatorGateNotice: Dispatch<SetStateAction<string | null>>
  ownerKey: string | null
}

export function useAskController(deps: AskControllerDeps) {
  const {
    ask,
    recap,
    suggest,
    speculative,
    listen,
    settings,
    patch,
    auth,
    input,
    setInput,
    view,
    setView,
    setCollapsed,
    minimized,
    unminimize,
    revealForVoiceAsk,
    mode,
    interventionGate,
    onQuestionRef,
    meetingStartRef,
    meetingSessionRef,
    coach,
    setCaptureError,
    setCapturing,
    capturingRef,
    setScreenCapturedAt,
    setFocusSignal,
    openSettings,
    setOperatorGateNotice,
    ownerKey
  } = deps
  const [showSpec, setShowSpec] = useState(false)
  const specWatermarkRef = useRef<{
    lineCount: number
    at: number
    key: number
    meetingStart: number
    runId: string
    snapshot: InterventionSnapshot | null
  }>({ lineCount: 0, at: 0, key: 0, meetingStart: 0, runId: '', snapshot: null })
  const retireSpeculativeMeeting = useCallback(() => {
    specWatermarkRef.current = {
      lineCount: 0,
      at: 0,
      key: 0,
      meetingStart: meetingStartRef.current,
      runId: '',
      snapshot: null
    }
    setShowSpec(false)
    speculative.clear()
  }, [speculative.clear])
  const prewarmWatermarkRef = useRef({ lineCount: 0, at: 0 })
  const historyRef = useRef<ChatTurn[]>([]) // multi-turn memory for plain Ask follow-ups
  const copilotHistoryRef = useRef<ChatTurn[]>([]) // multi-turn memory for Copilot follow-ups during Listen
  const lastTurnAtRef = useRef(0)
  const pendingUserRef = useRef<{ id: string; q: string } | null>(null)
  useConversationBridge({ ask, setView, setCollapsed, historyRef, pendingUserRef })
  useVoiceAsk({
    ask,
    setView,
    setCollapsed,
    historyRef,
    pendingUserRef,
    gates: () => ({
      blocked: voiceAskBlocked(settings, auth.status),
      providerReady: () => requireProvider(),
      expand: () => {
        if (minimized) unminimize()
        revealForVoiceAsk?.()
      }
    })
  })
  useEffect(() => {
    // With screen access off, Capture screen cannot include it either.
    if (ask.answer?.screenMissed && settings?.screenAsk === false) {
      setCaptureError(screenOffNotice(settings.managedKeys))
    } else if (ask.answer?.screenMissed) {
      setCaptureError(SCREEN_CONTEXT_LOST_NOTICE)
      void window.toto
        ?.getPermissions?.()
        .then((p) =>
          setCaptureError((prev) =>
            prev === SCREEN_CONTEXT_LOST_NOTICE ? screenMissedNotice(p.screenRecording) : prev
          )
        )
        .catch(() => undefined)
    } else {
      setCaptureError((prev) =>
        prev === SCREEN_CONTEXT_LOST_NOTICE || prev === screenMissedNotice('denied') || isScreenOffNotice(prev)
          ? null
          : prev
      )
    }
  }, [ask.answer?.screenMissed, ask.answer?.id])
  const memory = useConversationMemory(
    ask.answer,
    suggest,
    settings?.askFollowUpMemory,
    settings?.askSaveConversations,
    {
      history: historyRef,
      copilotHistory: copilotHistoryRef,
      lastTurnAt: lastTurnAtRef,
      pendingUser: pendingUserRef,
      persist: { mode, input, setInput, owner: ownerKey, listening: listen.listening }
    }
  )

  const focusedAnswerRef = useRef<string | null>(null)
  useEffect(() => {
    const a = view === 'copilot' ? suggest.answer : view === 'answer' ? ask.answer : null
    if (!a || a.streaming || a.error || focusedAnswerRef.current === a.id) return
    focusedAnswerRef.current = a.id
    setFocusSignal((x) => x + 1)
  }, [ask.answer, suggest.answer, view])
  // No-Decision Honk (innovation #5): once per meeting, when the conversation sounds like it's wrapping
  const honkedRef = useRef(false)
  const manualSuggestIdRef = useRef<string | null>(null)
  const manualSuggestTextRef = useRef('') // as typed: the run's own prompt carries the transcript slot
  const typedSuggestion = useCallback(
    () => ({ id: manualSuggestIdRef.current, text: manualSuggestTextRef.current }),
    []
  )
  const hasManualSuggest = (): boolean =>
    manualSuggestIdRef.current !== null &&
    (suggest.answer?.id === manualSuggestIdRef.current || suggest.currentId?.() === manualSuggestIdRef.current)
  useEffect(() => {
    if (!listen.listening) return
    honkedRef.current = false // new session re-arms the honk
    manualSuggestIdRef.current = null // not at the end of one: after a crash the review page still asks for it
  }, [listen.listening])
  useEffect(() => {
    if (!listen.listening || honkedRef.current || coach.state.status !== 'off') return
    if (!(settings?.autoSuggest ?? true) || !settings?.providerReady || settings.interruptionMode === 'manual') return
    if (suggest.answer?.streaming || hasManualSuggest()) return
    const verdict = detectNoDecisionEnding(listen.lines, meetingStartRef.current, Date.now())
    if (!verdict.honk) return
    honkedRef.current = true
    if (view === 'answer' || view === 'copilot') {
      setView('copilot')
      setCollapsed(false)
    }
    suggest.run(noDecisionAsk())
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fire on new transcript lines only
  }, [listen.lines])
  const requireProvider = useCallback(
    (local?: 'suggest' | 'summary' | 'vision'): boolean => {
      const localTaskReady =
        local === 'suggest'
          ? settings?.localSuggestReady
          : local === 'summary'
            ? settings?.localSummaryReady
            : local === 'vision'
              ? settings?.localVisionReady
              : false
      if (settings?.providerReady || localTaskReady || settings?.localFallbackReady) return true
      const blockedByOrg =
        !!settings?.provider && !!settings.allowedProviders && !settings.allowedProviders.includes(settings.provider)
      const needsEndpoint =
        !!settings?.provider &&
        requiresUserBaseUrl(settings.provider) &&
        !providerBaseUrl(settings.provider, settings).trim()
      openSettings(
        'ai',
        blockedByOrg
          ? orgBlockedNotice(settings!.allowedProviders!)
          : needsEndpoint
            ? `No endpoint URL set for ${PROVIDERS[settings!.provider].label}. Open Settings → AI Models and add it.`
            : CONNECT_AI_NOTICE
      )
      return false
    },
    [
      settings?.providerReady,
      settings?.localSuggestReady,
      settings?.localSummaryReady,
      settings?.localVisionReady,
      settings?.localFallbackReady, // read in the body (803/805/807); without it the gate acts on a stale flag
      settings?.allowedProviders,
      settings?.customBaseUrl, // read by providerBaseUrl for the needsEndpoint branch
      settings?.provider,
      openSettings
    ]
  )
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const askScreen = useCallback(
    async (
      prompt: string,
      opts?: {
        label?: string
        kind?: 'answer' | 'factcheck'
        history?: ChatTurn[]
        record?: string
        allowTextFallback?: boolean
        redactPrompt?: boolean
        routeOn?: string
      }
    ): Promise<string | null> => {
      // Off means off on every way here: no frame and no cached screen text, whichever AI is ready.
      if (settingsRef.current?.screenAsk === false) {
        setView('answer')
        setCollapsed(false)
        setCaptureError(screenOffNotice(settingsRef.current.managedKeys))
        return null
      }
      if (capturingRef.current) return null
      const epoch = meetingSessionRef.current.epoch // before setView: a boundary during the capture drops it
      const stale = (): boolean => meetingSessionRef.current.epoch !== epoch
      startTransition(() => {
        setView('answer')
        setCollapsed(false)
        setCaptureError(null)
        setCapturing(true)
      })
      capturingRef.current = true
      try {
        if (settings?.backgroundScreenContext) {
          try {
            const ctx = await window.toto.screenContext()
            if (stale()) return null
            if (ctx) {
              setScreenCapturedAt(ctx.capturedAt)
              const id = ask.run({
                mode: 'answer',
                prompt,
                label: opts?.label,
                kind: opts?.kind,
                history: opts?.history,
                redactPrompt: opts?.redactPrompt,
                routeOn: opts?.routeOn,
                context: screenRunContext(prompt, 'screen', true), // main fuses the recent speech too
                wantsScreenContext: true
              })
              if (id && opts?.record) pendingUserRef.current = { id, q: opts.record }
              return id
            }
          } catch {
            /* screen-context probe failed — fall through to a live capture below */
          }
        }
        const shot = await withCaptureTimeout(window.toto.capture())
        if (stale()) return null
        setScreenCapturedAt(shot.capturedAt)
        if (hasDisplayMismatch(shot)) setCaptureError(CAPTURE_DISPLAY_MISMATCH_NOTICE)
        const id = ask.run({
          mode: 'vision',
          image: shot.image,
          prompt,
          redactPrompt: opts?.redactPrompt,
          routeOn: opts?.routeOn,
          context: screenRunContext(prompt, 'screen'),
          label: opts?.label,
          kind: opts?.kind,
          history: opts?.history
        })
        if (id && opts?.record) pendingUserRef.current = { id, q: opts.record }
        return id
      } catch (e) {
        if (stale()) return null
        const raw = (e instanceof Error ? e.message : String(e)).replace(IPC_INVOKE_WRAPPER, '')
        const needsScreenPermission = isScreenCapturePermissionError(raw)
        setCaptureError(
          /private view/i.test(raw)
            ? 'Private View is on, so Métis couldn’t see your screen. Turn Private View off to include the screen.'
            : needsScreenPermission
              ? // Main diagnosed a specific, actionable cause (permission off / restart needed) —
                raw
              : 'Couldn’t capture your screen. Answering from context only.'
        )
        if (needsScreenPermission && !opts?.allowTextFallback) return null
        const fallbackLabel = opts?.label && /screen/i.test(opts.label) ? undefined : opts?.label
        const id = ask.run({
          mode: 'answer',
          prompt,
          redactPrompt: opts?.redactPrompt,
          routeOn: opts?.routeOn,
          context: screenRunContext(prompt, 'manual'),
          label: fallbackLabel,
          kind: opts?.kind,
          history: opts?.history
        })
        if (id && opts?.record) pendingUserRef.current = { id, q: opts.record }
        return id
      } finally {
        capturingRef.current = false
        setCapturing(false)
      }
    },
    [ask.run, settings?.backgroundScreenContext, listen]
  )

  const assist = useCallback(async (): Promise<void> => {
    if (!requireProvider()) return
    const epoch = meetingSessionRef.current.epoch // before setView: a boundary during the capture ends this assist
    setView('copilot')
    setCollapsed(false)
    setCaptureError(null)
    const canUseScreen = Boolean((settings?.screenAsk ?? true) && settings?.visionAvailable)
    if (canUseScreen) {
      if (settings?.backgroundScreenContext && typeof window.toto?.screenContext === 'function') {
        try {
          const ctx = await window.toto.screenContext()
          if (meetingSessionRef.current.epoch !== epoch) return
          if (ctx) {
            setScreenCapturedAt(ctx.capturedAt)
            suggest.run({
              mode: 'answer',
              ...assistAsk(),
              context: promptContext('screen', 4000, false),
              wantsScreenContext: true,
              label: 'Viewed screen',
              history: copilotHistoryRef.current
            })
            return
          }
        } catch {
          // Cache read failed; fall through to live capture below.
        }
      }
      try {
        const shot = await withCaptureTimeout(window.toto.capture())
        if (meetingSessionRef.current.epoch !== epoch) return
        setScreenCapturedAt(shot.capturedAt)
        if (hasDisplayMismatch(shot)) setCaptureError(CAPTURE_DISPLAY_MISMATCH_NOTICE)
        suggest.run({
          mode: 'vision',
          ...assistAsk(),
          context: promptContext('screen', 4000, false),
          image: shot.image,
          label: 'Viewed screen',
          history: copilotHistoryRef.current
        })
        return
      } catch (e) {
        if (meetingSessionRef.current.epoch !== epoch) return
        const raw = (e instanceof Error ? e.message : String(e)).replace(IPC_INVOKE_WRAPPER, '')
        const needsScreenPermission = isScreenCapturePermissionError(raw)
        setCaptureError(
          /private view/i.test(raw)
            ? 'Private View is on, so Métis couldn’t see your screen. ' +
                'Suggesting from the conversation only. Turn Private View off to include the screen.'
            : needsScreenPermission
              ? raw
              : 'Couldn’t capture your screen. Suggesting from the conversation only.'
        )
        if (needsScreenPermission) return
      }
    }
    suggest.run({
      mode: 'answer',
      ...assistAsk(),
      context: promptContext('manual', 4000, false),
      history: copilotHistoryRef.current
    })
  }, [suggest.run, settings?.screenAsk, settings?.visionAvailable, settings?.backgroundScreenContext, requireProvider])

  const submit = useCallback(() => {
    if (!requireProvider()) return
    const typed = input.trim()
    const caveman = applyCaveman(typed, settings?.askCaveman ?? DEFAULT_ASK_CAVEMAN)
    if (caveman.changed) void patch({ askCaveman: caveman.next })
    const q = caveman.visiblePrompt
    if (!q && caveman.changed) {
      setInput('')
      return
    }
    // A second Enter on the box it just emptied must not replace the answer still on its way. A card Métis
    // started by itself is no such answer.
    if (!q && (ask.answer?.streaming || (suggest.answer?.streaming && suggest.answer.outputIntent !== 'ambient')))
      return
    setCaptureError(null)
    const canUseScreen = Boolean((settings?.screenAsk ?? true) && settings?.visionAvailable)
    if (listen.listening) {
      if (!q) {
        void assist()
        return
      }
      setShowSpec(false)
      setView('copilot')
      setCollapsed(false)
      setPinned(true)
      manualSuggestTextRef.current = q
      manualSuggestIdRef.current = suggest.run({
        mode: 'answer',
        inputOrigin: 'user-typed',
        ...typedCallAsk(q),
        history: copilotHistoryRef.current
      })
    } else if (canUseScreen) {
      if (!q) {
        void askScreen('Help me with what is on my screen.', {
          history: historyRef.current,
          record: 'Help me with what is on my screen.'
        })
        return
      }
      setView('answer')
      setCollapsed(false)
      const id = ask.run({
        mode: 'answer',
        prompt: q,
        inputOrigin: 'user-typed',
        history: historyRef.current,
        // A question that stands on its own goes without the screen, so its answer can be saved and reused.
        ...(settings?.backgroundScreenContext && typedScreenUse(q) !== 'no' ? { wantsScreenContext: true } : {})
      })
      pendingUserRef.current = { id, q }
    } else {
      if (!q) {
        if (settings?.screenAsk === false) void askScreen('') // says why the screen was not looked at
        return
      }
      setView('answer')
      setCollapsed(false)
      const id = ask.run({ mode: 'answer', prompt: q, inputOrigin: 'user-typed', history: historyRef.current })
      pendingUserRef.current = { id, q } // recorded into memory when it completes
    }
    setInput('')
  }, [
    input,
    ask.answer,
    ask.run,
    suggest.answer,
    suggest.run,
    listen.listening,
    settings?.screenAsk,
    settings?.visionAvailable,
    settings?.backgroundScreenContext,
    settings?.askFollowUpMemory,
    settings?.askCaveman,
    askScreen,
    assist,
    requireProvider,
    patch
  ])
  const readySpeculative = useCallback((): { snapshot: InterventionSnapshot } | null => {
    const spec = speculative.answer
    const watermark = specWatermarkRef.current
    if (
      settings?.instantSuggestions === false ||
      !spec?.text ||
      spec.streaming ||
      spec.error ||
      !watermark.snapshot ||
      watermark.meetingStart !== meetingStartRef.current ||
      watermark.runId !== spec.id ||
      transcriptStateKey(listen.text()) !== watermark.key
    ) {
      return null
    }
    return { snapshot: watermark.snapshot }
  }, [speculative.answer, settings?.instantSuggestions, listen.text])
  const tryAdoptSpeculative = useCallback((): boolean => {
    const ready = readySpeculative()
    if (!ready || !interventionGate.isCurrent(ready.snapshot)) return false
    setShowSpec(true)
    return true
  }, [readySpeculative, interventionGate])
  onQuestionRef.current = useQuestionIntervention({
    gate: interventionGate,
    lines: listen.lines,
    listening: listen.listening,
    settings,
    suggest,
    focusCopilot: () => {
      if (view === 'answer' || view === 'copilot') {
        setView('copilot')
        setCollapsed(false)
      }
    },
    readySpeculative,
    showSpeculative: () => setShowSpec(true),
    hasManualAnswer: hasManualSuggest
  })
  // Instant-suggestion machinery (settings.instantSuggestions, default on):
  useShadowPregeneration({
    gate: interventionGate,
    lines: listen.lines,
    listening: listen.listening,
    settings,
    anyStreaming: !!(ask.answer?.streaming || suggest.answer?.streaming || speculative.answer?.streaming),
    watermarkRef: specWatermarkRef,
    runSpeculative: () =>
      speculative.run({ mode: 'suggest', outputIntent: 'prepared', context: fieldContext('conversation') }),
    commitWatermark: ({ lineCount, at, runId, snapshot }) => {
      const key = transcriptStateKey(listen.text())
      specWatermarkRef.current = { lineCount, at, key, meetingStart: meetingStartRef.current, runId, snapshot }
    }
  })
  useEffect(() => {
    if (!listen.listening || !settings?.localSuggestReady) return
    const lines = listen.lines
    if (!lines.length) return
    const w = prewarmWatermarkRef.current
    if (lines.length === w.lineCount || Date.now() - w.at < 5_000) return
    if (ask.answer?.streaming || suggest.answer?.streaming || speculative.answer?.streaming) return
    prewarmWatermarkRef.current = { lineCount: lines.length, at: Date.now() }
    void window.toto.localPrewarm() // no text: main warms from its own transcript ledger
  }, [
    listen.lines,
    listen.listening,
    settings?.localSuggestReady,
    ask.answer?.streaming,
    suggest.answer?.streaming,
    speculative.answer?.streaming
  ])
  const typedPrewarmAtRef = useRef(0)
  useEffect(() => {
    const onFocus = (): void => {
      if (listen.listening || !settings?.localFallbackReady) return
      if (Date.now() - typedPrewarmAtRef.current < 30_000) return
      typedPrewarmAtRef.current = Date.now()
      void window.toto.localPrewarm('warm')
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [listen.listening, settings?.localFallbackReady])
  useEffect(() => {
    if (!input.trim() || listen.listening) return
    if (!settings?.localFallbackReady) return
    if (ask.answer?.streaming || suggest.answer?.streaming || speculative.answer?.streaming) return
    if (recap.answer?.streaming) return // the same model may be writing the summary
    if (Date.now() - typedPrewarmAtRef.current < 30_000) return
    typedPrewarmAtRef.current = Date.now()
    void window.toto.localPrewarm(input.trim().slice(0, 2000))
  }, [
    input,
    listen.listening,
    settings?.localFallbackReady,
    ask.answer?.streaming,
    recap.answer?.streaming,
    suggest.answer?.streaming,
    speculative.answer?.streaming
  ])
  const liveSuggestId = suggest.answer?.id
  useEffect(() => {
    if (liveSuggestId) setShowSpec(false)
  }, [liveSuggestId])
  useEffect(() => {
    if (!listen.listening) setShowSpec(false)
  }, [listen.listening])
  const capture = useCallback(async () => {
    if (noticeIfBlocked(captureGate(auth.status), setOperatorGateNotice)) return
    const qScreen = input.trim() || 'Help me with what is on my screen.' // carries memory + records the turn
    if (await askScreen(qScreen, { history: historyRef.current, record: qScreen })) setInput('')
  }, [askScreen, input, auth.status])
  // A running question first, then the summary: the bar offers that Stop only on the page that shows the summary.
  const onStop = useCallback(() => {
    const [first, second] = view === 'copilot' ? [suggest, ask] : [ask, suggest]
    const running = [first, second, recap].find((run) => run.answer?.streaming)
    running?.cancel('user')
  }, [view, ask.answer, ask.cancel, suggest.answer, suggest.cancel, recap.answer, recap.cancel])

  // A replay is remembered as its first press was. A fact-check that names the other side's line was not: its label
  // quotes that line, and follow-up memory goes out with later questions.
  const rememberReplay = (id: string, prompt: string): void => {
    if (id && !prompt.includes(LAST_THEM_SLOT)) pendingUserRef.current = { id, q: ask.answer?.label ?? prompt }
  }
  const retryAnswer = useCallback(() => {
    const p = ask.answer?.prompt
    if (!p) return
    const id = ask.retry() // replays the original request verbatim (keeps the screenshot for vision retries)
    rememberReplay(id, p)
  }, [ask.answer, ask.retry])
  const goDeeper = useCallback(() => {
    const p = ask.answer?.prompt
    if (!p) return
    const id = ask.deeper() // replays the request with depth:'deeper' → a fuller answer
    rememberReplay(id, p)
  }, [ask.answer, ask.deeper])
  const clearAnswer = useCallback(() => {
    manualSuggestIdRef.current = null
    setPinned(false)
    ask.clear()
    suggest.clear()
    if (!listen.listening) setView('answer')
  }, [ask.clear, suggest.clear, listen.listening])

  return {
    memory,
    retireSpeculativeMeeting,
    showSpec,
    specWatermarkRef,
    historyRef,
    copilotHistoryRef,
    pendingUserRef,
    lastTurnAtRef,
    requireProvider,
    askScreen,
    assist,
    submit,
    capture,
    tryAdoptSpeculative,
    onStop,
    retryAnswer,
    goDeeper,
    clearAnswer,
    typedSuggestion
  }
}

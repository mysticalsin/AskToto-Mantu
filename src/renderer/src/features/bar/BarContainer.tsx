import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { PublicSettings } from '@shared/ipc'
import { Bar } from '../../components/Bar'
import {
  appendSpokenText,
  createBarSpeakToWriteController,
  type BarSpeakToWriteController,
  type BarSpeakToWriteState
} from '../../lib/bar-speak-to-write'
import { OverlayToasts, consentListenProps } from '../../components/OverlayToasts'
import { FeedbackOpenBridge, requestReporter } from '../feedback/ReporterForm'
import { CoachEdgePublisher, type CoachEdgeToolRequest } from '../../components/live-coach/CoachEdgePublisher'
import { ControlPill } from '../../components/ControlPill'
import { OverlayPeek } from '../../components/OverlayPeek'
import { RightEdgeSidecar } from '../../components/RightEdgeSidecar'
import { RightEdgeReader } from '../../components/right-edge/RightEdgeReader'
import { WalkthroughCoachDock } from '../../components/WalkthroughCoachDock'
import { CommandProposalHost } from '../../components/CommandProposalHost'
import { CloudSpeechConsentPrompt } from '../../components/CloudSpeechConsentPrompt'
import { QuickActions } from '../../components/QuickActions'
import { FailoverChip } from '../../components/FailoverChip'
import { ApiKeyPrompt } from '../../components/ApiKeyPrompt'
import { Panel } from '../../components/Panel'
import { VoiceActionsLayer } from '../../components/voice/VoiceActionsLayer'
import { useCommandPalette } from './useCommandPalette'
import { ConfirmSheet } from '../../ui/ConfirmSheet'
import { LazyPanel, SettingsSheet } from '../../ui/PanelLoading'
import { preloadView, surfaceLabel } from '../../lib/lazy-views'
import { prepareListenStartWindow, prepareTranscriptOpenWindow } from '../../lib/listen-start-window'
import { dropsMeetingStartGrant } from '../../lib/consent'
import { stopInProgress } from '../../lib/meeting-session'
import { resolveOrbMood } from '../../lib/bar-pill-orb'
import { isWindows } from '../../lib/keys'
import { overlayRestsHidden, overlayShowsSettingsSheet } from '@shared/overlay-chrome'
import { hiddenFromScreenShare } from '@shared/screen-share-visibility'
import { circleRestSpringClassName, overlayHideParkedClassName, overlaySpringClassName } from '../../lib/overlay-motion'
import { PROVIDERS, isSpotlightRefReady, providerBaseUrl, requiresUserBaseUrl } from '@shared/providers'
export { commandSpeechPanelView } from '../../components/command-speech-panel-model'

export interface BarContainerProps {
  overlayToasts?: ReactNode
  externalPreBrief?: ReactNode
  controlPill?: ReactNode
  bar?: ReactNode
  apiKeyNotice?: ReactNode | null
  [key: string]: unknown
}

export function BarContainer(props: BarContainerProps): JSX.Element {
  const { overlayToasts, externalPreBrief, controlPill, apiKeyNotice, ...raw } = props
  const {
    setRoot,
    minimized,
    windowDrag,
    onOverlayPointerEnter,
    onOverlayPointerLeave,
    view,
    rightEdgeDockVisible,
    overlayPeeked,
    showListeningChrome,
    navigationGuard,
    navigationGuardRequest,
    commandState,
    cloudConsentFlow,
    startListen,
    updateReady,
    setUpdateReady,
    newMeetingToast,
    setNewMeetingToast,
    recoveredDraftCount,
    setRecoveredDraftCount,
    setView,
    visibilityToast,
    setVisibilityToast,
    openMeetingError,
    setOpenMeetingError,
    operatorGateNotice,
    setOperatorGateNotice,
    rightsStart,
    toggleListen,
    newMeeting,
    resumePastMeeting,
    listen,
    consentReminderOpen,
    setConsentReminderOpen,
    patch,
    openSettings,
    coach,
    meetingSessionRef,
    showBarOrb,
    ask,
    suggest,
    unminimize,
    overlayOrbStyle,
    overlayLayout,
    revealOverlay,
    rightEdgeReaderShown,
    overlayIdle,
    overlaySpring,
    rightEdgePresentation,
    circleRestSpring,
    overlaySurfaceRevealed,
    setOverlaySpring,
    overlayRevealedRef,
    parkCurrentOverlayAfterHide,
    setCircleRestSpring,
    commitCircleRestMinimize,
    closeRightEdgeDock,
    focusSignal,
    input,
    setInput,
    submit,
    onStop,
    rightEdge,
    capturing,
    barBody,
    meetingStartRef,
    meetingPauseRef,
    onTogglePause,
    toggleTranscript,
    collapsed,
    setCollapsed,
    transcriptShown,
    capture,
    openIntelligenceDashboard,
    spotlightRef,
    spotlightRefReady,
    onBarHistory,
    liveError,
    onBarSettings,
    openRightEdgeReader,
    readerDetailErrors,
    rightEdgeCopy,
    rightEdgeReaderKind,
    readerTone,
    leaveRightEdgeReader,
    hideRightEdgeReader,
    rightEdgeReaderScroll,
    rightEdgeReaderBody,
    showWideMeetingChrome,
    onQuickAction,
    recapSaveError,
    setRecapSaveError,
    failoverDismissedAt,
    setFailoverDismissedAt,
    refresh,
    nudgeExpired,
    isPanelBody,
    panelOpen,
    body,
    captureAccel,
    mode,
    onSetMode,
    hasAnswer,
    clearAnswer,
    ctxCapturedAt,
    onToggleThinking,
    onBarMinimize,
    canMinimize,
    onToggleStealth,
    onTogglePanel,
    stealthLocked,
    canTogglePanel,
    consentObjectionStopped,
    onDismissConsentObjectionStopped,
    onConsentObjectionStop,
    submitAskPrompt,
    coachToolReq: externalCoachToolReq,
    onClearCoachToolReq,
    openCoachEdgeTool: externalOpenCoachEdgeTool,
    openPastMeeting,
    isMorphing: externalIsMorphing,
    cancelSpeakToWriteRef
  } = raw as Record<string, any>
  const settings = raw.settings as PublicSettings | null
  const [speakingToWrite, setSpeakingToWrite] = useState<BarSpeakToWriteState>('idle')
  const [speakToWriteMessage, setSpeakToWriteMessage] = useState<string | null>(null)
  const [speakFocusBump, setSpeakFocusBump] = useState(0)
  const speakingToWriteRef = useRef<BarSpeakToWriteState>(speakingToWrite)
  speakingToWriteRef.current = speakingToWrite
  const latestInputRef = useRef(typeof input === 'string' ? input : '')
  latestInputRef.current = typeof input === 'string' ? input : ''
  const speakBaseInputRef = useRef<string | null>(null)
  const latestSetInputRef = useRef(setInput)
  latestSetInputRef.current = setInput
  const latestSettingsRef = useRef(settings)
  latestSettingsRef.current = settings
  const speakControllerRef = useRef<BarSpeakToWriteController | null>(null)
  const barCallbacksRef = useRef({
    showListeningChrome: Boolean(showListeningChrome),
    listening: Boolean(listen?.listening),
    minimized: Boolean(minimized),
    rightEdgePresentation: Boolean(rightEdgePresentation),
    view: typeof view === 'string' ? view : '',
    collapsed: Boolean(collapsed),
    transcriptShown: Boolean(transcriptShown),
    toggleListen,
    toggleTranscript,
    patch,
    submit,
    onBarMinimize
  })
  barCallbacksRef.current = {
    showListeningChrome: Boolean(showListeningChrome),
    listening: Boolean(listen?.listening),
    minimized: Boolean(minimized),
    rightEdgePresentation: Boolean(rightEdgePresentation),
    view: typeof view === 'string' ? view : '',
    collapsed: Boolean(collapsed),
    transcriptShown: Boolean(transcriptShown),
    toggleListen,
    toggleTranscript,
    patch,
    submit,
    onBarMinimize
  }
  const [localCoachToolReq, setLocalCoachToolReq] = useState<CoachEdgeToolRequest | null>(null)
  const localCoachToolSeqRef = useRef(0)
  const coachToolReq = externalCoachToolReq !== undefined ? externalCoachToolReq : localCoachToolReq
  const clearCoachToolReq = useCallback(() => {
    if (typeof onClearCoachToolReq === 'function') onClearCoachToolReq()
    else setLocalCoachToolReq(null)
  }, [onClearCoachToolReq])
  const openCoachEdgeTool = useCallback(
    (tool: 'prep' | 'demo', company?: string) => {
      if (typeof externalOpenCoachEdgeTool === 'function') {
        externalOpenCoachEdgeTool(tool, company)
        return
      }
      if (settings?.managedKeys?.includes('liveCoach') && !settings?.liveCoach) {
        openSettings?.('modes', 'Live Coach is managed off by your organization.')
        return
      }
      if (!settings?.liveCoach) void patch?.({ liveCoach: true })
      setLocalCoachToolReq({ tool, ...(company ? { company } : {}), seq: ++localCoachToolSeqRef.current })
    },
    [externalOpenCoachEdgeTool, openSettings, patch, settings?.liveCoach, settings?.managedKeys]
  )
  const runDeeperAsk = useCallback(
    (prompt: string) => {
      if (typeof submitAskPrompt === 'function') {
        submitAskPrompt(prompt)
        return
      }
      if (typeof ask?.run === 'function') {
        setView?.('answer')
        setCollapsed?.(false)
        ask.run({ mode: 'answer', prompt, inputOrigin: 'user-typed' })
      } else if (typeof setInput === 'function') {
        setInput(prompt)
      }
    },
    [ask, setCollapsed, setInput, setView, submitAskPrompt]
  )
  const palette = useCommandPalette({
    settings,
    listening: Boolean(listen?.listening),
    minimized: Boolean(minimized),
    unminimize: () => unminimize?.(),
    revealOverlay: () => revealOverlay?.(),
    toggleListen: () => toggleListen?.(),
    capture: () => capture?.(),
    onQuickAction: (kind) => onQuickAction?.(kind),
    openIntelligenceDashboard: () => openIntelligenceDashboard?.(),
    onBarHistory: () => onBarHistory?.(),
    openSettings: (tab, notice) => openSettings?.(tab, notice),
    onToggleStealth: () => onToggleStealth?.(),
    patch: (p) => patch?.(p),
    onOpenCoachTool: openCoachEdgeTool,
    onOpenMeeting: (file) => openPastMeeting?.(file),
    onShortcutOpen: () => openSettings?.('shortcuts'),
    submitAsk: runDeeperAsk,
    buildCommands: false
  })

  useEffect(() => {
    const controller = createBarSpeakToWriteController({
      getAsrBackend: () => latestSettingsRef.current?.asrEngine,
      getLanguage: () => latestSettingsRef.current?.asrLanguage,
      getMicDeviceId: () => latestSettingsRef.current?.micDeviceId,
      parakeetFeed: (samples, speaker, startedAt, partial, language) =>
        window.toto.parakeetFeed(samples, speaker, startedAt, partial, language),
      appleSpeechFeed: !isWindows
        ? (samples, speaker, startedAt, partial) => window.toto.appleSpeechFeed(samples, speaker, startedAt, partial)
        : undefined,
      whisperSherpaFeed: (samples, speaker, startedAt, partial, language) =>
        window.toto.whisperSherpaFeed(samples, speaker, startedAt, partial, language),
      cohereSherpaFeed: (samples, speaker, startedAt, partial, language) =>
        window.toto.cohereSherpaFeed(samples, speaker, startedAt, partial, language),
      onStateChange: (nextState, message) => {
        if (nextState === 'listening') {
          speakBaseInputRef.current = latestInputRef.current
        } else if (nextState === 'error') {
          speakBaseInputRef.current = null
        }
        setSpeakingToWrite(nextState)
        setSpeakToWriteMessage(message ?? null)
      },
      onPartialTranscript: (liveText) => {
        const base = speakBaseInputRef.current ?? latestInputRef.current
        const next = appendSpokenText(base, liveText)
        latestInputRef.current = next
        if (typeof latestSetInputRef.current === 'function') {
          latestSetInputRef.current(next)
        }
      },
      onTranscript: (text) => {
        const base = speakBaseInputRef.current ?? latestInputRef.current
        const next = appendSpokenText(base, text)
        speakBaseInputRef.current = null
        latestInputRef.current = next
        if (typeof latestSetInputRef.current === 'function') {
          latestSetInputRef.current(next)
        }
        setSpeakFocusBump((n) => n + 1)
      }
    })
    speakControllerRef.current = controller
    return () => {
      controller.dispose()
      speakControllerRef.current = null
    }
  }, [])

  const onToggleSpeakToWrite = useCallback(() => {
    void speakControllerRef.current?.toggle()
  }, [])

  const cancelSpeakToWrite = useCallback((): boolean => {
    const controllerState = speakControllerRef.current?.getState()
    const active =
      speakingToWriteRef.current !== 'idle' || (controllerState !== undefined && controllerState !== 'idle')
    if (!active) return false
    speakControllerRef.current?.cancel()
    speakBaseInputRef.current = null
    return true
  }, [])

  useEffect(() => {
    if (!cancelSpeakToWriteRef) return
    cancelSpeakToWriteRef.current = cancelSpeakToWrite
    return () => {
      if (cancelSpeakToWriteRef.current === cancelSpeakToWrite) cancelSpeakToWriteRef.current = null
    }
  }, [cancelSpeakToWrite, cancelSpeakToWriteRef])

  const barHidden = Boolean(
    minimized || showBarOrb || overlayPeeked || rightEdgeReaderShown || rightEdgeDockVisible || rightEdgePresentation
  )
  useEffect(() => {
    if (barHidden) cancelSpeakToWrite()
    if (typeof document === 'undefined') return
    const onVisibility = (): void => {
      if (document.hidden) cancelSpeakToWrite()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [barHidden, cancelSpeakToWrite])

  const handleBarSubmit = useCallback(() => {
    cancelSpeakToWrite()
    barCallbacksRef.current.submit?.()
  }, [cancelSpeakToWrite])

  const isMorphing = typeof externalIsMorphing === 'boolean' ? externalIsMorphing : circleRestSpring !== 'idle'

  const onBarToggleListen = useCallback((): void => {
    const cur = barCallbacksRef.current
    prepareListenStartWindow({
      listening: Boolean(cur.showListeningChrome || cur.listening),
      minimized: cur.minimized,
      rightEdgePresentation: cur.rightEdgePresentation,
      view: cur.view,
      innerHeight: typeof window !== 'undefined' ? window.innerHeight : 0,
      resize: (height) => {
        if (typeof window !== 'undefined') window.toto?.resize?.(height)
      },
      preloadCopilot: () => void preloadView('copilot')
    })
    cur.toggleListen?.()
  }, [])

  const onBarToggleTranscript = useCallback((): void => {
    const cur = barCallbacksRef.current
    prepareTranscriptOpenWindow({
      transcriptShown: Boolean(cur.view === 'copilot' && !cur.collapsed && cur.transcriptShown),
      minimized: cur.minimized,
      rightEdgePresentation: cur.rightEdgePresentation,
      innerHeight: typeof window !== 'undefined' ? window.innerHeight : 0,
      resize: (height) => {
        if (typeof window !== 'undefined') window.toto?.resize?.(height)
      },
      preloadCopilot: () => void preloadView('copilot')
    })
    cur.toggleTranscript?.()
  }, [])

  const onHideIt = useCallback((): void => {
    void barCallbacksRef.current.patch?.({ contentProtection: true })
  }, [])

  const handleBarMinimize = useCallback((): void => {
    cancelSpeakToWrite()
    barCallbacksRef.current.onBarMinimize?.()
  }, [cancelSpeakToWrite])
  const interactiveTopIslandPill =
    Boolean(overlayPeeked) && !rightEdgeDockVisible && !rightEdgePresentation && !overlayRestsHidden(overlayLayout)
  return (
    // Root drag is withheld while minimized: ControlPill arms its own drag, and both would double every move.
    <div
      ref={setRoot}
      {...(minimized ? {} : windowDrag)}
      // Auto-hide (MQA-274): enter reveals the bar from the peek strip, leave arms the grace collapse (reducer).
      // Suppress immediate hover-expand while parked on the interactive top-center Liquid-Morph Pill so the user
      // can calmly click the satellite record circle without the full bar snapping open.
      onMouseEnter={interactiveTopIslandPill ? undefined : onOverlayPointerEnter}
      onMouseLeave={onOverlayPointerLeave}
      data-morphing={isMorphing ? '' : undefined}
      data-settings-surface={overlayShowsSettingsSheet(view, minimized) || undefined}
      data-surface-view={`${view}:${panelOpen ? 'panel' : 'bar'}:${showListeningChrome ? 'listen' : 'idle'}:${transcriptShown ? 'tx' : 'notx'}`}
      className={[
        'relative flex w-full flex-col gap-2',
        // Settings fills the 880×800 surface (without h-full its last rows clipped); circle rest must not keep
        // h-full or the hug becomes a Settings-tall gray slab.
        overlayShowsSettingsSheet(view, minimized) ? 'h-full min-h-0' : '',
        // The absolutely positioned right-edge drawer needs its host to fill the 360×560 sidecar window.
        rightEdgeDockVisible ? 'h-full min-h-0' : '',
        // Stealth (contentProtection) paints a halo ~34px past the widget (.aw-hidden-rainbow) that the hugging
        // window would clip into a flat band, so the transparent margin widens only while invisible; Settings is
        // opaque glass and skips the 20px stealth pad.
        overlayPeeked
          ? 'p-0'
          : rightEdgeDockVisible
            ? 'p-0'
            : overlayShowsSettingsSheet(view, minimized)
              ? 'p-1.5'
              : hiddenFromScreenShare(settings?.contentProtection) && !minimized
                ? 'p-5 stealth-glow'
                : 'p-1.5',
        showListeningChrome ? 'listening' : ''
      ].join(' ')}
    >
      <ConfirmSheet guard={navigationGuard} request={navigationGuardRequest} />
      {overlayShowsSettingsSheet(view, minimized) ? null : <WalkthroughCoachDock />}
      <CommandProposalHost state={commandState} />
      <CloudSpeechConsentPrompt flow={cloudConsentFlow} onStart={startListen} />
      <FeedbackOpenBridge openSettings={typeof openSettings === 'function' ? openSettings : undefined} />
      {overlayToasts ?? (
        <OverlayToasts
          minimized={minimized}
          updateReady={updateReady}
          onDismissUpdate={() => setUpdateReady({ open: false })}
          newMeetingToast={newMeetingToast}
          onDismissNewMeeting={() => setNewMeetingToast(false)}
          recoveredDraftCount={recoveredDraftCount}
          onOpenRecoveredHistory={() => {
            setRecoveredDraftCount(0)
            if (minimized) unminimize?.()
            setCollapsed?.(false)
            setView('history')
          }}
          onDismissRecoveredDrafts={() => setRecoveredDraftCount(0)}
          visibilityToast={visibilityToast}
          onDismissVisibility={() => setVisibilityToast(null)}
          openMeetingError={openMeetingError}
          onDismissOpenMeetingError={() => setOpenMeetingError(null)}
          operatorGateNotice={operatorGateNotice}
          onDismissOperatorGate={() => setOperatorGateNotice(null)}
          onListenRightsReady={() =>
            rightsStart.runPending(
              { listen: toggleListen, 'new-meeting': newMeeting, resume: resumePastMeeting },
              listen.listening
            )
          }
          {...consentListenProps(listen, showListeningChrome)}
          lastConsentReminderAt={settings?.lastConsentReminderAt ?? 0}
          requireConsentIndicator={settings?.requireConsentIndicator ?? false}
          consentReminderOpen={consentReminderOpen}
          onConsentReminderOpenChange={(open) => {
            setConsentReminderOpen(open)
            if (open) void dropsMeetingStartGrant('consent-wait')
          }}
          onDeclineConsent={() => {
            if (dropsMeetingStartGrant('decline')) setConsentReminderOpen(false)
          }}
          onCancelConsent={() => {
            if (dropsMeetingStartGrant('cancel')) setConsentReminderOpen(false)
          }}
          onDismissConsent={() => {
            if (dropsMeetingStartGrant('dismiss')) setConsentReminderOpen(false)
          }}
          onAckConsentReminder={() => void patch({ lastConsentReminderAt: Date.now() })}
          onOpenShortcuts={() => openSettings('shortcuts')}
          onOpenSpeechSettings={() => openSettings('audio')}
          onOpenReport={() => {
            requestReporter('crash')
            if (typeof openSettings === 'function') openSettings('about')
          }}
          consentLanguage={
            (settings?.outputLanguage && settings.outputLanguage !== 'auto'
              ? settings.outputLanguage
              : settings?.asrLanguage) || null
          }
          consentObjectionStopped={consentObjectionStopped === true}
          onDismissConsentObjectionStopped={onDismissConsentObjectionStopped}
          onConsentObjectionStop={onConsentObjectionStop}
        />
      )}
      {externalPreBrief}
      <CoachEdgePublisher
        coach={coach}
        listening={listen.listening}
        stopping={stopInProgress(meetingSessionRef.current)}
        contentProtection={hiddenFromScreenShare(settings?.contentProtection)}
        onHideIt={onHideIt}
        onAskDeeper={palette.askDeeperFromCue}
        onEnableMajorMedia={palette.enableMajorMedia}
        requestedTool={coachToolReq}
        onClearRequestedTool={clearCoachToolReq}
      />
      {showBarOrb ? (
        <div className="control-pill-enter flex w-full justify-center">
          {controlPill ?? (
            <ControlPill
              orbMood={resolveOrbMood({
                factcheck: ask?.answer?.kind === 'factcheck' && !!ask?.answer?.streaming,
                thinking: !!(ask?.answer?.streaming || suggest?.answer?.streaming)
              })}
              listening={showListeningChrome}
              degradedNote={listen.captureDegraded?.note ?? null}
              onExpand={unminimize}
              orbStyle={overlayOrbStyle}
            />
          )}
        </div>
      ) : overlayPeeked && !rightEdgeDockVisible ? (
        <OverlayPeek
          rest={overlayRestsHidden(overlayLayout) ? 'hide' : 'island'}
          listening={!showListeningChrome ? 'off' : listen.captureDegraded ? 'degraded' : 'on'}
          onReveal={revealOverlay}
          onToggleListen={toggleListen}
          stealth={hiddenFromScreenShare(settings?.contentProtection)}
        />
      ) : (
        <>
          {/* Hide/Island: overlay-spring. Bar Circle/Jarvis: circle-rest-spring only. While the Reader is up the
              dock stays mounted but hidden (out of the tab order and the accessibility tree). */}
          <div
            hidden={rightEdgeReaderShown || undefined}
            className={[
              overlayIdle
                ? overlaySpringClassName(overlaySpring, rightEdgePresentation ? 'right' : 'top')
                : circleRestSpringClassName(circleRestSpring),
              overlayIdle && !rightEdgePresentation
                ? overlayHideParkedClassName(overlaySpring, overlaySurfaceRevealed, overlayRestsHidden(overlayLayout))
                : '',
              // The drawer's own position is absolute. Keep this animation host full-height too so
              // percentage heights resolve to the 360×560 native sidecar rather than its empty flow box.
              rightEdgeDockVisible ? 'h-full' : ''
            ].join(' ')}
            onAnimationEnd={(e) => {
              if (e.target !== e.currentTarget) return
              if (overlayIdle) {
                if (overlaySpring === 'in') setOverlaySpring('settled')
                if (overlaySpring === 'out' && !overlayRevealedRef.current) {
                  parkCurrentOverlayAfterHide()
                  setOverlaySpring('rest')
                }
                return
              }
              if (circleRestSpring === 'expand') setCircleRestSpring('idle')
              if (circleRestSpring === 'collapse') commitCircleRestMinimize()
            }}
          >
            {/* One dock element in one tree position, parked or revealed: flipping `open` never re-mounts it. */}
            {rightEdgeDockVisible ? (
              <RightEdgeSidecar
                open={!overlayPeeked}
                onOpen={revealOverlay}
                onClose={closeRightEdgeDock}
                canClose={rightEdgeDockVisible}
                focusSignal={focusSignal}
                commandState={commandState}
                value={input}
                onChange={setInput}
                onSubmit={handleBarSubmit}
                onStop={onStop}
                onComposerActivity={rightEdge.noteComposerActivity}
                onComposingChange={rightEdge.setComposing}
                busy={capturing || ask?.answer?.streaming === true || suggest?.answer?.streaming === true}
                stoppable={ask?.answer?.streaming === true || suggest?.answer?.streaming === true}
                body={barBody}
                listening={listen.listening}
                paused={listen.paused}
                startedAt={meetingStartRef.current}
                pausedMs={meetingPauseRef.current.pausedMs}
                pausedAt={meetingPauseRef.current.pausedAt}
                onToggleListen={toggleListen}
                onTogglePause={onTogglePause}
                onTranscript={toggleTranscript}
                transcriptShown={view === 'copilot' && !collapsed && transcriptShown}
                capturing={capturing}
                onCapture={capture}
                onOpenIntelligence={openIntelligenceDashboard}
                onSpotlightRef={spotlightRef}
                spotlightReady={spotlightRefReady}
                onHistory={onBarHistory}
                liveNotice={liveError}
                onSettings={onBarSettings}
                onOpenReader={openRightEdgeReader}
                detailsAvailable={commandState.proposalId !== null || readerDetailErrors.length > 0}
                readerStrings={rightEdgeCopy} stealth={hiddenFromScreenShare(settings?.contentProtection)}
              />
            ) : rightEdgePresentation ? null : (
              <Bar
                value={input}
                onChange={setInput}
                onSubmit={handleBarSubmit}
                onStop={onStop}
                busy={(ask?.answer?.streaming || suggest?.answer?.streaming) ?? false}
                listening={showListeningChrome}
                onToggleListen={onBarToggleListen}
                paused={listen.paused}
                captureDegraded={listen.captureDegraded}
                captureHealth={listen.captureHealth}
                noSpeechWarning={listen.noSpeechWarning}
                recognizerStatus={listen.recognizerStatus}
                onTogglePause={onTogglePause}
                onCapture={capture}
                capturing={capturing}
                captureAccel={captureAccel}
                mode={mode}
                onSetMode={onSetMode}
                hasAnswer={hasAnswer}
                body={barBody}
                onBack={hasAnswer ? clearAnswer : undefined}
                screenCapturedAt={ctxCapturedAt}
                onTranscript={onBarToggleTranscript}
                transcriptShown={view === 'copilot' && !collapsed && transcriptShown}
                customModes={settings?.customModes}
                canPrewarm={!!settings?.visionAvailable && (settings?.screenAsk ?? true)}
                thinkingOn={settings?.thinkingMode === 'always'}
                onToggleThinking={onToggleThinking}
                onSpotlightRef={spotlightRef}
                spotlightReady={isSpotlightRefReady(
                  settings?.hasKeys ?? {},
                  settings?.dustWorkspaceId ?? '',
                  settings?.providerModelsSpotlightRef ?? {},
                  null
                )}
                onHistory={onBarHistory}
                onSettings={onBarSettings}
                onMinimize={handleBarMinimize}
                canMinimize={canMinimize}
                orbStyle={overlayOrbStyle}
                orbMood={resolveOrbMood({
                  factcheck: ask?.answer?.kind === 'factcheck' && !!ask?.answer?.streaming,
                  thinking: !!(ask?.answer?.streaming || suggest?.answer?.streaming)
                })}
                stealth={hiddenFromScreenShare(settings?.contentProtection)}
                onToggleStealth={onToggleStealth}
                stealthLocked={stealthLocked}
                startedAt={meetingStartRef.current}
                pausedMs={meetingPauseRef.current.pausedMs}
                pausedAt={meetingPauseRef.current.pausedAt}
                panelOpen={panelOpen}
                onTogglePanel={onTogglePanel}
                canTogglePanel={canTogglePanel}
                focusSignal={(focusSignal ?? 0) + speakFocusBump}
                speakingToWrite={speakingToWrite}
                speakToWriteMessage={speakToWriteMessage}
                onToggleSpeakToWrite={onToggleSpeakToWrite}
              />
            )}
          </div>
          {/* Main sized the window to readerRect before reporting the 'reader' surface; the Reader fades in. */}
          {rightEdgeReaderShown && rightEdgeReaderKind !== null ? (
            <RightEdgeReader
              kind={rightEdgeReaderKind}
              strings={rightEdgeCopy}
              tone={readerTone}
              onAttention={() => openRightEdgeReader('details')}
              meeting={
                showListeningChrome && meetingStartRef.current > 0
                  ? {
                      startedAt: meetingStartRef.current,
                      paused: listen.paused,
                      pausedMs: meetingPauseRef.current.pausedMs,
                      pausedAt: meetingPauseRef.current.pausedAt
                    }
                  : null
              }
              consentDot={showListeningChrome}
              onBack={leaveRightEdgeReader}
              onHide={hideRightEdgeReader}
              liveCount={listen.lines.length}
              scrollMemory={rightEdgeReaderScroll}
            >
              <LazyPanel label={surfaceLabel(rightEdgeReaderKind)} frame="reader" contentKey={rightEdgeReaderKind}>
                {rightEdgeReaderBody}
              </LazyPanel>
            </RightEdgeReader>
          ) : null}
          {/* The parked right-edge window is its rail: nothing but the dock above renders in it; the Reader
              fills its window alone. */}
          {overlayPeeked || rightEdgeReaderShown ? null : (
            <>
              {/* Quick actions render as their own row UNDER the whole bar (including its toolbar), only
                  while a meeting is actively being listened to — clean bar with nothing under it at launch
                  and after a meeting ends (Review screen), per Tony's ask. */}
              {showWideMeetingChrome && (
                <QuickActions
                  onAction={onQuickAction}
                  rainbowRing={settings?.quickActionsRainbow !== false}
                  providerReady={Boolean(
                    settings?.providerReady ||
                      settings?.localFallbackReady ||
                      settings?.localSuggestReady ||
                      settings?.localSummaryReady ||
                      settings?.localVisionReady
                  )}
                />
              )}
              {/* Listen-engine status (offline/reconnecting/crash notes) — shown regardless of which view is
                  active. Copilot already renders the same `listen.error` text inline among its chips, so skip
                  it there to avoid showing the same note twice; every other view has no other place for it. */}
              {showWideMeetingChrome && liveError && view !== 'copilot' && (
                <div
                  title={liveError ?? undefined}
                  className={
                    'fade-up rounded-xl border border-[var(--color-danger)]/30 ' +
                    'bg-[var(--color-danger)]/10 px-3 py-1.5 text-[11px] leading-snug ' +
                    'text-[var(--color-danger)] line-clamp-2'
                  }
                >
                  {liveError}
                </div>
              )}
              {/* Opening a past meeting failed (recallRead ok:false) — shown regardless of view, since the
                  click that triggered it can come from History, Settings' Mantu Intelligence list, or Review's
                  own Recent-meetings/Related panel. Dismissible since it's a one-off, not a recurring status. */}
              {openMeetingError && (
                <div
                  className={
                    'fade-up flex items-center justify-between gap-2 rounded-xl border ' +
                    'border-[var(--color-danger)]/30 bg-[var(--color-danger)]/10 px-3 py-1.5 text-[11px] ' +
                    'leading-snug text-[var(--color-danger)]'
                  }
                >
                  <span className="line-clamp-2">{openMeetingError}</span>
                  <button
                    type="button"
                    onClick={() => setOpenMeetingError(null)}
                    className="no-drag shrink-0 opacity-70 hover:opacity-100"
                    aria-label="Dismiss"
                  >
                    ×
                  </button>
                </div>
              )}
              {/* Writing a generated recap back to its .md was refused. The text itself is still on screen
                  (recapGenTarget stays set), but it exists nowhere else — say so while the user can still act
                  on it, instead of letting them navigate away and lose it. */}
              {recapSaveError && (
                <div
                  className={
                    'fade-up flex items-center justify-between gap-2 rounded-xl border ' +
                    'border-[var(--color-danger)]/30 bg-[var(--color-danger)]/10 px-3 py-1.5 text-[11px] ' +
                    'leading-snug text-[var(--color-danger)]'
                  }
                >
                  <span className="line-clamp-2">Couldn’t save this summary: {recapSaveError}</span>
                  <button
                    type="button"
                    onClick={() => setRecapSaveError(null)}
                    className="no-drag shrink-0 opacity-70 hover:opacity-100"
                    aria-label="Dismiss"
                  >
                    ×
                  </button>
                </div>
              )}
              {/* MQA-053 / MQA-059: the ACTIVE provider's credential stopped working and cross-provider
                  failover absorbed it, so the ask still returned a normal-looking answer. providerReady is
                  derived from "a key string exists", never from whether that key works, so the CTA below
                  cannot fire — and Settings goes on showing this provider as active with a key saved. Without
                  this the degradation is permanent and silent: every later ask runs on a different vendor,
                  at a different cost, over a different data path, and the user is never given the one fact
                  that would let them fix it. Scoped to reasons the user must ACT on (a rejected credential,
                  spent credit); a 60s rate limit or a session cap that resets itself is what "Backups &
                  limits" already promises to ride out automatically, and nagging about those would train the
                  user to ignore this. Not dismissible — it is a standing state, not an event, and it clears
                  itself the moment that provider answers again or its key is changed. */}
              {settings &&
                view !== 'settings' &&
                !showListeningChrome &&
                (() => {
                  const dead = (settings.unhealthyProviders ?? []).find(
                    (u) => u.provider === settings.provider && (u.reason === 'auth' || u.reason === 'quota-exhausted')
                  )
                  if (!dead) return null
                  const label = PROVIDERS[settings.provider]?.label ?? settings.provider
                  const isCli = PROVIDERS[settings.provider]?.kind === 'cli'
                  const what =
                    dead.reason === 'quota-exhausted'
                      ? `${label} is out of credit`
                      : isCli
                        ? `Your ${label} session was rejected`
                        : `Your ${label} key was rejected`
                  const remedy =
                    dead.reason === 'quota-exhausted'
                      ? 'Top it up or switch provider'
                      : isCli
                        ? 'Reconnect it'
                        : 'Update it'
                  return (
                    <button
                      type="button"
                      onClick={() => openSettings('ai', `${what}. Métis is answering with another provider meanwhile.`)}
                      className={
                        'no-drag focus-ring fade-up flex items-center justify-center gap-1.5 ' +
                        'whitespace-nowrap rounded-xl border border-[var(--color-warn)]/30 ' +
                        'bg-[var(--color-warn)]/10 px-3 py-1.5 text-[11px] font-medium ' +
                        'text-[color:var(--color-warn)]'
                      }
                    >
                      {what}. Métis is using another provider. {remedy} in Settings → AI.
                    </button>
                  )
                })()}
              {/* Wave 2 — one-shot failover chip (docs/PROVIDER-ROUTING-POLICY.md). Distinct from the standing
                  dead-key banner above: this is an EVENT (primary hopped once), dismissible, and clears via
                  dismissFailoverNotice so it never nags every poll. */}
              {settings?.lastFailover &&
                settings.lastFailover.at > failoverDismissedAt &&
                view !== 'settings' &&
                !showListeningChrome && (
                  <FailoverChip hop={settings.lastFailover} onHide={setFailoverDismissedAt} refresh={refresh} />
                )}
              {/* Suppressed once the on-device safety net can answer (matches requireProvider gate). */}
              {apiKeyNotice ??
                (settings &&
                  !rightEdgeDockVisible &&
                  !settings.providerReady &&
                  !settings.localFallbackReady &&
                  !nudgeExpired &&
                  view !== 'settings' &&
                  !showListeningChrome &&
                  (() => {
                    const activeDef = PROVIDERS[settings.provider]
                    // MQA-216: same three cases as requireProvider above, in the same order.
                    const blockedByOrg =
                      !!settings.allowedProviders && !settings.allowedProviders.includes(settings.provider)
                    const needsEndpoint =
                      requiresUserBaseUrl(settings.provider) && !providerBaseUrl(settings.provider, settings).trim()
                    const cta =
                      activeDef.kind === 'cli'
                        ? `Connect ${activeDef.label} in Settings`
                        : blockedByOrg
                          ? 'Switch to an approved provider'
                          : needsEndpoint
                            ? `Add your ${activeDef.label} endpoint URL`
                            : `Set up ${activeDef.label} in Settings`
                    const notice = blockedByOrg
                      ? 'Your organization restricts which providers you can use. Switch to an approved provider here.'
                      : needsEndpoint
                        ? `No endpoint URL set for ${activeDef.label}. Open Settings → Advanced and add it.`
                        : 'Sign in to use your company AI, or connect your AI CLI in Settings.'
                    return <ApiKeyPrompt label={cta} onOpen={() => openSettings('ai', notice)} />
                  })())}
              {isPanelBody &&
                panelOpen &&
                (overlayShowsSettingsSheet(view, minimized) ? (
                  // Settings is its own self-contained panel; render directly under the bar (bar stays on top).
                  <SettingsSheet className="flex min-h-0 flex-1 flex-col">{body}</SettingsSheet>
                ) : (
                  <Panel>
                    <LazyPanel label={surfaceLabel(view)} frame="panel" contentKey={view}>
                      {body}
                    </LazyPanel>
                  </Panel>
                ))}
            </>
          )}
        </>
      )}
      <VoiceActionsLayer
        placement={rightEdgeDockVisible ? 'right-edge' : 'top-center'}
        soundCues={settings?.soundCues ?? true}
        hintsShown={settings?.voiceActions?.firstUseHintsShown ?? 0}
      />
    </div>
  )
}

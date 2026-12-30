import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import type { MetisCommandState, PublicSettings, SettingsPatch } from '@shared/ipc'
import type { RendererView } from '@shared/renderer-view'
import type { OpenTab } from '../../lib/app-launch'
import type { UpdateReadyState } from '../../lib/update-ready'
import type { VisibilityToastState } from '../../components/VisibilityToast'
import type { SidecarReaderTarget } from '../../components/RightEdgeSidecar'
import type { RightEdgeReaderKind, RightEdgeReaderScrollMemory } from '../../components/right-edge/RightEdgeReader'
import { readerKindForView } from '../../components/right-edge/RightEdgeReader'
import { rightEdgeStrings } from '../../lib/right-edge/strings'
import { setPinned, unpinOnEscape, usePinned } from '../../lib/overlay-pin'
import { justFinishedSetup } from '../../lib/onboarding-boot'
import {
  AUTO_HIDE_GRACE_MS,
  REVEAL_DWELL_MS,
  initialAutoHideState,
  isRevealed as isOverlayRevealed,
  reduceAutoHide
} from '../../lib/overlay-autohide'
import {
  reduceRightEdgeDismissalLock,
  shouldIgnoreRightEdgeNativeHover,
  type RightEdgeDismissalLockState
} from '../../lib/right-edge-dismissal-lock'
import {
  overlayAllowsMinimize,
  overlayHoverForced,
  overlayHoverIdle,
  overlayRestsHidden,
  overlayShowsBarOrb,
  overlayUsesHover,
  parseOverlayLayout,
  shouldForceParkOnBecameIdle,
  shouldRevealParkedOnLeftIdle
} from '@shared/overlay-chrome'
import { resolveOverlayPresentation } from '@shared/overlay-presentation'
import type { RightEdgeSurface, RightEdgeSurfaceState } from '@shared/right-edge-state'
import { createAttentionLatch, useRightEdgePins } from '../../lib/right-edge/pins'
import { decideCircleRestMinimize, parseOverlayOrbStyle, type OverlayOrbStyle } from '@shared/overlay-orb'
import {
  CIRCLE_REST_COLLAPSE_MS,
  CIRCLE_REST_EXPAND_MS,
  OVERLAY_PARK_FALLBACK_MS,
  circleRestSpringAfterCollapse,
  circleRestSpringAfterExpand,
  overlayKeepsAskMounted,
  overlayShowPeek,
  overlaySpringAfterHide,
  overlaySpringAfterReveal,
  prefersOverlayReducedMotion,
  type CircleRestSpring,
  type OverlaySpring
} from '../../lib/overlay-motion'
import { preloadView } from '../../lib/lazy-views'
import { toggleScreenShareVisibility } from '../../lib/screen-share-visibility'
import { CONTENT_PROTECTION_DEFAULT } from '@shared/screen-share-visibility'

/** A renderer can be retired while an auto-hide callback is already queued. Parking is best effort. */
export function parkOverlayAfterHide(force = false): void {
  if (force) setPinned(false, false) // main drops the pin on a forced park
  void Promise.resolve(window.toto.parkAfterHide(force)).catch(() => {})
}

export interface OverlayChromeInput {
  settings: PublicSettings | null
  commandState: MetisCommandState
  view: RendererView
  setView: Dispatch<SetStateAction<RendererView>>
  setViewNow: Dispatch<SetStateAction<RendererView>>
  setViewRaw: Dispatch<SetStateAction<RendererView>>
  afterSurfaceExit: (commit: () => void) => void
  minimized: boolean
  setMinimized: Dispatch<SetStateAction<boolean>>
  collapsed: boolean
  setCollapsed: Dispatch<SetStateAction<boolean>>
  capturing: boolean
  input: string
  updateReady: UpdateReadyState
  newMeetingToast: boolean
  consentReminderOpen: boolean
  visibilityToast: VisibilityToastState
  openMeetingError: string | null
  operatorGateNotice: string | null
  rootElementRef: { current: HTMLElement | null }
  unminimizeRef?: { current: () => void }
  patch: (p: SettingsPatch) => Promise<PublicSettings>
  setVisibilityToast: Dispatch<SetStateAction<VisibilityToastState>>
  setSettingsInitialTab: Dispatch<SetStateAction<OpenTab | undefined>>
  setSettingsNotice: Dispatch<SetStateAction<string | undefined>>
  confirmReviewNavigation?: (startsMeeting?: boolean) => Promise<boolean>
  guardReviewNav?: (proceed: () => void, startsMeeting?: boolean) => void
}

export function useOverlayChrome(deps: OverlayChromeInput) {
  const {
    settings,
    commandState,
    view,
    setView,
    setViewNow,
    setViewRaw,
    afterSurfaceExit,
    minimized,
    setMinimized,
    collapsed,
    setCollapsed,
    capturing,
    input,
    updateReady,
    newMeetingToast,
    consentReminderOpen,
    visibilityToast,
    openMeetingError,
    operatorGateNotice,
    rootElementRef,
    unminimizeRef,
    patch,
    setVisibilityToast,
    setSettingsInitialTab,
    setSettingsNotice,
    confirmReviewNavigation = async () => true,
    guardReviewNav = (proceed: () => void) => {
      proceed()
    }
  } = deps
  const viewRef = useRef(view)
  viewRef.current = view
  const [rightEdgeSurface, setRightEdgeSurface] = useState<RightEdgeSurfaceState | null>(null)
  useEffect(() => window.toto.onRightEdgeSurface?.(setRightEdgeSurface), [])
  const overlayPresentation = resolveOverlayPresentation({
    placement: rightEdgeSurface !== null && rightEdgeSurface.surface !== 'top-center' ? 'right-edge' : 'top-center',
    layout: parseOverlayLayout(settings?.overlayLayout)
  })
  const overlayLayout = overlayPresentation.layout
  const rightEdgePresentation = overlayPresentation.surface === 'edge-chat'
  const rightEdge = useRightEdgePins({ approvalPending: rightEdgePresentation && commandState.proposalId !== null })
  const rightEdgePins = rightEdgePresentation ? rightEdge.pins : []
  const [rightEdgeReaderRequest, setRightEdgeReaderRequest] = useState<SidecarReaderTarget | null>(null)
  const [rightEdgeReaderSuspended, setRightEdgeReaderSuspended] = useState(false)
  const rightEdgeReaderKind: RightEdgeReaderKind | null =
    rightEdgePresentation && view !== 'settings' ? (rightEdgeReaderRequest ?? readerKindForView(view)) : null
  const rightEdgeReaderWanted = rightEdgeReaderKind !== null && !rightEdgeReaderSuspended
  const rightEdgeReaderKindRef = useRef(rightEdgeReaderKind)
  rightEdgeReaderKindRef.current = rightEdgeReaderKind
  const rightEdgeReaderScroll: RightEdgeReaderScrollMemory = useRef({})
  const rightEdgeCopy = rightEdgeStrings()
  const overlayOrbStyle = parseOverlayOrbStyle(settings?.overlayOrbStyle)
  const stealthTheme = settings?.stealthTheme === 'christmas' ? 'christmas' : 'aurora'
  useEffect(() => {
    if (typeof document !== 'undefined') document.documentElement.dataset.stealthTheme = stealthTheme
  }, [stealthTheme])
  const canMinimize = overlayAllowsMinimize(overlayLayout)
  const showBarOrb = overlayShowsBarOrb(overlayLayout, minimized)
  const autoHideSetting = overlayUsesHover(overlayLayout)
  const overlayIdle = overlayHoverIdle({
    usesHover: autoHideSetting,
    minimized,
    onboardingDone: !!settings?.onboardingDone,
    view,
    capturing
  })
  const pinnedOpen = usePinned()
  useEffect(() => unpinOnEscape(), [])
  const autoHideForced =
    overlayHoverForced({
      updateReady: updateReady.open,
      toast: newMeetingToast || consentReminderOpen || !!visibilityToast || !!openMeetingError || !!operatorGateNotice,
      typedInput: input.trim().length > 0
    }) ||
    pinnedOpen ||
    rightEdgePins.length > 0 ||
    rightEdgeReaderWanted
  const [autoHide, dispatchAutoHide] = useReducer(reduceAutoHide, autoHideSetting, initialAutoHideState)
  const [rightEdgeDockDismissed, setRightEdgeDockDismissed] = useState(false)
  const forceParkAfterHideRef = useRef(false)
  const keepRevealedOnIdleRef = useRef(false)
  const overlayIdleRef = useRef(overlayIdle)
  overlayIdleRef.current = overlayIdle
  const rightEdgeDismissalLockRef = useRef<RightEdgeDismissalLockState>('open')
  const parkCurrentOverlayAfterHide = useCallback((): void => {
    const force = forceParkAfterHideRef.current
    forceParkAfterHideRef.current = false
    if (rightEdgePresentation) {
      rightEdgeDismissalLockRef.current = reduceRightEdgeDismissalLock(rightEdgeDismissalLockRef.current, {
        type: 'park-settled',
        railHovering: rootElementRef.current?.matches(':hover') === true
      })
    }
    parkOverlayAfterHide(force)
  }, [rightEdgePresentation])
  const imeComposing = rightEdgePins.includes('ime')
  const closeRightEdgeDock = useCallback((): void => {
    if (imeComposing) return // the IME owns the keyboard until it commits or cancels
    rightEdgeDismissalLockRef.current = reduceRightEdgeDismissalLock(rightEdgeDismissalLockRef.current, {
      type: 'explicit-close'
    })
    forceParkAfterHideRef.current = true
    setRightEdgeDockDismissed(true)
    dispatchAutoHide({ type: 'collapse-now' })
    if (!overlayIdle) parkCurrentOverlayAfterHide()
  }, [imeComposing, overlayIdle, parkCurrentOverlayAfterHide])
  const hideRightEdgeReader = useCallback((): void => {
    if (imeComposing) return
    closeRightEdgeDock()
    if (overlayIdle) parkCurrentOverlayAfterHide()
  }, [closeRightEdgeDock, imeComposing, overlayIdle, parkCurrentOverlayAfterHide])
  // Setup ends with the overlay replacing its window: start it shown once, without changing the chosen layout.
  const setupRevealedRef = useRef(false)
  useLayoutEffect(() => {
    if (setupRevealedRef.current || !justFinishedSetup(settings)) return
    setupRevealedRef.current = true
    keepRevealedOnIdleRef.current = true
  }, [settings])
  useLayoutEffect(() => {
    dispatchAutoHide({ type: 'set-enabled', enabled: overlayIdle })
    if (overlayIdle && keepRevealedOnIdleRef.current) {
      dispatchAutoHide({ type: 'reveal-now', native: !rightEdgePresentation })
    }
  }, [overlayIdle, rightEdgePresentation])
  const minimizeSeqRef = useRef(0)
  const settingsOpenSeqRef = useRef(0)
  const rightEdgeReportSeqRef = useRef(0)
  useEffect(() => {
    if (!minimized || canMinimize) return
    minimizeSeqRef.current += 1
    setMinimized(false)
    void Promise.resolve(window.toto.minimize(false)).catch(() => {})
  }, [minimized, canMinimize])
  const prevOrbStyleRef = useRef<OverlayOrbStyle | null>(settings ? overlayOrbStyle : null)
  useEffect(() => {
    if (!settings) return
    if (prevOrbStyleRef.current === null) {
      prevOrbStyleRef.current = overlayOrbStyle
      return
    }
    if (!canMinimize) {
      prevOrbStyleRef.current = overlayOrbStyle
      if (!minimized) return
      minimizeSeqRef.current += 1
      setMinimized(false)
      void Promise.resolve(window.toto.minimize(false)).catch(() => {})
      return
    }
    if (view === 'settings') return
    const styleChanged = prevOrbStyleRef.current !== overlayOrbStyle
    prevOrbStyleRef.current = overlayOrbStyle
    const action = decideCircleRestMinimize({
      layout: overlayLayout,
      style: overlayOrbStyle,
      minimized,
      styleChanged
    })
    if (action === 'minimize') {
      minimizeSeqRef.current += 1
      setMinimized(true)
      void Promise.resolve(window.toto.minimize(true)).catch(() => {})
      return
    }
    if (action === 'expand') {
      minimizeSeqRef.current += 1
      setMinimized(false)
      void Promise.resolve(window.toto.minimize(false)).catch(() => {})
    }
  }, [settings, canMinimize, overlayLayout, overlayOrbStyle, minimized, view])
  useEffect(() => {
    dispatchAutoHide({ type: 'set-forced', forced: autoHideForced })
  }, [autoHideForced])
  useEffect(() => {
    if (!autoHide.graceArmed) return
    const t = setTimeout(() => dispatchAutoHide({ type: 'grace-elapsed' }), AUTO_HIDE_GRACE_MS)
    return () => clearTimeout(t)
  }, [autoHide.graceArmed])
  useEffect(() => {
    if (!autoHide.hoverPending) return
    const t = setTimeout(() => dispatchAutoHide({ type: 'dwell-elapsed' }), REVEAL_DWELL_MS)
    return () => clearTimeout(t)
  }, [autoHide.hoverPending])
  const overlayRevealed = isOverlayRevealed(autoHide)
  const overlaySurfaceRevealed = rightEdgePresentation && rightEdgeDockDismissed ? false : overlayRevealed
  const edgeDockParked = rightEdgePresentation && rightEdgeDockDismissed
  const [overlaySpring, setOverlaySpring] = useState<OverlaySpring>('rest')
  const [circleRestSpring, setCircleRestSpring] = useState<CircleRestSpring>('idle')
  const [expandingWindow, setExpandingWindow] = useState(false)
  const expandingWindowRef = useRef(false)
  const openingSettingsRef = useRef(false)
  const isMorphing = circleRestSpring !== 'idle' || expandingWindow
  const keepAskMounted = overlayKeepsAskMounted(rightEdgePresentation, overlayRestsHidden(overlayLayout))
  const overlayPeeked =
    (edgeDockParked && overlaySpring === 'rest') ||
    overlayShowPeek(overlayIdle, overlaySurfaceRevealed, overlaySpring, keepAskMounted)
  const rightEdgePointerRevealRef = useRef(false)
  const rightEdgePinsRef = useRef(rightEdgePins)
  rightEdgePinsRef.current = rightEdgePins
  const rightEdgeReaderShown = rightEdgeReaderWanted && !overlayPeeked && rightEdgeSurface?.surface === 'reader'
  const springIdleRef = useRef(false)
  const wasRevealedRef = useRef(overlaySurfaceRevealed)
  const overlayRevealedRef = useRef(overlaySurfaceRevealed)
  overlayRevealedRef.current = overlaySurfaceRevealed
  useLayoutEffect(() => {
    if (!overlayIdle) {
      const parked = {
        wasIdle: springIdleRef.current,
        usesHover: overlayUsesHover(overlayLayout),
        surfaceRevealed: overlaySurfaceRevealed
      }
      if (shouldRevealParkedOnLeftIdle(parked)) void Promise.resolve(window.toto.revealWidth()).catch(() => {})
      setOverlaySpring('rest')
      springIdleRef.current = false
      wasRevealedRef.current = overlaySurfaceRevealed
      return
    }
    const becameIdle = !springIdleRef.current
    springIdleRef.current = true
    const reduced = prefersOverlayReducedMotion()
    const wasRevealed = wasRevealedRef.current
    wasRevealedRef.current = overlaySurfaceRevealed
    if (becameIdle && keepRevealedOnIdleRef.current) {
      keepRevealedOnIdleRef.current = false
      void Promise.resolve(window.toto.revealWidth()).catch(() => {})
      setOverlaySpring(overlaySpringAfterReveal(reduced))
      wasRevealedRef.current = true
      return
    }
    if (shouldForceParkOnBecameIdle({ becameIdle, usesHover: overlayUsesHover(overlayLayout) })) {
      dispatchAutoHide({ type: 'collapse-now' })
      setOverlaySpring('rest')
      wasRevealedRef.current = false
      parkCurrentOverlayAfterHide()
      return
    }
    if (becameIdle && !overlaySurfaceRevealed) {
      setOverlaySpring('rest')
      parkCurrentOverlayAfterHide()
      return
    }
    if (overlaySurfaceRevealed && !wasRevealed) {
      if (rightEdgePointerRevealRef.current && rightEdgeReaderKindRef.current !== null) {
        setRightEdgeReaderSuspended(true)
        rightEdgeReportSeqRef.current += 1
        void Promise.resolve(
          window.toto.reportRightEdgeState?.({ surface: 'island', contentHeight: 0, pins: rightEdgePinsRef.current })
        ).catch(() => {})
      }
      rightEdgePointerRevealRef.current = false
      void Promise.resolve(window.toto.revealWidth()).catch(() => {})
      setOverlaySpring(overlaySpringAfterReveal(reduced))
    } else if (!overlaySurfaceRevealed && wasRevealed) {
      const next = overlaySpringAfterHide(reduced)
      setOverlaySpring(next)
      if (next === 'rest') parkCurrentOverlayAfterHide()
    }
  }, [overlayIdle, overlaySurfaceRevealed, overlayLayout, parkCurrentOverlayAfterHide])
  useEffect(() => {
    if (overlaySpring !== 'out') return
    const t = window.setTimeout(() => {
      if (overlayRevealedRef.current) return
      parkCurrentOverlayAfterHide()
      setOverlaySpring('rest')
    }, OVERLAY_PARK_FALLBACK_MS)
    return () => window.clearTimeout(t)
  }, [overlaySpring, parkCurrentOverlayAfterHide])
  const revealOverlay = useCallback(() => {
    rightEdgeDismissalLockRef.current = reduceRightEdgeDismissalLock(rightEdgeDismissalLockRef.current, {
      type: 'explicit-reveal'
    })
    rightEdgePointerRevealRef.current = false
    setRightEdgeDockDismissed(false)
    dispatchAutoHide({ type: 'pointer-enter' })
  }, [])
  const revealForVoiceAsk = useCallback(() => {
    keepRevealedOnIdleRef.current = !overlayIdleRef.current
    rightEdgeDismissalLockRef.current = reduceRightEdgeDismissalLock(rightEdgeDismissalLockRef.current, {
      type: 'explicit-reveal'
    })
    rightEdgePointerRevealRef.current = false
    setRightEdgeDockDismissed(false)
    dispatchAutoHide({ type: 'reveal-now', native: !rightEdgePresentation })
  }, [rightEdgePresentation])

  const overlayPeekedRef = useRef(overlayPeeked)
  overlayPeekedRef.current = overlayPeeked
  const onOverlayPointerEnter = useCallback(() => {
    if (rightEdgePresentation) {
      const nextLock = reduceRightEdgeDismissalLock(rightEdgeDismissalLockRef.current, {
        type: 'renderer-pointer-enter'
      })
      rightEdgeDismissalLockRef.current = nextLock
      if (nextLock !== 'open') return
      setRightEdgeDockDismissed(false)
      if (overlayPeekedRef.current) rightEdgePointerRevealRef.current = true
    }
    dispatchAutoHide({ type: 'pointer-enter' })
  }, [rightEdgePresentation])
  const onOverlayPointerLeave = useCallback(() => {
    rightEdgePointerRevealRef.current = false
    if (rightEdgePresentation) {
      const previousLock = rightEdgeDismissalLockRef.current
      const nextLock = reduceRightEdgeDismissalLock(previousLock, { type: 'renderer-pointer-leave' })
      rightEdgeDismissalLockRef.current = nextLock
      if (previousLock === 'closing' && nextLock === 'closing') return
    } else {
      rightEdgeDismissalLockRef.current = 'open'
    }
    dispatchAutoHide({ type: 'pointer-leave' })
  }, [rightEdgePresentation])
  useEffect(() => {
    return window.toto.onOverlayCursorHover?.((d) => {
      if (d.hovering) {
        rightEdgePointerRevealRef.current = false
        if (
          rightEdgePresentation &&
          shouldIgnoreRightEdgeNativeHover(rightEdgeDismissalLockRef.current, d.restoredFromParkedRail)
        )
          return
        if (rightEdgePresentation && d.restoredFromParkedRail) {
          rightEdgeDismissalLockRef.current = reduceRightEdgeDismissalLock(rightEdgeDismissalLockRef.current, {
            type: 'native-hover-restored'
          })
        }
        setRightEdgeDockDismissed(false)
        if (rightEdgePresentation) dispatchAutoHide({ type: 'reveal-now' })
        else dispatchAutoHide({ type: 'reveal-now', native: true })
      } else {
        if (d.parked && rightEdgePresentation) {
          wasRevealedRef.current = false
          setRightEdgeDockDismissed(true)
          setOverlaySpring('rest')
        }
        dispatchAutoHide({ type: 'pointer-leave', native: true })
      }
    })
  }, [rightEdgePresentation])
  const reportedSurface = rightEdgePresentation
    ? overlayPeeked
      ? 'rest'
      : rightEdgeReaderWanted
        ? 'reader'
        : 'island'
    : 'top-center'
  const previousRightEdgeSurfaceRef = useRef<RightEdgeSurface | null>(null)
  useEffect(() => {
    const previous = previousRightEdgeSurfaceRef.current
    const next = rightEdgeSurface?.surface ?? null
    previousRightEdgeSurfaceRef.current = next
    if (next === 'reader') setRightEdgeReaderSuspended(false)
    else if (previous === 'rest' && next === 'island' && rightEdgeReaderKindRef.current !== null)
      setRightEdgeReaderSuspended(true)
  }, [rightEdgeSurface])
  useEffect(() => {
    if (readerKindForView(view) === null) return
    setRightEdgeReaderRequest(null)
    setRightEdgeReaderSuspended(false)
  }, [view])
  const openRightEdgeReader = useCallback((target: SidecarReaderTarget): void => {
    setRightEdgeReaderSuspended(false)
    setRightEdgeReaderRequest(target === 'answer' && readerKindForView(viewRef.current) !== null ? null : target)
  }, [])
  const leaveRightEdgeReader = useCallback((): void => {
    if (readerKindForView(viewRef.current) !== null) setRightEdgeReaderSuspended(true)
    setRightEdgeReaderRequest(null)
  }, [])
  const rightEdgePinsKey = rightEdgePins.join(',')
  useEffect(() => {
    const seq = ++rightEdgeReportSeqRef.current
    const pins = rightEdgePinsKey ? (rightEdgePinsKey.split(',') as typeof rightEdgePins) : []
    const contentHeight = rootElementRef.current?.scrollHeight ?? 0
    void Promise.resolve(window.toto.reportRightEdgeState?.({ surface: reportedSurface, contentHeight, pins })).then(
      (next) => {
        if (seq === rightEdgeReportSeqRef.current && next !== undefined) setRightEdgeSurface(next)
      },
      () => undefined
    )
    return () => {
      rightEdgeReportSeqRef.current += 1
    }
  }, [reportedSurface, rightEdgePinsKey, settings?.overlayPlacement, settings?.overlayLayout])
  const attentionDueRef = useRef(createAttentionLatch())
  useEffect(() => {
    if (!rightEdgePresentation || !attentionDueRef.current(commandState.proposalId)) return
    rightEdgeDismissalLockRef.current = reduceRightEdgeDismissalLock(rightEdgeDismissalLockRef.current, {
      type: 'explicit-reveal'
    })
    setRightEdgeDockDismissed(false)
    dispatchAutoHide({ type: 'reveal-now' })
  }, [commandState.proposalId, rightEdgePresentation])

  const commitCircleRestMinimize = useCallback((): void => {
    const seq = ++minimizeSeqRef.current
    settingsOpenSeqRef.current += 1
    openingSettingsRef.current = false
    expandingWindowRef.current = false
    setExpandingWindow(false)
    setView((v) => (v === 'settings' ? 'answer' : v))
    void window.toto.minimize(true).then(
      () => {
        if (minimizeSeqRef.current !== seq) return
        setMinimized(true)
        setCircleRestSpring('idle')
      },
      () => {
        if (minimizeSeqRef.current !== seq) return
        setCircleRestSpring('idle')
      }
    )
  }, [])
  const unminimize = useCallback((): void => {
    if (expandingWindowRef.current) return
    const seq = ++minimizeSeqRef.current
    settingsOpenSeqRef.current += 1
    openingSettingsRef.current = false
    expandingWindowRef.current = true
    setExpandingWindow(true)
    setView((v) => (v === 'settings' ? 'answer' : v))
    if (autoHideSetting) {
      dispatchAutoHide({ type: 'collapse-now' })
      setOverlaySpring('rest')
    }
    void window.toto.minimize(false).then(
      () => {
        if (minimizeSeqRef.current !== seq) return
        expandingWindowRef.current = false
        setExpandingWindow(false)
        setMinimized(false)
        setCircleRestSpring(circleRestSpringAfterExpand(prefersOverlayReducedMotion()))
      },
      () => {
        if (minimizeSeqRef.current !== seq) return
        expandingWindowRef.current = false
        setExpandingWindow(false)
      }
    )
  }, [autoHideSetting])
  useEffect(() => {
    if (circleRestSpring === 'collapse') {
      const t = window.setTimeout(() => commitCircleRestMinimize(), CIRCLE_REST_COLLAPSE_MS + 80)
      return () => window.clearTimeout(t)
    }
    if (circleRestSpring === 'expand') {
      const t = window.setTimeout(() => setCircleRestSpring('idle'), CIRCLE_REST_EXPAND_MS + 100)
      return () => window.clearTimeout(t)
    }
    return undefined
  }, [circleRestSpring, commitCircleRestMinimize])

  const lastHistoryToggleRef = useRef(0)
  const onBarHistory = useCallback(() => {
    const now = Date.now()
    if (now - lastHistoryToggleRef.current < 400) return
    lastHistoryToggleRef.current = now
    guardReviewNav(() => {
      setView((v) => (v === 'history' ? 'answer' : 'history'))
      setCollapsed(false)
    })
  }, [guardReviewNav])
  const openSettingsDefault = useCallback((): void => {
    setSettingsInitialTab(undefined)
    setSettingsNotice(undefined)
    if (viewRef.current === 'settings') {
      settingsOpenSeqRef.current += 1
      openingSettingsRef.current = false
      setView('answer')
      setCollapsed(false)
      return
    }
    if (openingSettingsRef.current) return
    const seq = ++settingsOpenSeqRef.current
    openingSettingsRef.current = true
    void Promise.all([
      preloadView('settings').catch(() => undefined),
      Promise.resolve(window.toto.windowMode('settings')).catch(() => undefined)
    ]).finally(() => {
      if (settingsOpenSeqRef.current !== seq) return
      openingSettingsRef.current = false
      if (viewRef.current === 'settings') return
      setView('settings')
      setCollapsed(false)
    })
  }, [])
  useEffect(
    () => () => {
      minimizeSeqRef.current += 1
      settingsOpenSeqRef.current += 1
      rightEdgeReportSeqRef.current += 1
      openingSettingsRef.current = false
      expandingWindowRef.current = false
    },
    []
  )
  const lastSettingsToggleRef = useRef(0)
  const onBarSettings = useCallback(() => {
    const now = Date.now()
    if (now - lastSettingsToggleRef.current < 400) return
    lastSettingsToggleRef.current = now
    guardReviewNav(openSettingsDefault)
  }, [guardReviewNav, openSettingsDefault])
  const onBarMinimize = useCallback(() => {
    void (async () => {
      if (!overlayAllowsMinimize(overlayLayout)) return
      if (!(await confirmReviewNavigation())) return
      const next = circleRestSpringAfterCollapse(prefersOverlayReducedMotion())
      if (next === 'idle') {
        commitCircleRestMinimize()
        return
      }
      setViewNow((v) => (v === 'settings' ? 'answer' : v)) // the circle collapse is this close's transition
      setCircleRestSpring('collapse')
    })()
  }, [overlayLayout, commitCircleRestMinimize, confirmReviewNavigation, setViewNow])
  const onToggleStealth = useCallback(() => {
    void toggleScreenShareVisibility(
      settings?.contentProtection ?? CONTENT_PROTECTION_DEFAULT,
      patch,
      setVisibilityToast
    )
  }, [patch, settings?.contentProtection])
  const onTogglePanel = useCallback(() => {
    void (async () => {
      if (!collapsed && !(await confirmReviewNavigation())) return
      if (!collapsed && view === 'settings') {
        return afterSurfaceExit(() => {
          setViewRaw('answer')
          setCollapsed(true)
          void Promise.resolve(window.toto.windowMode('bar')).catch(() => {})
        })
      }
      if (!collapsed) return afterSurfaceExit(() => setCollapsed(true))
      setCollapsed(false)
      if (autoHideSetting) revealOverlay() // Expand on a parked Hide/Island window opens it, never resizes the hairline
    })()
  }, [collapsed, view, confirmReviewNavigation, afterSurfaceExit, autoHideSetting, revealOverlay])
  const snapshot = {
    autoHide,
    rightEdge,
    rightEdgePresentation,
    rightEdgeDockDismissed,
    rightEdgeDismissalLockRef,
    overlayLayout,
    rightEdgeReaderKind,
    rightEdgeReaderScroll,
    rightEdgeCopy,
    overlayOrbStyle,
    canMinimize,
    showBarOrb,
    overlayIdle,
    overlaySpring,
    setOverlaySpring,
    circleRestSpring,
    setCircleRestSpring,
    isMorphing,
    overlayPeeked,
    overlaySurfaceRevealed,
    rightEdgeReaderShown,
    overlayRevealedRef,
    revealOverlay,
    revealForVoiceAsk,
    onOverlayPointerEnter,
    onOverlayPointerLeave,
    parkCurrentOverlayAfterHide,
    closeRightEdgeDock,
    hideRightEdgeReader,
    openRightEdgeReader,
    leaveRightEdgeReader,
    dispatchAutoHide,
    setRightEdgeReaderRequest,
    setRightEdgeDockDismissed,
    commitCircleRestMinimize,
    unminimize,
    onBarHistory,
    openSettingsDefault,
    onBarSettings,
    onBarMinimize,
    onToggleStealth,
    onTogglePanel
  }
  const stable = useRef(snapshot)
  if (stable.current !== snapshot) Object.assign(stable.current, snapshot)
  if (unminimizeRef) unminimizeRef.current = unminimize
  return stable.current
}

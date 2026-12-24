import { useEffect, useRef } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import type { HotkeyAction, PublicSettings } from '@shared/ipc'
import { signInWallRequired } from '@shared/sso-onboarding'
import type { AnswerState } from '../../state'
import type { RendererView } from '@shared/renderer-view'
import type { PastMeeting } from '../../lib/past-meeting'
import type { RecapPersistTarget } from '../../lib/transcript'
import type { RetiringMeeting } from '../../lib/retiring-meeting'
import type { MeetingSession } from '../../lib/meeting-session'
import type { AutoHideEvent } from '../../lib/overlay-autohide'
import type { SidecarReaderTarget } from '../../components/RightEdgeSidecar'
import type { QuickKind } from '../../components/QuickActions'
import type { UpdateReadyState } from '../../lib/update-ready'
import type { RightEdgeDismissalLockState } from '../../lib/right-edge-dismissal-lock'
import { advanceMeetingSession, stopInProgress } from '../../lib/meeting-session'
import { reduceRightEdgeDismissalLock } from '../../lib/right-edge-dismissal-lock'
import { runQuitFlush } from '../../lib/quit-flush'
import { beginOwnedMeetingExit } from '../../lib/recap-write-coordinator'
import { useEscapeKeyListener, useSettingsShortcut, useSettingsWindowMode } from '../../lib/overlay-window-effects'
import { useUpdateReadySubscription } from '../../lib/update-ready'
import { DEMO } from '../../lib/app-demo'

export interface GlobalHotkeyInput {
  flushLiveMeeting: () => Promise<void>
  settings: PublicSettings | null
  auth: { status: { configured?: boolean; enforced?: boolean; signedIn?: boolean } | null }
  minimized: boolean
  unminimize: () => void
  guardReviewNav: (proceed: () => void, startsMeeting?: boolean) => void
  setView: Dispatch<SetStateAction<RendererView>>
  listen: { listening: boolean; lines: { readonly length: number } }
  setCollapsed: Dispatch<SetStateAction<boolean>>
  setFocusSignal: Dispatch<SetStateAction<number>>
  rightEdgePresentation: boolean
  setRightEdgeReaderRequest: Dispatch<SetStateAction<SidecarReaderTarget | null>>
  rightEdgeDismissalLockRef: { current: RightEdgeDismissalLockState }
  setRightEdgeDockDismissed: Dispatch<SetStateAction<boolean>>
  dispatchAutoHide: (action: AutoHideEvent) => void
  reset: () => void
  toggleListen: () => void
  capture: () => void
  factCheck: () => void
  whatNext: () => void
  onQuickAction: (kind: QuickKind) => void
  spotlightRef: () => void
  openSettingsDefault: () => void
  ask: {
    answer: { streaming?: boolean } | null
    cancel: (by?: 'user') => AnswerState | null
    clear: () => void
  }
  recap: {
    cancel: (by?: 'user' | 'keep') => AnswerState | null
    clear: () => void
  }
  suggest: { answer: { streaming?: boolean } | null; clear: () => void }
  onStop: () => void
  rightEdgeReaderShown: boolean
  hideRightEdgeReader: () => void
  view: RendererView
  confirmReviewNavigation: (startsMeeting?: boolean) => Promise<boolean>
  pastMeeting: PastMeeting | null
  meetingSessionRef: { current: MeetingSession }
  persistAndRetireLiveMeeting: (
    snapshot: AnswerState | null,
    maxAttempts?: number,
    retiring?: RetiringMeeting
  ) => Promise<void>
  liveRecapTargetRef: { current: RecapPersistTarget | null }
  setPastMeeting: Dispatch<SetStateAction<PastMeeting | null>>
  closeRightEdgeDock: () => void
  collapsed: boolean
  viewRef: { current: RendererView }
  setUpdateReady: Dispatch<SetStateAction<UpdateReadyState>>
  cancelSpeakToWriteRef?: { current: (() => boolean) | null }
}

export function useGlobalHotkeys(deps: GlobalHotkeyInput) {
  const {
    flushLiveMeeting,
    settings,
    auth,
    minimized,
    unminimize,
    guardReviewNav,
    setView,
    listen,
    setCollapsed,
    setFocusSignal,
    rightEdgePresentation,
    setRightEdgeReaderRequest,
    rightEdgeDismissalLockRef,
    setRightEdgeDockDismissed,
    dispatchAutoHide,
    reset,
    toggleListen,
    capture,
    factCheck,
    whatNext,
    onQuickAction,
    spotlightRef,
    openSettingsDefault,
    ask,
    recap,
    suggest,
    onStop,
    rightEdgeReaderShown,
    hideRightEdgeReader,
    view,
    confirmReviewNavigation,
    pastMeeting,
    meetingSessionRef,
    persistAndRetireLiveMeeting,
    liveRecapTargetRef,
    setPastMeeting,
    closeRightEdgeDock,
    collapsed,
    viewRef,
    setUpdateReady,
    cancelSpeakToWriteRef
  } = deps
  const handlersRef = useRef<(a: HotkeyAction | 'quit-flush') => void>(() => {})
  handlersRef.current = (a: HotkeyAction | 'quit-flush'): void => {
    // Quit with a live meeting: main waits for this ack, so answer before the gates and without guardReviewNav.
    if (a === 'quit-flush') {
      void runQuitFlush(flushLiveMeeting, () => window.toto.quitFlushDone())
      return
    }
    // Onboarding/sign-in gates block the RENDER tree (see the SignInWall/Onboarding early returns further
    // down this component), but they never stopped this handler's side effects — capture()/factCheck()/
    // toggle-listen() etc. can still fire a screen capture, an LLM call, or start a recording session
    // while the user is stuck on the onboarding/sign-in screen. Mirror those exact two gates here and let
    // only 'hide' through while gated; every other action either needs the widget (which isn't usably
    // on-screen yet) or has a capture/LLM/recording side effect.
    // Both gates fail CLOSED while their state is loading (before the first settings/authStatus reply), as the
    // render tree does (see the `settings == null || auth.status == null` loading return below). onboardingGate
    // gates on `settings == null`; signInGate on `auth.status == null` via authNotReady.
    const onboardingGate = DEMO == null && (settings == null || !settings.onboardingDone)
    const authNotReady = auth.status == null
    const signInGate =
      DEMO == null &&
      (authNotReady ||
        signInWallRequired({
          configured: auth.status?.configured,
          enforced: auth.status?.enforced,
          signedIn: auth.status?.signedIn,
          microsoftAuth: settings?.microsoftAuth
        }))
    // MQA-066: 'settings' joins 'hide' as an action allowed through the sign-in gate. It is the one action
    // with no capture / LLM / recording side effect — the class this gate was written to block — and it is
    // the only route to the Entra IDs the wall itself tells the user to enter when enforcement is on but
    // no tenant is configured. Still blocked while ONBOARDING is the gate: there the widget genuinely
    // isn't usable yet, and that gate's own `view === 'settings'` escape already covers its fix-link.
    if (a !== 'hide' && (onboardingGate || (signInGate && a !== 'settings'))) return
    // From the minimized control-pill the Bar is unmounted, so any action that needs the widget (ask / capture /
    // factcheck / settings / toggle-listen) must expand first, else an LLM request fires into nothing. 'hide' stays.
    if (a !== 'hide' && minimized) unminimize()
    if (a === 'ask') {
      guardReviewNav(() => {
        void (async () => {
          try {
            await window.toto.focusOverlayForTyping()
          } catch {
            /* field still focuses */
          }
          setView(listen.listening ? 'copilot' : 'answer')
          setCollapsed(false)
          setFocusSignal((x) => x + 1)
          // A summoned dock opens with the composer, including after Hide.
          if (rightEdgePresentation) {
            setRightEdgeReaderRequest(null)
            rightEdgeDismissalLockRef.current = reduceRightEdgeDismissalLock(rightEdgeDismissalLockRef.current, {
              type: 'explicit-reveal'
            })
            setRightEdgeDockDismissed(false)
            dispatchAutoHide({ type: 'reveal-now' })
          }
        })()
      })
    } else if (a === 'hide') {
      // toggle(), not hide(): this branch is hide/show. window.toto.hide() is one-way, so a second press
      // on an already hidden overlay did nothing and the only way back was the global hotkey or the tray.
      // The Escape and minimized-pill sites below are deliberate one-way dismissals and stay on hide().
      void window.toto.toggle()
    } else if (a === 'reset') guardReviewNav(reset)
    else if (a === 'toggle-listen') toggleListen()
    // capture/factcheck/whatnext/explain/summarize/spotlight-ref all navigate the view (setView) just like
    // 'ask'/'reset' above, so they're wrapped in guardReviewNav too — previously only 'ask'/'reset'/
    // 'settings'/'agenda' were guarded, letting these six silently discard an unsaved Review recap edit.
    else if (a === 'capture') guardReviewNav(capture)
    else if (a === 'factcheck') guardReviewNav(factCheck)
    else if (a === 'whatnext') guardReviewNav(whatNext)
    else if (a === 'explain') guardReviewNav(() => onQuickAction('explain'))
    else if (a === 'summarize') guardReviewNav(() => onQuickAction('summarize'))
    else if (a === 'spotlight-ref') guardReviewNav(spotlightRef)
    else if (a === 'settings') {
      guardReviewNav(openSettingsDefault)
    } else if (a === 'home') {
      // The stored shortcut id stays `home` so an existing accelerator still works. It opens History.
      guardReviewNav(() => {
        setView('history')
        setCollapsed(false)
      })
    } else if (a === 'agenda') {
      // Re-homed from the dropped Bar button to the tray → toggle the agenda panel cleanly.
      guardReviewNav(() => {
        if (viewRef.current === 'agenda' && !collapsed) {
          setView('answer')
        } else {
          setView('agenda')
          setCollapsed(false)
        }
      })
    }
  }
  useEffect(() => window.toto.onHotkey((a) => handlersRef.current(a)), [])

  // Global Escape — the most-expected key on an overlay. Precedence, least to most destructive:
  // cancel a live stream → close an open surface → collapse → hide the bar.
  const escapeRef = useRef<() => void>(() => {})
  escapeRef.current = (): void => {
    void (async () => {
      // An open ConfirmSheet owns Escape (capture phase) and cancels itself first. The Reader's ladder: a stream
      // stops, then a field drops focus, then the Reader parks (the next explicit reveal restores its scroll).
      // A live stream takes top priority (see the precedence comment above) — checked BEFORE the typing-blur
      // branch below, because the ask input keeps focus after Enter-submit (submit clears its value but never
      // blurs). Without this ordering the first Esc during a stream only drops focus/the caret and the answer
      // keeps streaming; only a second Esc (once focus has moved off the input) would reach onStop().
      // Active Speak to Text takes highest priority on Escape before stream stop, blur, collapse, or hide.
      if (cancelSpeakToWriteRef?.current?.()) {
        return
      }
      if (ask.answer?.streaming || suggest.answer?.streaming) {
        onStop()
        return
      }
      // Today's agenda is a dismissible popover: Escape always closes it on first press even when
      // the bar's idle search input still holds focus.
      const el = document.activeElement as HTMLElement | null
      if (view === 'agenda') {
        el?.blur()
        setView('answer')
        return
      }
      // While typing, Escape just drops focus from the field — it should never collapse/hide the overlay.
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) {
        el.blur()
        return
      }
      if (rightEdgeReaderShown) {
        hideRightEdgeReader()
        return
      }
      // From the minimized pill, Escape expands back to the full widget (the natural "back out" step).
      if (minimized) {
        unminimize()
        return
      }
      if (view !== 'answer') {
        // Leaving the post-meeting Review must not drag the recap into the idle widget answer slot, nor
        // leave a past-meeting snapshot that would later be mistaken for the next live recap.
        if (view === 'review') {
          // Same gate Review's own in-panel exits (Resume / New meeting / Recent meetings) already run
          // before navigating away from an unsaved recap edit — Escape was the one exit that could bypass
          // it, since its only prior guard was activeElement being an INPUT/TEXTAREA (missed focus sitting
          // on the Save/Cancel buttons, or anywhere else). Bail out and keep Review open if the user cancels.
          if (!(await confirmReviewNavigation())) return
          // Escaping a Review whose recap failed (or was cancelled) previously orphaned the transcript —
          // it existed only in listen state and the next session start wiped it. Rescue it on the way
          // out; idempotent via savedRef when the recap auto-save already landed. Past-meeting Reviews
          // (pastMeeting set) are already on disk — only a LIVE session's review needs the rescue.
          advanceMeetingSession(meetingSessionRef, 'leave')
          if (!pastMeeting && listen.lines.length && !stopInProgress(meetingSessionRef.current)) {
            // A summary still being written runs on and lands in this meeting's file.
            beginOwnedMeetingExit(recap.cancel, (snapshot) => {
              void persistAndRetireLiveMeeting(snapshot)
            })
            liveRecapTargetRef.current = null
            recap.clear()
          }
          ask.clear()
          suggest.clear()
          // A past meeting opened from History returns there on Escape — matching the Review "Done" button's
          // own onDone, which calls setView('history') for pastMeeting. A live session's just-ended Review has
          // no "came from" surface to return to, so it falls through to the idle bar as before.
          const returnTo = pastMeeting ? 'history' : 'answer'
          setPastMeeting(null)
          setView(returnTo)
          return
        }
        setView('answer')
      } else if (!collapsed) {
        setCollapsed(true)
      } else if (rightEdgePresentation) {
        // A hidden right-edge window would reopen from the band; park it like the dock's Hide control.
        closeRightEdgeDock()
      } else {
        void window.toto.hide()
      }
    })()
  }
  useEscapeKeyListener(escapeRef)
  useSettingsShortcut(() => viewRef.current !== 'settings' && handlersRef.current('settings'))
  useSettingsWindowMode(view)

  useUpdateReadySubscription(setUpdateReady)
  return { handlersRef, escapeRef }
}
